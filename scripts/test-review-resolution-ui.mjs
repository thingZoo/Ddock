import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { readyReview } from "../src/lib/publication/test-fixture.ts";

createRequire(import.meta.url)("@next/env").loadEnvConfig(process.cwd(), true);
const draft = readyReview(`review-flow-${randomUUID()}`);
const imageRoot = `public/generated-content/${draft.source.video_id}`;
await mkdir(imageRoot, { recursive: true });
await writeFile(`${imageRoot}/PART-01.jpg`, await sharp({ create: { width: 24, height: 16, channels: 3, background: "orange" } }).jpeg().toBuffer());
draft.draft_parts[0].thumbnail.relative_path = `/generated-content/${draft.source.video_id}/PART-01.jpg`;
draft.review_queue.push(
  { review_id: "REVIEW-UI", type: "unaccounted_action_anchor", severity: "blocking", part_id: null, phase_id: null, step_id: null, utterance_ids: [draft.script[0].utterance_id], message: "원본 작업의 반영 여부 확인" },
  { review_id: "REVIEW-PROMPT-LOG", type: "prompt_removed", severity: "warning", part_id: null, phase_id: null, step_id: null, utterance_ids: [], message: "prompt_removed:not_verbatim_or_missing_cue" },
);
const preprocessed = { video_id: draft.source.video_id, normalized_utterances: draft.script };
const browser = await chromium.launch({ headless: true, executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const page = await browser.newPage({ viewport: { width: 1660, height: 1000 } });
const errors = [], checks = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  // Supply the test's original preprocessing bytes while retaining the real
  // authenticated server, image decoding and Python validation pipeline.
  await page.route("**/api/admin/publication/check", async (route) => {
    const input = route.request().postDataJSON();
    const response = await route.fetch({ postData: JSON.stringify({ ...input, run_id: undefined, preprocessed }) });
    await route.fulfill({ response });
  });
  await page.goto("http://127.0.0.1:3120/admin/content-review");
  await page.getByLabel("접근 암호", { exact: true }).fill(process.env.DDOCK_ADMIN_ACCESS_CODE);
  await page.getByRole("button", { name: "관리자 열기", exact: true }).click();
  await page.locator('input[type="file"]').first().setInputFiles({ name: "review.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(draft)) });
  await page.getByRole("tab", { name: "검토 필요", exact: true }).click();
  const queue = page.getByRole("complementary", { name: "원본 근거와 검토 항목" });
  await queue.getByRole("button", { name: /확인되지 않은 작업/ }).click();
  await page.getByText(/개별 완료를 누를 필요가 없습니다/).waitFor();
  assert.equal(await page.getByLabel("해결 내용", { exact: true }).count(), 0);
  checks.push("No repeated mandatory note or completion button");
  await queue.getByRole("button", { name: /프롬프트 제거 참고 기록/ }).click();
  await page.getByText(/현재 초안의 프롬프트는 0개입니다/).waitFor();
  checks.push("Prompt removal is an informational history record");
  await page.getByRole("button", { name: "발행 전 검사", exact: true }).click();
  await page.getByText("발행 준비 완료", { exact: true }).waitFor();
  checks.push("Real Python preflight passes before final approval");
  await page.getByText(/서비스 게시:\s*미게시/).waitFor();
  await page.getByLabel("검수자", { exact: true }).fill("UI Verification Reviewer");
  await page.getByRole("checkbox", { name: /원본·공식명/ }).check();
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "서비스에 발행" && !button.disabled));
  checks.push("One final human approval enables publishing");
  assert.deepEqual(errors, []);
  await mkdir("artifacts/review-flow-v2", { recursive: true });
  await page.screenshot({ path: "artifacts/review-flow-v2/fixture-ui.png", fullPage: true });
  await writeFile("artifacts/review-flow-v2/ui-result.json", JSON.stringify({ checks, browser_errors: errors, production_content_changed: false }, null, 2));
  console.log(JSON.stringify({ checks, browser_errors: errors }));
} finally {
  await browser.close();
  await rm(imageRoot, { recursive: true, force: true });
}
