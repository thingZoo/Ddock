import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile, writeFile, realpath } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { remoteRequest } from "../src/lib/publication/local-publisher.ts";
import { readRevision } from "../src/lib/publication/cloud.ts";
createRequire(import.meta.url)("@next/env").loadEnvConfig(process.cwd(), true);
assert.equal(
  process.env.DDOCK_PUBLISH_ORIGIN,
  "http://127.0.0.1:3121",
  "local test origin required",
);
const report = JSON.parse(
  await readFile("artifacts/publication/e2e-result.json", "utf8"),
);
const video = report.video_id,
  revision = report.publisher_independence_check.restore_revision;
const row = await readRevision(revision);
assert.ok(video.startsWith("verification-"));
assert.equal(row.manifest.video_id, video);
assert.equal(row.manifest.approval.reviewer, "Integration Test Reviewer");
await remoteRequest(
  "/api/publications/change",
  "POST",
  JSON.stringify({
    video_id: video,
    expected_revision: null,
    target_revision: revision,
  }),
);
try {
  const pids = execFileSync(
    "lsof",
    ["-nP", "-iTCP:3120", "-sTCP:LISTEN", "-t"],
    { encoding: "utf8" },
  )
    .trim()
    .split(/\s+/);
  for (const raw of pids) {
    const pid = Number(raw);
    assert.ok(Number.isInteger(pid) && pid > 1);
    const cwd = execFileSync(
      "lsof",
      ["-a", "-p", String(pid), "-d", "cwd", "-Fn"],
      { encoding: "utf8" },
    )
      .split("\n")
      .find((l) => l.startsWith("n"))
      ?.slice(1);
    assert.equal(await realpath(cwd), await realpath(process.cwd()));
    process.kill(pid, "SIGTERM");
  }
  await new Promise((r) => setTimeout(r, 700));
  await assert.rejects(() =>
    fetch("http://127.0.0.1:3120/api/admin/session", {
      signal: AbortSignal.timeout(1500),
    }),
  );
  const list = await fetch("http://127.0.0.1:3121/api/videos", {
    cache: "no-store",
  }).then((r) => r.json());
  const card = list.videos.find((v) => v.id === video);
  assert.ok(card);
  assert.equal(
    (await fetch(`http://127.0.0.1:3121/videos/${video}`)).status,
    200,
  );
  assert.equal(
    (await fetch(`http://127.0.0.1:3121${card.thumbnail}`)).status,
    200,
  );
  report.publisher_independence_check = {
    passed: true,
    publisher_server_stopped: true,
    user_list: 200,
    user_detail: 200,
    jpg: 200,
  };
  await writeFile(
    "artifacts/publication/e2e-result.json",
    JSON.stringify(report, null, 2),
  );
  console.log(
    "PASS: publisher server stopped; cloud-backed user list, detail and JPG remain available",
  );
} finally {
  await remoteRequest(
    "/api/publications/change",
    "POST",
    JSON.stringify({
      video_id: video,
      expected_revision: revision,
      target_revision: null,
    }),
  );
}
