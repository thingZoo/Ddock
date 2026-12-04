import "server-only";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  readFile,
  mkdir,
  writeFile,
  realpath,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { spawn } from "node:child_process";
import sharp from "sharp";
import { forEachConcurrent } from "./concurrency";
import { trackPublication, updatePublicationProgress } from "./local-progress";
import { syncDerivedFields } from "../admin-content-review/operations";
import { parseReviewDraft } from "../admin-content-review/guards";
import {
  isReviewItemResolved,
  reviewForPublishValidation,
  validateReviewDraft,
} from "../admin-content-review/validation";
import { toPublishedCandidate } from "../admin-content-review/publish";
import { withFinalReviewApproval } from "../admin-content-review/review-resolution";
import type { ValidationReport } from "../admin-content-review/types";
import { finalCheckReport, pythonIssues } from "./preflight-report";
import {
  canonicalJson,
  PublicationError,
  safeRevision,
  safeVideoId,
  sha256,
  signedHeaders,
  type Manifest,
  type Asset,
} from "./protocol";
import { validateManifest } from "./service";

function pipelineRoot() {
  return path.join(process.cwd(), "internal-tools", "youtube-content-pipeline");
}
function snapshotRoot() {
  return path.join(pipelineRoot(), "publication-snapshots");
}
async function safeFile(root: string, relative: string) {
  const base = await realpath(root),
    file = await realpath(path.resolve(base, relative));
  if (!file.startsWith(base + path.sep))
    throw new PublicationError("허용되지 않은 파일 경로입니다.");
  return readFile(file);
}
export async function remoteRequest(
  target: string,
  method = "GET",
  body: Uint8Array | string = "",
  contentType = "application/json",
) {
  const origin = process.env.DDOCK_PUBLISH_ORIGIN?.replace(/\/$/, "");
  const key = process.env.DDOCK_PUBLISH_KEY ?? "";
  if (!origin || key.length < 32)
    throw new PublicationError(
      "서비스 발행 주소와 서버 키 설정이 필요합니다.",
      503,
    );
  const url = new URL(origin);
  if (
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(url.hostname))
    )
  )
    throw new PublicationError("발행 서버 주소를 확인해 주세요.", 503);
  const response = await fetch(origin + target, {
    method,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
    headers: {
      ...signedHeaders(key, method, target, body),
      "Content-Type": contentType,
    },
    ...(method !== "GET"
      ? { body: typeof body === "string" ? body : new Uint8Array(body) }
      : {}),
  });
  const result = await response.json();
  if (!response.ok)
    throw new PublicationError(
      typeof result.error === "string" && result.error.startsWith("최종 검증기 버전이 다릅니다.")
        ? "관리자와 운영 서버의 발행 검증기 버전이 다릅니다. 콘텐츠 재검수가 아니라 운영 서버 업데이트가 필요합니다. 로컬 발행 파일은 보존됩니다."
        : result.error ?? "서비스 발행에 실패했습니다.",
      response.status,
    );
  return result;
}
async function runPython(
  review: unknown,
  content: unknown,
  preprocessedJson: string,
  transportJson: string,
  allowErrors = false,
) {
  const python =
    process.env.DDOCK_PUBLICATION_PYTHON ||
    process.env.DDOCK_LOCAL_PYTHON ||
    "python3";
  const child = spawn(
    /* turbopackIgnore: true */ python,
    ["-B", path.join(pipelineRoot(), "ddock_publication_validator.py")],
    {
      env: {
        NODE_ENV: process.env.NODE_ENV ?? "development",
        PATH: process.env.PATH,
        LANG: "en_US.UTF-8",
        PYTHONDONTWRITEBYTECODE: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  return new Promise<{
    errors: string[];
    warnings: string[];
    validator_sha256: string;
  }>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new PublicationError("Python 검증 시간이 초과됐습니다.", 503));
    }, 30_000);
    child.on("error", () => {
      clearTimeout(timer);
      reject(new PublicationError("Python 검증기를 실행할 수 없습니다.", 503));
    });
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.length > 2_000_000) child.kill("SIGKILL");
    });
    child.stderr.resume();
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        const report = JSON.parse(output);
        if (!Array.isArray(report.errors) || !Array.isArray(report.warnings) || (code !== 0 && !report.errors.length)) throw new Error("invalid_python_report");
        if (!allowErrors && (code !== 0 || report.errors.length))
          reject(
            new PublicationError(
              `Python 최종 검증 실패: ${report.errors.slice(0, 8).join(" · ")}`,
              422,
            ),
          );
        else resolve(report);
      } catch {
        reject(
          new PublicationError("Python 검증 결과를 읽지 못했습니다.", 503),
        );
      }
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(
      JSON.stringify({ review, content, preprocessed_json: preprocessedJson, preprocessed_transport_json:transportJson }),
    );
  });
}
type PublishInput = {
  draft: unknown;
  reviewer: string;
  approved: boolean;
  request_id: string;
  expected_revision: string | null;
  run_id?: string;
  preprocessed?: unknown;
  preprocessed_text?: string;
};
type PreparedSnapshot = { directory: string; manifest: Manifest };
export function prepareSnapshot(input: PublishInput): Promise<PreparedSnapshot>;
export function prepareSnapshot(input: PublishInput, checkOnly: true): Promise<ValidationReport>;
export async function prepareSnapshot(input: PublishInput, checkOnly = false): Promise<PreparedSnapshot | ValidationReport> {
  if (
    !input.approved ||
    !input.reviewer?.trim() ||
    input.reviewer.length > 100 ||
    !safeRevision(input.request_id) ||
    (input.expected_revision !== null && !safeRevision(input.expected_revision))
  )
    throw new PublicationError("검수자와 검수 승인이 필요합니다.");
  const original = parseReviewDraft(input.draft);
  if (!safeVideoId(original.source.video_id))
    throw new PublicationError("영상 ID가 올바르지 않습니다.");
  const fingerprint = sha256(
    canonicalJson({
      draft: original,
      reviewer: input.reviewer,
      expected_revision: input.expected_revision,
      run_id: input.run_id ?? null,
      preprocessed: input.preprocessed ?? null,
      preprocessed_text: input.preprocessed_text ?? null,
    }),
  );
  const directory = path.join(snapshotRoot(), input.request_id);
  try {
    const saved = JSON.parse(
      await readFile(path.join(directory, "snapshot.json"), "utf8"),
    );
    if (checkOnly || saved.fingerprint !== fingerprint)
      throw new PublicationError(
        "초안이 변경됐습니다. 새 발행 요청을 시작해 주세요.",
        409,
      );
    return { directory, manifest: saved.manifest as Manifest };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const approvedReview = withFinalReviewApproval(original);
  const report = validateReviewDraft(approvedReview);
  if (checkOnly && !report.canPublish) return report;
  if (!report.canPublish)
    throw new PublicationError(
      `필수 검수 ${report.blockingCount}개를 해결해 주세요.`,
      422,
    );
  const syncedReview = syncDerivedFields(approvedReview);
  const resolutions = syncedReview.review_queue.filter((item) =>
    isReviewItemResolved(syncedReview, item),
  );
  const review = reviewForPublishValidation(syncedReview);
  const files: { meta: Asset; bytes: Buffer }[] = [];
  const add = (logical_path: string, kind: Asset["kind"], bytes: Buffer) => {
    if (kind === "archive" && bytes.length > 3 * 1024 * 1024) {
      const chunks: string[] = [];
      const chunkSize = 1024 * 1024;
      const count = Math.ceil(bytes.length / chunkSize);
      for (let index = 0; index < count; index++) {
        const chunkPath = logical_path.replace(/\.json$/, `-chunk-${String(index + 1).padStart(3, "0")}.json`);
        chunks.push(chunkPath);
        add(chunkPath, "archive", Buffer.from(JSON.stringify({ encoding: "base64", bytes: bytes.subarray(index * chunkSize, (index + 1) * chunkSize).toString("base64") })));
      }
      add(logical_path, "archive", Buffer.from(JSON.stringify({ format: "ddock_chunked_archive_v1", original_path: logical_path, sha256: sha256(bytes), byte_length: bytes.length, chunks })));
      return;
    }
    if (!bytes.length || bytes.length > 3 * 1024 * 1024)
      throw new PublicationError("파일은 각각 3MB 이하로 준비해 주세요.", 413);
    files.push({
      meta: {
        id: `asset-${files.length}`,
        logical_path,
        kind,
        sha256: sha256(bytes),
        size: bytes.length,
        content_type: kind === "image" ? "image/jpeg" : "application/json",
      },
      bytes,
    });
  };
  for (const part of review.draft_parts) {
    if (!/^PART-\d{2,}$/.test(part.part_id) || !part.thumbnail)
      throw new PublicationError("각 PART의 대표 JPG를 선택해 주세요.");
    const old = part.thumbnail.relative_path;
    let bytes: Buffer;
    if (old.startsWith("/generated-content/")) {
      const relative = old.slice("/generated-content/".length);
      if (!relative.startsWith(original.source.video_id + "/"))
        throw new PublicationError("다른 영상의 이미지를 사용할 수 없습니다.");
      bytes = await safeFile(
        path.join(process.cwd(), "public", "generated-content"),
        relative,
      );
    } else {
      if (
        old.startsWith("/") ||
        old.includes(":") ||
        old.includes("\\") ||
        old.split("/").includes("..")
      )
        throw new PublicationError("이미지의 안전한 상대 경로가 필요합니다.");
      bytes = await safeFile(
        process.env.DDOCK_CONTENT_ASSET_ROOT || process.cwd(),
        old,
      );
    }
    const meta = await sharp(bytes, {
      limitInputPixels: 20_000_000,
    }).metadata();
    if (meta.format !== "jpeg")
      throw new PublicationError("실제 JPG 파일이 필요합니다.");
    await sharp(bytes, { limitInputPixels: 20_000_000 }).raw().toBuffer();
    part.thumbnail = {
      ...part.thumbnail,
      relative_path: `images/${part.part_id}.jpg`,
    };
    add(part.thumbnail.relative_path, "image", bytes);
  }
  let preprocessed = input.preprocessed;
  let preprocessedBytes = Buffer.from(
    input.preprocessed_text || JSON.stringify(input.preprocessed ?? null),
  );
  let collection: unknown = null;
  let collectionBytes: Buffer | null = null;
  const generationArchives: { path: string; bytes: Buffer }[] = [];
  if (input.run_id) {
    if (
      !/^[A-Za-z0-9._-]{12,120}$/.test(input.run_id) ||
      input.run_id.includes("..")
    )
      throw new PublicationError("원본 실행 ID가 올바르지 않습니다.");
    const runs =
      process.env.DDOCK_YOUTUBE_DRAFT_RUNS || path.join(pipelineRoot(), "runs");
    const run = path.join(original.source.video_id, input.run_id);
    preprocessedBytes = await safeFile(runs, `${run}/02_preprocessed.json`);
    preprocessed = JSON.parse(preprocessedBytes.toString("utf8"));
    collectionBytes = await safeFile(runs, `${run}/01_collection.json`);
    collection = JSON.parse(collectionBytes.toString("utf8"));
    const gather = async (relative: string) => {
      let entries;
      try {
        entries = await readdir(
          /* turbopackIgnore: true */ path.join(
            /* turbopackIgnore: true */ runs,
            run,
            relative,
          ),
          {
            withFileTypes: true,
          },
        );
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
        throw e;
      }
      for (const entry of entries) {
        const next = path.join(relative, entry.name);
        if (entry.isDirectory()) await gather(next);
        else if (entry.isFile())
          generationArchives.push({
            path: next,
            bytes: await safeFile(runs, path.join(run, next)),
          });
      }
    };
    await gather("03_generation");
    await gather("02_translation_transport");
    await gather("06_selected_images");
    for (const name of [
      "run_manifest.json",
      "02_preprocessing_checkpoint.json",
      "error.log",
      "04_review.json",
      "05_screenshot_assets.json",
    ]) {
      try {
        generationArchives.push({
          path: name,
          bytes: await safeFile(
            runs,
            path.join(/* turbopackIgnore: true */ run, name),
          ),
        });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    }
  }
  if (!preprocessed || typeof preprocessed !== "object")
    throw new PublicationError(
      "원본 전처리 JSON을 연결해 주세요. 원본 자료 없이 발행할 수 없습니다.",
      422,
    );
  const source = preprocessed as {
    video_id?: string;
    normalized_utterances?: {
      utterance_id: string;
      start_seconds: number;
      end_seconds: number;
    }[];
  };
  if (source.video_id !== original.source.video_id)
    throw new PublicationError("전처리 자료와 영상 ID가 다릅니다.", 422);
  const sourceRows = new Map(
    (source.normalized_utterances ?? []).map((r) => [r.utterance_id, r]),
  );
  if (
    original.script.some((r) => {
      const s = sourceRows.get(r.utterance_id);
      return (
        !s ||
        s.start_seconds !== r.start_seconds ||
        s.end_seconds !== r.end_seconds
      );
    })
  )
    throw new PublicationError(
      "발화 참조·시간과 원본 전처리 자료가 일치하지 않습니다.",
      422,
    );
  const content = toPublishedCandidate(review);
  if (
    input.preprocessed_text &&
    !input.run_id &&
    canonicalJson(JSON.parse(input.preprocessed_text)) !==
      canonicalJson(preprocessed)
  )
    throw new PublicationError("전처리 원문과 입력 자료가 다릅니다.", 422);
  const pythonReport = await runPython(
    review,
    content,
    preprocessedBytes.toString("utf8"),
    canonicalJson(preprocessed),
    true,
  );
  if (checkOnly && pythonReport.errors.length) return finalCheckReport(original, pythonReport);
  if (pythonReport.errors.length) {
    const issues = pythonIssues(original, pythonReport.errors);
    throw new PublicationError(`발행 전 수정이 필요한 항목 ${issues.length}개가 있습니다.`, 422, issues);
  }
  const rawReview = Buffer.from(canonicalJson(original));
  add("admin/review.json", "archive", rawReview);
  add("admin/preprocessed.json", "archive", preprocessedBytes);
  if (collection)
    add(
      "admin/collection.json",
      "archive",
      collectionBytes ?? Buffer.from(JSON.stringify(collection)),
    );
  for (const [index, file] of generationArchives.entries())
    add(
      `admin/generation-${index}.json`,
      "archive",
      Buffer.from(
        JSON.stringify({
          original_path: file.path,
          sha256: sha256(file.bytes),
          encoding: "base64",
          bytes: file.bytes.toString("base64"),
        }),
      ),
    );
  add(
    "admin/validation.json",
    "archive",
    Buffer.from(
      JSON.stringify({
        python: pythonReport,
        validated_review: review,
        resolved_review_items: resolutions,
        final_review_decisions: approvedReview.review_resolutions ?? [],
        run_id: input.run_id ?? null,
        original_review_sha256: sha256(rawReview),
      }),
    ),
  );
  const manifest: Manifest = {
    schema_version: "ddock_publication_v1",
    video_id: original.source.video_id,
    revision_id: input.request_id,
    expected_revision: input.expected_revision,
    content,
    assets: files.map((f) => f.meta),
    approval: {
      reviewer: input.reviewer.trim(),
      approved_at: new Date().toISOString(),
      // Bind the stored entry. A chunk index in turn binds the original bytes
      // and every chunk through this signed manifest's asset hashes.
      review_sha256: files.find((file) => file.meta.logical_path === "admin/review.json")!.meta.sha256,
    },
    validation: {
      ...pythonReport,
      content_sha256: sha256(canonicalJson(content)),
      review_sha256: sha256(canonicalJson(review)),
    },
    generation_status: String(original.curation_generation.status),
  };
  validateManifest(manifest);
  if (checkOnly) return finalCheckReport(original, pythonReport);
  await mkdir(snapshotRoot(), { recursive: true });
  const preparing = path.join(
    snapshotRoot(),
    `${input.request_id}.preparing-${randomUUID()}`,
  );
  await mkdir(preparing, { mode: 0o700 });
  for (const file of files)
    await writeFile(path.join(preparing, file.meta.id), file.bytes, {
      flag: "wx",
      mode: 0o600,
    });
  await writeFile(
    path.join(preparing, "snapshot.json"),
    JSON.stringify({ fingerprint, manifest }),
    { mode: 0o600 },
  );
  try {
    await rename(preparing, directory);
  } catch (error) {
    if (
      !["EEXIST", "ENOTEMPTY"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      throw error;
    const existing = JSON.parse(
      await readFile(path.join(directory, "snapshot.json"), "utf8"),
    );
    if (existing.fingerprint !== fingerprint)
      throw new PublicationError("동일 요청의 초안이 다릅니다.", 409);
    await rm(preparing, { recursive: true });
    return { directory, manifest: existing.manifest as Manifest };
  }
  return { directory, manifest };
}
export async function publishSnapshot(input: PublishInput) {
  const video = parseReviewDraft(input.draft).source.video_id;
  return trackPublication(video, async () => {
    const { directory, manifest } = await prepareSnapshot(input);
    return transmitSnapshot(directory, manifest);
  });
}
export async function resumeSnapshot(id: string, video: string) {
  if (!safeRevision(id) || !safeVideoId(video))
    throw new PublicationError("저장된 발행 요청이 올바르지 않습니다.");
  const directory = path.join(snapshotRoot(), id);
  const { manifest } = JSON.parse(
    await readFile(path.join(directory, "snapshot.json"), "utf8"),
  );
  validateManifest(manifest);
  if (manifest.video_id !== video)
    throw new PublicationError("영상 ID가 다릅니다.");
  return trackPublication(video, () => transmitSnapshot(directory, manifest));
}
async function transmitSnapshot(directory: string, manifest: Manifest) {
  const prefix = `/api/publications/${manifest.revision_id}`;
  async function confirmedCommit() {
    const state = await remoteRequest(`/api/publications?video_id=${encodeURIComponent(manifest.video_id)}`);
    if (!state.revisions?.some((r: { id: string; state: string }) => r.id === manifest.revision_id && r.state === "ready")) return null;
    return { revision_id: manifest.revision_id, state: state.state, active_revision: state.active_revision, already_committed: true };
  }
  try {
    const staged = await remoteRequest("/api/publications", "POST", JSON.stringify(manifest));
    let result;
    if (staged.state === "ready") {
      result = await confirmedCommit();
      if (!result) throw new PublicationError("저장된 발행 상태가 일치하지 않습니다.", 409);
    } else {
      let completed = 0;
      updatePublicationProgress(manifest.video_id, { phase: "uploading", completed, total: manifest.assets.length });
      await forEachConcurrent(manifest.assets, 4, async (a) => {
        const bytes = await readFile(path.join(directory, a.id));
        if (sha256(bytes) !== a.sha256)
          throw new PublicationError("로컬 발행 스냅샷이 변경됐습니다.", 409);
        await remoteRequest(`${prefix}/assets/${a.id}`, "POST", bytes, a.content_type);
        updatePublicationProgress(manifest.video_id, { completed: ++completed });
      });
      updatePublicationProgress(manifest.video_id, { phase: "verifying" });
      try {
        result = await remoteRequest(`${prefix}/commit`, "POST", JSON.stringify({}));
      } catch (error) {
        // A lost response does not prove failure: only server-confirmed ready
        // history may resolve it, and never re-publish a replaced revision.
        result = null;
        for (let attempt = 0; attempt < 3 && !result; attempt++) {
          if (attempt) await new Promise(resolve => setTimeout(resolve, 2000));
          result = await confirmedCommit().catch(() => null);
        }
        if (!result) throw error;
      }
    }
    await writeFile(
      path.join(directory, "result.json"),
      JSON.stringify(result),
      { mode: 0o600 },
    );
    return { ...result, video_id: manifest.video_id };
  } catch (error) {
    await writeFile(
      path.join(directory, "last-error.json"),
      JSON.stringify({
        at: new Date().toISOString(),
        error: error instanceof PublicationError ? error.message : "전송 실패",
      }),
      { mode: 0o600 },
    );
    throw error;
  }
}
export async function localPublicationStatus(video: string) {
  const remote = await remoteRequest(
    `/api/publications?video_id=${encodeURIComponent(video)}`,
  );
  const pending: { request_id: string; created_at: string }[] = [];
  try {
    for (const name of await readdir(snapshotRoot())) {
      if (!safeRevision(name)) continue;
      const saved = JSON.parse(
        await readFile(
          path.join(snapshotRoot(), name, "snapshot.json"),
          "utf8",
        ),
      );
      if (saved.manifest.video_id === video)
        pending.push({
          request_id: name,
          created_at: saved.manifest.approval.approved_at,
        });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return { ...remote, pending };
}
