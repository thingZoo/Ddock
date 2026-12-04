import test from "node:test";
import assert from "node:assert/strict";
import { readyReview } from "./test-fixture";
import { finalCheckReport, pythonIssues } from "./preflight-report";
import { withFinalReviewApproval } from "../admin-content-review/review-resolution";
import { validateReviewDraft, reviewForPublishValidation } from "../admin-content-review/validation";

test("Python duplicate projections become one located, actionable error", () => {
  const draft = readyReview();
  const code = "catchup_parts[0].steps[0].action_lines[0]:concept_only_action_line";
  const issues = pythonIssues(draft, [code, `publish:${code}`]);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].stepId, draft.draft_parts[0].steps[0].step_id);
  assert.match(issues[0].message, /Part\.1 · STEP 1 · 문장 1/);
  assert.ok(issues[0].message.includes(draft.draft_parts[0].steps[0].action_lines[0].text));
  assert.equal(finalCheckReport(draft, { errors: [code], warnings: [] }).canPublish, false);
});

test("one final approval covers human judgments without repeated typing or losing prior notes", () => {
  const draft = readyReview();
  draft.review_queue.push({ review_id: "human-judgment", type: "unaccounted_action_anchor", severity: "blocking", part_id: null, step_id: null, phase_id: null, utterance_ids: [], message: "전체 구성 확인" });
  const original = structuredClone(draft);
  assert.equal(validateReviewDraft(draft).canPublish, false);
  const approved = withFinalReviewApproval(draft);
  assert.equal(validateReviewDraft(approved).canPublish, true);
  assert.equal(reviewForPublishValidation(approved).review_queue.length, 0);
  assert.equal(approved.review_resolutions?.length, 1);
  assert.deepEqual(draft, original);
  approved.draft_parts[0].steps[0].source_utterance_ids = [];
  assert.equal(validateReviewDraft(withFinalReviewApproval(approved)).canPublish, false);
});
