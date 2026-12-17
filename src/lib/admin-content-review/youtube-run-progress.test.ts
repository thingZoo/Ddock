import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { withLiveRunProgress } from "./youtube-run-progress";
import type { YoutubeDraftManifest } from "./youtube-draft";

test("live progress counts responses without pretending rows passed their audits", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ddock-progress-"));
  const manifest: YoutubeDraftManifest = { schema_version: "ddock_youtube_admin_run_v0.1", video_id: "fixture", source_url: "fixture", stage: "PREPROCESSING", status: "PREPROCESSING", elapsed_seconds: 1, model_calls: 0 };
  try {
    assert.equal(await withLiveRunProgress(root, manifest), manifest);
    await mkdir(path.join(root, "02_translation_transport"));
    await writeFile(path.join(root, "02_translation_transport", "response-002.json"), "{}");
    await writeFile(path.join(root, "02_translation_transport", "response-001.json"), "{}");
    await writeFile(path.join(root, "02_translation_transport", "response-003.json.tmp"), "partial");
    const result = await withLiveRunProgress(root, manifest);
    assert.equal(result.model_response_count, 2);
    assert.ok(result.last_model_response_at);
    assert.equal(result.model_calls, 0);
    assert.equal(result.completed_row_count, undefined);
    assert.equal(manifest.model_response_count, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});
