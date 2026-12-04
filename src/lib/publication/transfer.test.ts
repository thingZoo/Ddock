import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { forEachConcurrent } from "./concurrency";
import { publicationProgress, trackPublication } from "./local-progress";
import { resumeSnapshot } from "./local-publisher";
import { commitPublication, validateManifest } from "./service";
import { canonicalJson, sha256, type Manifest } from "./protocol";
import { toPublishedCandidate } from "../admin-content-review/publish";
import { readyReview } from "./test-fixture";
import { VALIDATOR_SHA256 } from "./validator-version";
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 3));
function fixture() {
  const bytes = Buffer.from("{}");
  const content = toPublishedCandidate(readyReview(`transfer-${randomUUID()}`));
  const assets: Manifest["assets"] = Array.from({ length: 172 }, (_, i) => ({
    id: `asset-${i}`, logical_path: i === 0 ? "images/PART-01.jpg" : `admin/${["review", "preprocessed", "validation"][i - 1] ?? `generation-${i}`}.json`,
    kind: i === 0 ? "image" : "archive", content_type: i === 0 ? "image/jpeg" : "application/json",
    size: bytes.length, sha256: sha256(bytes),
  }));
  const manifest: Manifest = {
    schema_version: "ddock_publication_v1", video_id: content.source.video_id,
    revision_id: randomUUID(), expected_revision: null, content, assets,
    approval: { reviewer: "Test", approved_at: new Date().toISOString(), review_sha256: sha256(bytes) },
    validation: { validator_sha256: VALIDATOR_SHA256, content_sha256: sha256(canonicalJson(content)), review_sha256: sha256(bytes), errors: [], warnings: [] },
    generation_status: "completed",
  };
  validateManifest(manifest);
  return { bytes, manifest };
}
test("bounded workers drain in-flight work and stop scheduling after failure", async () => {
  let inFlight = 0, peak = 0, started = 0;
  await assert.rejects(forEachConcurrent(Array.from({ length: 172 }, (_, i) => i), 4, async (i) => {
    started++; peak = Math.max(peak, ++inFlight);
    await tick(); inFlight--;
    if (i === 0) throw new Error("storage failed");
  }), /storage failed/);
  assert.equal(peak, 4); assert.equal(started, 4); assert.equal(inFlight, 0);
});
test("172 uploads use four workers; lost commit responses and ready retries are reconciled without republishing", async () => {
  const { bytes, manifest } = fixture();
  const directory = path.join(process.cwd(), "internal-tools/youtube-content-pipeline/publication-snapshots", manifest.revision_id);
  const originalFetch = globalThis.fetch, env = { ...process.env };
  let stagedReady = false, committed = false, inFlight = 0, peak = 0, uploads = 0, commits = 0;
  let activeRevision = manifest.revision_id;
  let failUploads = false;
  process.env.DDOCK_PUBLISH_ORIGIN = "https://transfer.example";
  process.env.DDOCK_PUBLISH_KEY = "test-only-transfer-signing-key-32-characters";
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "snapshot.json"), JSON.stringify({ manifest }));
  await Promise.all(manifest.assets.map(a => writeFile(path.join(directory, a.id), bytes)));
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/commit")) {
      assert.equal(uploads, 172); assert.equal(inFlight, 0);
      commits++; committed = true; throw new Error("response lost after commit");
    }
    if (url.pathname.includes("/assets/")) {
      peak = Math.max(peak, ++inFlight); await tick(); inFlight--;
      if (failUploads) throw new Error("upload interrupted");
      uploads++;
      return Response.json({ verified: true });
    }
    if (init?.method === "POST") return Response.json({ state: stagedReady ? "ready" : "staging" });
    return Response.json({ state: "published", active_revision: activeRevision,
      revisions: committed ? [{ id: manifest.revision_id, state: "ready" }] : [] });
  };
  try {
    const result = await resumeSnapshot(manifest.revision_id, manifest.video_id);
    assert.equal(result.active_revision, manifest.revision_id); assert.equal(peak, 4);
    assert.equal(publicationProgress(manifest.video_id)?.phase, "completed");
    assert.equal(publicationProgress(manifest.video_id)?.completed, 172);
    assert.equal(JSON.parse(await readFile(path.join(directory, "result.json"), "utf8")).revision_id, manifest.revision_id);
    stagedReady = true; activeRevision = randomUUID();
    const replay = await resumeSnapshot(manifest.revision_id, manifest.video_id);
    assert.equal(replay.active_revision, activeRevision); assert.equal(replay.already_committed, true);
    assert.equal(uploads, 172); assert.equal(commits, 1);
    committed = false;
    await assert.rejects(resumeSnapshot(manifest.revision_id, manifest.video_id), /상태가 일치하지/);
    stagedReady = false; failUploads = true;
    await assert.rejects(resumeSnapshot(manifest.revision_id, manifest.video_id), /upload interrupted/);
    assert.equal(commits, 1); assert.equal(inFlight, 0);
    assert.equal(publicationProgress(manifest.video_id)?.phase, "failed");
    assert.ok(await readFile(path.join(directory, "snapshot.json")));
  } finally {
    globalThis.fetch = originalFetch; process.env = env;
    await rm(directory, { recursive: true, force: true });
  }
});
test("final verification checks all 172 objects with eight workers before commit and blocks corrupted bytes", async () => {
  const { bytes, manifest } = fixture();
  const originalFetch = globalThis.fetch, env = { ...process.env };
  process.env.SUPABASE_URL = "https://transfer-storage.example";
  process.env.SUPABASE_SECRET_KEY = "test-key";
  let inFlight = 0, peak = 0, checked = 0, commits = 0, corrupt = false;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("ddock_content_revisions")) return Response.json([{ manifest, state: "staging" }]);
    if (url.includes("/storage/")) {
      peak = Math.max(peak, ++inFlight); await tick(); inFlight--; checked++;
      return new Response(new Uint8Array(corrupt ? Buffer.from("bad") : bytes));
    }
    if (url.includes("ddock_commit_publication")) {
      assert.equal(checked, 172); assert.equal(inFlight, 0); commits++;
      return Response.json({ revision_id: manifest.revision_id });
    }
    throw new Error("unexpected request");
  };
  try {
    await commitPublication(manifest.revision_id);
    assert.equal(peak, 8); assert.equal(commits, 1);
    corrupt = true;
    await assert.rejects(commitPublication(manifest.revision_id), /공개하지 않았습니다/);
    assert.equal(commits, 1); assert.equal(inFlight, 0);
  } finally { globalThis.fetch = originalFetch; process.env = env; }
});
test("a duplicate local publication cannot race the current transfer", async () => {
  const video = `lock-${randomUUID()}`;
  let finish!: () => void;
  const running = trackPublication(video, () => new Promise<void>(resolve => { finish = resolve; }));
  await assert.rejects(trackPublication(video, async () => {}), /이미 발행 중/);
  finish(); await running;
  assert.equal(publicationProgress(video)?.phase, "completed");
});
