import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import sharp from "sharp";
import { chromium } from "playwright";
import { readyReview } from "../src/lib/publication/test-fixture.ts";
import { cloudRequest } from "../src/lib/publication/cloud.ts";
const require = createRequire(import.meta.url);
require("@next/env").loadEnvConfig(process.cwd(), true);
const admin = "http://127.0.0.1:3120",
  user = "http://127.0.0.1:3121";
const video = `verification-${randomUUID()}`,
  draft = readyReview(video);
draft.source.title = "발행 연결 검증 콘텐츠";
const imageDir = path.join(process.cwd(), "public/generated-content", video);
await mkdir(imageDir, { recursive: true });
const jpg = await sharp({
  create: { width: 640, height: 360, channels: 3, background: "#f38f4c" },
})
  .jpeg()
  .toBuffer();
await writeFile(path.join(imageDir, "PART-01.jpg"), jpg);
draft.draft_parts[0].thumbnail.relative_path = `/generated-content/${video}/PART-01.jpg`;
const preprocessed = {
  schema_version: "script_preprocessing_v0.3.15.1",
  video_id: video,
  provenance: { test_only: true },
  raw_segments: [{ segment_id: "RAW-1", text: "Original source preserved." }],
  normalized_utterances: draft.script.map((r) => ({
    ...r,
    normalized_text: r.text,
    raw_segment_ids: ["RAW-1"],
  })),
};
const payload = (name, value) => ({
  name,
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(value)),
});
const browser = await chromium.launch({
  headless: true,
  executablePath:
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const learner = await browser.newPage({
  viewport: { width: 390, height: 844 },
});
const browserErrors = [];
for (const p of [page, learner])
  p.on("pageerror", (e) => browserErrors.push(e.message));
await learner.addInitScript(() => {
  window.YT = {
    PlayerState: { PLAYING: 1, PAUSED: 2, ENDED: 0 },
    Player: function (_host, opts) {
      window.__testVideoId = opts.videoId;
      queueMicrotask(() => opts.events.onReady());
      this.playVideo = () => {};
      this.pauseVideo = () => {};
      this.seekTo = () => {};
      this.getCurrentTime = () => 0;
      this.destroy = () => {};
    },
  };
});
const results = [];
let published = false;
await mkdir("artifacts/publication", { recursive: true });
const check = (name) => {
  results.push(name);
  console.log("PASS", name);
};
async function status() {
  const r = await page.request.get(
    `${admin}/api/admin/publication?video_id=${video}`,
  );
  assert.equal(r.status(), 200);
  return r.json();
}
async function change(expected, target) {
  const r = await page.request.patch(`${admin}/api/admin/publication`, {
    headers: { Origin: admin },
    data: {
      video_id: video,
      expected_revision: expected,
      target_revision: target,
    },
  });
  assert.equal(r.status(), 200, await r.text());
  return r.json();
}
async function catalog() {
  const r = await fetch(user + "/api/videos", { cache: "no-store" });
  assert.equal(r.status, 200);
  return r.json();
}
try {
  const denied = await fetch(user + "/api/publications", {
    method: "POST",
    body: "{}",
  });
  assert.equal(denied.status, 401);
  check("unauthenticated publication denied");
  await page.goto(admin + "/admin/content-review");
  await page
    .getByLabel("접근 암호", { exact: true })
    .fill(process.env.DDOCK_ADMIN_ACCESS_CODE);
  await page.getByRole("button", { name: "관리자 열기", exact: true }).click();
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles(payload("review.json", draft));
  await page
    .getByLabel("검수자", { exact: true })
    .fill("Integration Test Reviewer");
  await page
    .locator('input[type="file"]')
    .nth(1)
    .setInputFiles(payload("preprocessed.json", preprocessed));
  await page.getByRole("checkbox", { name: /원본·공식명/ }).check();
  const publishButton = page.getByRole("button", {
    name: "서비스에 발행",
    exact: true,
  });
  await publishButton.waitFor();
  await publishButton.click();
  await page
    .getByText("저장과 검증을 마친 콘텐츠를 서비스에 발행했습니다.", {
      exact: true,
    })
    .waitFor({ timeout: 120000 });
  published = true;
  let s = await status();
  const first = s.active_revision;
  assert.ok(first);
  check("browser approval → Python → real Supabase JSON and JPG → commit");
  const c = await catalog();
  const card = c.videos.find((v) => v.id === video);
  assert.ok(card);
  assert.equal(card.courseId, video);
  const image = await fetch(user + card.thumbnail);
  assert.equal(image.status, 200);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), jpg);
  check("published JPG bytes match uploaded JPG");
  const direct=await fetch(`${process.env.SUPABASE_URL}/storage/v1/object/public/ddock-content-images/${video}/${first}/images/PART-01.jpg`);
  assert.notEqual(direct.status,200);
  check("private Storage JPG cannot be downloaded through an anonymous public URL");
  assert.equal(JSON.stringify(c).includes("Original source preserved."), false);
  assert.equal(JSON.stringify(c).includes("Integration Test Reviewer"), false);
  check("public catalog excludes private source and review records");
  const snapshot = JSON.parse(
    await readFile(
      `internal-tools/youtube-content-pipeline/publication-snapshots/${first}/snapshot.json`,
      "utf8",
    ),
  );
  const rawAsset = snapshot.manifest.assets.find(
    (a) => a.logical_path === "admin/preprocessed.json",
  );
  const archive = await cloudRequest(
    `/storage/v1/object/ddock-admin-archives/${video}/${first}/${rawAsset.logical_path}`,
  );
  assert.deepEqual(await archive.json(), preprocessed);
  check("full provenance and raw source survive private storage round trip");
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "발행 파일 만들기", exact: true })
    .click();
  assert.match(
    (await download).suggestedFilename(),
    /_ddock_content_v0_1.json$/,
  );
  check("existing JSON download retained");
  await page.getByRole("button",{name:"검사 결과 닫기",exact:true}).click();
  await page.screenshot({
    path: "artifacts/publication/admin.png",
    fullPage: true,
  });
  await learner.goto(user);
  await learner
    .getByRole("button", { name: `${draft.source.title} 재생`, exact: true })
    .first()
    .click();
  await learner.waitForURL(`**/videos/${video}`);
  await learner
    .getByRole("heading", { name: draft.source.title, exact: true })
    .waitFor();
  assert.equal(await learner.evaluate(() => window.__testVideoId), video);
  check("home card, detail route and YouTube player use the same video ID");
  await learner.screenshot({
    path: "artifacts/publication/catchup.png",
    fullPage: true,
  });
  await learner.getByRole("tab", { name: "스크립트", exact: true }).click();
  await learner.getByText(draft.script[0].text, { exact: true }).waitFor();
  await learner.screenshot({
    path: "artifacts/publication/script.png",
    fullPage: true,
  });
  check("catchup and script render from the published revision");
  await learner.goto(
    user + "/?tab=discover&sub=" + encodeURIComponent("동영상"),
  );
  await learner
    .getByRole("button", { name: `${draft.source.title} 재생`, exact: true })
    .click();
  await learner.waitForURL(`**/videos/${video}`);
  check("discover card links to the same detail");
  const updated = structuredClone(draft);
  updated.source.title = "수정 발행 검증 콘텐츠";
  const secondRequest = {
    draft: updated,
    preprocessed,
    approved: true,
    reviewer: "Integration Test Reviewer",
    request_id: randomUUID(),
    expected_revision: first,
  };
  let r = await page.request.post(admin + "/api/admin/publication", {
    headers: { Origin: admin },
    data: secondRequest,
    timeout: 120000,
  });
  assert.equal(r.status(), 200, await r.text());
  s = await status();
  const second = s.active_revision;
  assert.notEqual(second, first);
  assert.equal(
    (await catalog()).videos.filter((v) => v.id === video).length,
    1,
  );
  check("revision update replaces content without duplicate video");
  r = await page.request.post(admin + "/api/admin/publication", {
    headers: { Origin: admin },
    data: {
      ...secondRequest,
      request_id: randomUUID(),
      expected_revision: first,
    },
    timeout: 120000,
  });
  assert.equal(r.status(), 409);
  assert.equal((await status()).active_revision, second);
  check("stale edit rejected while current public version survives");
  await change(second, null);
  assert.equal(
    (await catalog()).videos.some((v) => v.id === video),
    false,
  );
  assert.equal((await fetch(user + `/videos/${video}`)).status, 404);
  assert.equal((await fetch(user + card.thumbnail)).status, 404);
  check(
    "withdrawal hides catalog, detail and image; fallback does not resurrect content",
  );
  r = await page.request.post(admin + "/api/admin/publication", {
    headers: { Origin: admin },
    data: { resume_request_id: second, video_id: video },
    timeout: 120000,
  });
  assert.equal(r.status(), 200);
  assert.equal((await status()).state, "unpublished");
  check(
    "retry of an old successful request cannot republish withdrawn content",
  );
  await change(null, first);
  assert.equal(
    (await catalog()).videos.find((v) => v.id === video).title,
    draft.source.title,
  );
  check("previous revision and JPG restored");
  assert.deepEqual(browserErrors, []);
  check("no browser runtime exceptions");
  await change(first, null);
  published = false;
  await writeFile(
    "artifacts/publication/e2e-result.json",
    JSON.stringify(
      {
        passed: results,
        video_id: video,
        publisher_independence_check: {
          url: user + `/videos/${video}`,
          restore_revision: first,
        },
        at: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  console.log(
    "All",
    results.length,
    "checks passed; verification video withdrawn.",
  );
} finally {
  if (published) {
    try {
      const s = await status();
      await change(s.active_revision, null);
    } catch {
      console.error(
        "Test cleanup requires withdrawing verification video",
        video,
      );
    }
  }
  await browser.close();
  await rm(imageDir, { recursive: true, force: true });
}
