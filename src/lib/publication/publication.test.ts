import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import {
  canonicalJson,
  sha256,
  signedHeaders,
  verifySignature,
  PublicationError,
  type Manifest,
} from "./protocol";
import { prepareSnapshot } from "./local-publisher";
import { validateManifest, validateStoredReadyRevision, uploadAsset, commitPublication } from "./service";
import { courseForManifest, mergeUserCourses } from "./user-content";
import { buildUserCatalog } from "../published-content/catalog";
import { readyReview } from "./test-fixture";
import { toPublishedCandidate } from "../admin-content-review/publish";
import { VALIDATOR_SHA256 } from "./validator-version";
import { allCourses } from "../../data/course";
import { recordReviewResolutions } from "../admin-content-review/review-resolution";

test("request signatures bind path, body and expiry", () => {
  const key = "k".repeat(64),
    target = "/api/publications",
    body = "payload";
  const headers = signedHeaders(key, "POST", target, body);
  verifySignature(
    new Request(`https://example.com${target}`, { method: "POST", headers }),
    body,
    key,
  );
  assert.throws(() =>
    verifySignature(
      new Request("https://example.com/other", { method: "POST", headers }),
      body,
      key,
    ),
  );
  assert.throws(() =>
    verifySignature(
      new Request(`https://example.com${target}`, { method: "POST", headers }),
      "changed",
      key,
    ),
  );
  assert.throws(() =>
    verifySignature(
      new Request(`https://example.com${target}`, {
        method: "POST",
        headers: { ...headers, "x-ddock-timestamp": "1000000000000" },
      }),
      body,
      key,
    ),
  );
});

