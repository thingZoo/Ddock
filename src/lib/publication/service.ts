import "server-only";
import sharp from "sharp";
import { forEachConcurrent } from "./concurrency";
import { assertPublishedContent } from "../published-content/guard";
import { publishedContentToCourse } from "../published-content/adapter";
import {
  ARCHIVE_BUCKET,
  IMAGE_BUCKET,
  cloudRequest,
  readCatalog,
  readRevision,
  rpc,
} from "./cloud";
import {
  canonicalJson,
  PublicationError,
  safeLogicalPath,
  safeRevision,
  safeVideoId,
  sha256,
  type Manifest,
  type Asset,
} from "./protocol";
import { VALIDATOR_SHA256 } from "./validator-version";

const CURRENT_VALIDATORS = new Set([VALIDATOR_SHA256]);
// Historical manifests are accepted only after the server confirms a ready,
// immutable revision. New publication requests always require CURRENT_VALIDATORS.
const STORED_READY_VALIDATORS = new Set([VALIDATOR_SHA256, "396ecbb1db12ecfe18ace2bb340e24506ad819ee7e8879dbf30754c637bec57c"]);
function validateManifestForVersions(value: unknown, versions: ReadonlySet<string>): asserts value is Manifest {
  const m = value as Manifest;
  if (
    !m ||
    m.schema_version !== "ddock_publication_v1" ||
    !safeVideoId(m.video_id) ||
    !safeRevision(m.revision_id) ||
    (m.expected_revision !== null && !safeRevision(m.expected_revision))
  )
    throw new PublicationError("올바른 발행 패키지가 필요합니다.");
  assertPublishedContent(m.content);
  if (!versions.has(m.validation?.validator_sha256))
    throw new PublicationError(
      "관리자와 운영 서버의 발행 검증기 버전이 다릅니다. 콘텐츠 재검수가 아니라 운영 서버 업데이트가 필요합니다. 로컬 발행 파일은 보존됩니다.",
      422,
    );
  if (
    m.video_id !== m.content.source.video_id ||
    !m.approval?.reviewer?.trim() ||
    !Number.isFinite(Date.parse(m.approval.approved_at)) ||
    !/^[a-f0-9]{64}$/.test(m.validation?.validator_sha256) ||
    m.validation?.errors?.length !== 0 ||
    !Array.isArray(m.validation.warnings) ||
    sha256(canonicalJson(m.content)) !== m.validation.content_sha256
  )
    throw new PublicationError(
      "최종 검증 또는 검수 승인 증명이 일치하지 않습니다.",
    );
  if (
    !Array.isArray(m.assets) ||
    m.assets.length > 200 ||
    new Set(m.assets.map((a) => a.id)).size !== m.assets.length ||
    new Set(m.assets.map((a) => a.logical_path)).size !== m.assets.length
  )
    throw new PublicationError("자산 목록이 올바르지 않습니다.");
  for (const a of m.assets) {
    if (
      !/^[a-z0-9-]{1,80}$/.test(a.id) ||
      !safeLogicalPath(a.logical_path) ||
      !/^[a-f0-9]{64}$/.test(a.sha256) ||
      !Number.isInteger(a.size) ||
      a.size <= 0 ||
      a.size > 3 * 1024 * 1024 ||
      !["image", "archive"].includes(a.kind) ||
      (a.kind === "image"
        ? a.content_type !== "image/jpeg" ||
          !a.logical_path.startsWith("images/") ||
          !a.logical_path.endsWith(".jpg")
        : a.content_type !== "application/json" ||
          !a.logical_path.startsWith("admin/") ||
          !a.logical_path.endsWith(".json"))
    )
      throw new PublicationError("자산 경로·형식·크기를 확인해 주세요.");
  }
  const review = m.assets.find((a) => a.logical_path === "admin/review.json");
  if (
    !review ||
    review.sha256 !== m.approval.review_sha256 ||
    !m.assets.some((a) => a.logical_path === "admin/preprocessed.json") ||
    !m.assets.some((a) => a.logical_path === "admin/validation.json")
  )
    throw new PublicationError("검수본과 원본 전처리 자료 보관이 필요합니다.");
  for (const part of m.content.catchup_parts) {
    if (
      !part.thumbnail ||
      !m.assets.some(
        (a) =>
          a.kind === "image" &&
          a.logical_path === part.thumbnail?.relative_path,
      ) ||
      part.needs_review ||
      part.steps.some((s) => s.needs_review)
    )
      throw new PublicationError(
        "모든 PART의 JPG와 검수 상태를 확인해 주세요.",
      );
  }
  const previews = m.content.video_detail.part_preview;
  if (
    previews.length !== m.content.catchup_parts.length ||
    previews.some(
      (p, i) =>
        p.part_id !== m.content.catchup_parts[i].part_id ||
        p.thumbnail?.relative_path !==
          m.content.catchup_parts[i].thumbnail?.relative_path,
    )
  )
    throw new PublicationError(
      "PART 미리보기와 이미지 연결이 일치하지 않습니다.",
    );
  const course = publishedContentToCourse(m.content);
  if (
    !course.parts.length ||
    course.parts.some((p) => !p.steps.length) ||
    !course.script.length
  )
    throw new PublicationError(
      "사용자 화면에 필요한 캐치업·스크립트가 없습니다.",
    );
}
export function validateManifest(value: unknown): asserts value is Manifest {
  validateManifestForVersions(value, CURRENT_VALIDATORS);
}
export function validateStoredReadyRevision(row: { state: string; manifest: Manifest; manifest_hash: string }) {
  if (row.state !== "ready" || sha256(canonicalJson(row.manifest)) !== row.manifest_hash)
    throw new PublicationError("저장된 공개 이력의 검증 정보가 일치하지 않습니다.", 409);
  validateManifestForVersions(row.manifest, STORED_READY_VALIDATORS);
}
export function objectKey(m: Manifest, a: Asset) {
  return `${m.video_id}/${m.revision_id}/${a.logical_path}`;
}
export function bucketFor(a: Asset) {
  return a.kind === "image" ? IMAGE_BUCKET : ARCHIVE_BUCKET;
}
export async function beginPublication(value: unknown) {
  validateManifest(value);
  return rpc("ddock_begin_publication", {
    p_manifest: value,
    p_hash: sha256(canonicalJson(value)),
  });
}
export async function uploadAsset(revision: string, id: string, bytes: Buffer) {
  const row = await readRevision(revision);
  if (!row) throw new PublicationError("발행 요청을 찾지 못했습니다.", 404);
  const m = row.manifest,
    a = m.assets.find((a) => a.id === id);
  if (!a || bytes.length !== a.size || sha256(bytes) !== a.sha256)
    throw new PublicationError("업로드 파일이 검증된 자산과 다릅니다.");
  if (a.kind === "image") {
    const meta = await sharp(bytes, {
      limitInputPixels: 20_000_000,
    }).metadata();
    if (meta.format !== "jpeg" || !meta.width || !meta.height)
      throw new PublicationError("실제 JPG 파일이 필요합니다.");
    await sharp(bytes, { limitInputPixels: 20_000_000 }).raw().toBuffer();
  } else {
    try {
      JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new PublicationError("보관 자료가 올바른 JSON이 아닙니다.");
    }
  }
  const target = `/storage/v1/object/${bucketFor(a)}/${objectKey(m, a)}`;
  // Immutable upload: retry only reads the existing object; never overwrites it.
  const status = await cloudRequest(
    `/rest/v1/ddock_content_assets?revision_id=eq.${revision}&asset_id=eq.${id}&select=verified`,
  ).then((r) => r.json());
  if (!status[0]?.verified) {
    try {
      await cloudRequest(target, {
        method: "POST",
        headers: { "Content-Type": a.content_type, "x-upsert": "false" },
        body: new Uint8Array(bytes),
      });
    } catch (error) {
      // A lost upload response can leave a valid object. Read it before deciding to retry.
      const existing = await cloudRequest(target).catch(() => null);
      if (
        !existing ||
        sha256(new Uint8Array(await existing.arrayBuffer())) !== a.sha256
      )
        throw error;
    }
  }
  const stored = new Uint8Array(
    await (await cloudRequest(target)).arrayBuffer(),
  );
  if (stored.length !== a.size || sha256(stored) !== a.sha256)
    throw new PublicationError("저장된 파일의 해시가 다릅니다.", 503);
  return rpc("ddock_verify_asset", {
    p_revision: revision,
    p_asset: id,
    p_hash: a.sha256,
  });
}
export async function commitPublication(revision: string) {
  const row = await readRevision(revision);
  if (!row) throw new PublicationError("발행 요청을 찾지 못했습니다.", 404);
  if (row.state === "ready") validateStoredReadyRevision(row);
  else validateManifest(row.manifest);
  // Re-read every object before moving the public pointer, including on retries.
  await forEachConcurrent(row.manifest.assets, 8, async (a) => {
    const bytes = new Uint8Array(
      await (
        await cloudRequest(
          `/storage/v1/object/${bucketFor(a)}/${objectKey(row.manifest, a)}`,
        )
      ).arrayBuffer(),
    );
    if (bytes.length !== a.size || sha256(bytes) !== a.sha256)
      throw new PublicationError(
        "저장되지 않은 자산이 있어 공개하지 않았습니다.",
        409,
      );
  });
  return rpc("ddock_commit_publication", { p_revision: revision });
}
export async function changePublication(
  video: string,
  expected: string | null,
  target: string | null,
) {
  if (
    !safeVideoId(video) ||
    (expected !== null && !safeRevision(expected)) ||
    (target !== null && !safeRevision(target))
  )
    throw new PublicationError("올바른 버전 정보가 필요합니다.");
  if (target) {
    const row = await readRevision(target);
    if (!row || row.state !== "ready" || row.manifest.video_id !== video)
      throw new PublicationError("복구할 공개 이력을 찾지 못했습니다.", 404);
    await forEachConcurrent(row.manifest.assets, 8, async (a) => {
      const bytes = new Uint8Array(
        await (
          await cloudRequest(
            `/storage/v1/object/${bucketFor(a)}/${objectKey(row.manifest, a)}`,
          )
        ).arrayBuffer(),
      );
      if (sha256(bytes) !== a.sha256)
        throw new PublicationError(
          "이전 버전의 자산을 확인하지 못했습니다.",
          409,
        );
    });
    validateStoredReadyRevision(row);
  }
  return rpc("ddock_change_publication", {
    p_video: video,
    p_expected: expected,
    p_target: target,
  });
}
export async function publicationStatus(video: string) {
  const rows = await readCatalog();
  const current = rows.find((r) => r.video_id === video);
  const revisions = await (
    await cloudRequest(
      `/rest/v1/ddock_content_revisions?video_id=eq.${encodeURIComponent(video)}&select=id,state,created_at&order=created_at.desc`,
    )
  ).json();
  return {
    video_id: video,
    active_revision: current?.active_revision ?? null,
    state: current?.state ?? "unpublished",
    revisions,
  };
}