test("Python-gated immutable snapshot preserves raw evidence and fixes paths without URL substitution", async () => {
  const id = randomUUID(),
    video = `test-${randomUUID()}`,
    draft = readyReview(video);
  const directory = path.join(
    process.cwd(),
    "public",
    "generated-content",
    video,
  );
  const snapshot = path.join(
    process.cwd(),
    "internal-tools/youtube-content-pipeline/publication-snapshots",
    id,
  );
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "PART-01.jpg"),
    await sharp({
      create: { width: 24, height: 16, channels: 3, background: "orange" },
    })
      .jpeg()
      .toBuffer(),
  );
  draft.draft_parts[0].thumbnail!.relative_path = `/generated-content/${video}/PART-01.jpg`;
  const preprocessed = {
    video_id: video,
    raw_segments: [{ text: "RAW SOURCE", segment_id: "raw-1" }],
    provenance: { test: "preserve" },
    normalized_utterances: draft.script.map((r) => ({
      ...r,
      raw_segment_ids: ["raw-1"],
    })),
  };
  draft.curation_generation.source_preprocessed_sha256 = sha256(
    canonicalJson(preprocessed),
  );
  draft.review_queue.push({ review_id: "REVIEW-HUMAN-CONFIRMATION", type: "unaccounted_action_anchor", severity: "blocking", part_id: null, phase_id: null, step_id: null, utterance_ids: [draft.script[0].utterance_id], message: "원본 작업 반영 확인" });
  recordReviewResolutions(draft, ["REVIEW-HUMAN-CONFIRMATION"], "원본 행동이 기존 STEP에 반영되어 있음을 확인했습니다.");
  // Historical decisions may contain large context snapshots. Preserve their
  // exact bytes in private chunks instead of discarding previous review work.
  draft.review_resolutions!.push({ review_id: "historical-review", note: "과거 검수 기록", context: "x".repeat(3 * 1024 * 1024), resolved_at: new Date().toISOString(), revoked_at: new Date().toISOString() });
  const before = structuredClone(draft);
  const input = {
    draft,
    preprocessed,
    preprocessed_text:canonicalJson(preprocessed).replace('"start_seconds":0','"start_seconds":0.0'),
    reviewer: "Test Reviewer",
    approved: true,
    request_id: id,
    expected_revision: null,
  };
  try {
    const dryInput = { ...input, request_id: randomUUID() };
    const dry = await prepareSnapshot(dryInput, true);
    assert.equal(dry.canPublish, true);
    await assert.rejects(() => readFile(path.join(path.dirname(snapshot), dryInput.request_id, "snapshot.json")), { code: "ENOENT" });
    const [prepared, concurrent] = await Promise.all([
      prepareSnapshot(input),
      prepareSnapshot(input),
    ]);
    assert.deepEqual(prepared.manifest, concurrent.manifest);
    const m = prepared.manifest;
    validateManifest(m);
    const originalReviewAsset = m.assets.find((asset) => asset.logical_path === "admin/review.json")!;
    const index = JSON.parse(await readFile(path.join(prepared.directory, originalReviewAsset.id), "utf8"));
    assert.equal(index.format, "ddock_chunked_archive_v1");
    const chunks = await Promise.all(index.chunks.map(async (logical: string) => {
      const asset = m.assets.find((value) => value.logical_path === logical)!;
      const chunk = JSON.parse(await readFile(path.join(prepared.directory, asset.id), "utf8"));
      return Buffer.from(chunk.bytes, "base64");
    }));
    const recovered = Buffer.concat(chunks);
    assert.equal(sha256(recovered), index.sha256);
    assert.equal(recovered.length, index.byte_length);
    const archivedReview = JSON.parse(recovered.toString("utf8"));
    assert.deepEqual(archivedReview, draft);
    assert.ok(m.assets.every((value) => value.size <= 3 * 1024 * 1024));
    assert.equal(archivedReview.review_resolutions![0].note, draft.review_resolutions![0].note);
    assert.deepEqual(archivedReview.review_queue, draft.review_queue);
    assert.equal("review_resolutions" in m.content, false);
    assert.equal(m.validation.validator_sha256, VALIDATOR_SHA256);
    assert.deepEqual(draft, before);
    assert.equal(
      m.content.catchup_parts[0].thumbnail?.relative_path,
      "images/PART-01.jpg",
    );
    assert.equal(
      m.content.video_detail.part_preview[0].thumbnail?.relative_path,
      "images/PART-01.jpg",
    );
    const archive = m.assets.find(
      (a) => a.logical_path === "admin/preprocessed.json",
    )!;
    assert.equal(await readFile(path.join(prepared.directory,archive.id),"utf8"),input.preprocessed_text);
    assert.deepEqual(
      JSON.parse(
        await readFile(path.join(prepared.directory, archive.id), "utf8"),
      ),
      preprocessed,
    );
    assert.deepEqual((await prepareSnapshot(input)).manifest, m);
    await assert.rejects(
      () => prepareSnapshot({ ...input, reviewer: "Changed" }),
      /변경/,
    );
    await assert.rejects(
      () => prepareSnapshot({ ...input, approved: false }),
      /승인/,
    );
    await assert.rejects(
      () =>
        prepareSnapshot({
          ...input,
          request_id: randomUUID(),
          preprocessed: { ...preprocessed, provenance: { test: "changed" } },
          preprocessed_text:undefined,
        }),
      (error: unknown) => error instanceof PublicationError && error.issues?.some((issue) => issue.code === "source_preprocessed_hash_mismatch") === true,
    );
    const course = courseForManifest(m),
      catalog = buildUserCatalog([course]);
    assert.equal(catalog.videos[0].id, m.video_id);
    assert.equal(catalog.videos[0].courseId, course.youtubeId);
    assert.match(course.parts[0].thumbnail, /\/api\/content-assets\//);
    assert.equal(JSON.stringify(catalog).includes("reviewer"), false);
    assert.equal(JSON.stringify(course).includes("RAW SOURCE"), false);
    assert.equal(
      mergeUserCourses([
        {
          video_id: m.video_id,
          state: "unpublished",
          active_revision: null,
          published_at: null,
          manifest: null,
        },
      ]).some((c) => c.youtubeId === m.video_id),
      false,
    );
    assert.equal(mergeUserCourses([{video_id:allCourses[0].youtubeId,state:"unpublished",active_revision:null,published_at:null,manifest:null}]).some(c=>c.youtubeId===allCourses[0].youtubeId),false);
    const corrupted = structuredClone(m);
    corrupted.content.source.title = "tampered";
    assert.throws(() => validateManifest(corrupted));
    const wrongVersion = structuredClone(m);
    wrongVersion.validation.validator_sha256 = "0".repeat(64);
    assert.throws(() => validateManifest(wrongVersion), /콘텐츠 재검수가 아니라 운영 서버 업데이트/);
    const historical = structuredClone(m);
    historical.validation.validator_sha256 = "396ecbb1db12ecfe18ace2bb340e24506ad819ee7e8879dbf30754c637bec57c";
    assert.throws(() => validateManifest(historical));
    const historicalHash = sha256(canonicalJson(historical));
    assert.doesNotThrow(() => validateStoredReadyRevision({ state: "ready", manifest: historical, manifest_hash: historicalHash }));
    assert.throws(() => validateStoredReadyRevision({ state: "uploading", manifest: historical, manifest_hash: historicalHash }));
    historical.content.source.title = "tampered history";
    assert.throws(() => validateStoredReadyRevision({ state: "ready", manifest: historical, manifest_hash: historicalHash }));
  } finally {
    await rm(directory, { recursive: true, force: true });
    await rm(snapshot, { recursive: true, force: true });
  }
});

test("unresolved evidence cannot pass publication even when approved", async () => {
  const d = readyReview();
  d.draft_parts[0].needs_review = true;
  await assert.rejects(
    () =>
      prepareSnapshot({
        draft: d,
        preprocessed: {},
        reviewer: "Test",
        approved: true,
        request_id: randomUUID(),
        expected_revision: null,
      }),
    /검수/,
  );
});

test("storage failures do not commit; retry reads immutable bytes and detects missing objects", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };
  process.env.SUPABASE_URL = "https://storage-test.example";
  process.env.SUPABASE_SECRET_KEY = "test-key";
  const bytes = await sharp({
    create: { width: 8, height: 8, channels: 3, background: "white" },
  })
    .jpeg()
    .toBuffer();
  const d = readyReview(),
    revision = randomUUID();
  const asset = {
    id: "asset-0",
    logical_path: "images/PART-01.jpg",
    kind: "image" as const,
    content_type: "image/jpeg" as const,
    size: bytes.length,
    sha256: sha256(bytes),
  };
  const archiveBytes = Buffer.from("{}");
  const archives = ["review", "preprocessed", "validation"].map((name, i) => ({
    id: `asset-${i + 1}`,
    logical_path: `admin/${name}.json`,
    kind: "archive" as const,
    content_type: "application/json" as const,
    size: archiveBytes.length,
    sha256: sha256(archiveBytes),
  }));
  const content = toPublishedCandidate(d);
  const manifest: Manifest = {
    schema_version: "ddock_publication_v1",
    video_id: d.source.video_id,
    revision_id: revision,
    expected_revision: null,
    content,
    assets: [asset, ...archives],
    approval: {
      reviewer: "Test",
      approved_at: new Date().toISOString(),
      review_sha256: sha256(archiveBytes),
    },
    validation: {
      validator_sha256: VALIDATOR_SHA256,
      content_sha256: sha256(canonicalJson(content)),
      review_sha256: sha256(archiveBytes),
      errors: [],
      warnings: [],
    },
    generation_status: "completed",
  };
  validateManifest(manifest);
  let archivePresent = false;
  let stored: Buffer | null = null,
    verified = false,
    commits = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input),
      method = init?.method ?? "GET";
    if (url.includes("ddock_content_revisions"))
      return Response.json([{ manifest, state: "staging" }]);
    if (url.includes("ddock_content_assets"))
      return Response.json([{ verified }]);
    if (url.includes("/storage/") && method === "POST") {
      stored = Buffer.from(init!.body as Uint8Array);
      throw new Error("lost upload response");
    }
    if (url.includes("/storage/"))
      if (url.includes("/admin/"))
        return archivePresent
          ? new Response(new Uint8Array(archiveBytes))
          : Response.json({}, { status: 404 });
    if (url.includes("/storage/"))
      return stored
        ? new Response(new Uint8Array(stored))
        : Response.json({}, { status: 404 });
    if (url.includes("ddock_verify_asset")) {
      verified = true;
      return Response.json({ verified: true });
    }
    if (url.includes("ddock_commit_publication")) {
      commits++;
      return Response.json({});
    }
    throw new Error("unexpected request");
  };
  try {
    await uploadAsset(revision, asset.id, bytes);
    assert.equal(verified, true);
    assert.equal(commits, 0);
    await uploadAsset(revision, asset.id, bytes);
    assert.equal(commits, 0);
    await assert.rejects(() =>
      uploadAsset(revision, asset.id, Buffer.from("bad")),
    );
    await assert.rejects(() => commitPublication(revision));
    assert.equal(commits, 0);
    archivePresent = true;
    await commitPublication(revision);
    assert.equal(commits, 1);
    stored = null;
    await assert.rejects(() => uploadAsset(revision, asset.id, bytes));
    assert.equal(commits, 1);
  } finally {
    globalThis.fetch = originalFetch;
    process.env = originalEnv;
  }
});

test("version hash matches the actual canonical Python sources", async () => {
  const root = path.join(
    process.cwd(),
    "internal-tools/youtube-content-pipeline",
  );
  const files = await Promise.all(
    [
      "ddock_publication_validator.py",
      "ddock_content_validator.py",
      "ddock_content_contract.py",
    ].map((n) => readFile(path.join(root, n))),
  );
  assert.equal(sha256(Buffer.concat(files)), VALIDATOR_SHA256);
  assert.equal(canonicalJson({ b: 1, a: [2, 3] }), '{"a":[2,3],"b":1}');
});
