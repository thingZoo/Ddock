import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { readyReview } from "../publication/test-fixture";
import { parseReviewDraftText } from "./guards";
import { syncDerivedFields } from "./operations";
import { toPublishedCandidate } from "./publish";
import { groupReviewQueue } from "./review-queue";
import { currentReviewResolution, recordReviewResolutions, revokeReviewResolutions } from "./review-resolution";
import { isReviewItemResolved, reviewForPublishValidation, validateReviewDraft } from "./validation";
import type { ReviewQueueItem } from "./types";

function fixture() {
  const draft = readyReview();
  const item: ReviewQueueItem = {
    review_id: "REVIEW-UNACCOUNTED", type: "unaccounted_action_anchor", severity: "blocking",
    part_id: null, phase_id: null, step_id: null,
    utterance_ids: [draft.script[0].utterance_id], message: "원본 작업의 반영 여부를 확인하세요.",
  };
  draft.review_queue.push(item);
  return { draft, item };
}

test("global action review can be completed with a note without erasing original records", () => {
  const { draft, item } = fixture();
  const original = structuredClone(draft);
  assert.equal(validateReviewDraft(draft).canPublish, false);
  recordReviewResolutions(draft, [item.review_id], "기존 STEP 1에 포함된 행동임을 원본과 대조했습니다.");
  assert.equal(isReviewItemResolved(draft, item), true);
  assert.equal(groupReviewQueue(draft)[0].resolved, true);
  assert.equal(validateReviewDraft(draft).canPublish, true);
  assert.deepEqual(draft.review_queue, original.review_queue);
  assert.deepEqual(draft.script, original.script);
  assert.deepEqual(draft.draft_parts, original.draft_parts);
  assert.deepEqual(draft.action_phases, original.action_phases);
  assert.equal("review_resolutions" in toPublishedCandidate(draft), false);
});

test("decisions persist through JSON import and derived-field synchronization", () => {
  const { draft, item } = fixture();
  recordReviewResolutions(draft, [item.review_id], "완료한 수정과 근거를 확인했습니다.");
  const restored = syncDerivedFields(parseReviewDraftText(JSON.stringify(draft)));
  assert.equal(isReviewItemResolved(restored, item), true);
  assert.equal(restored.review_resolutions?.[0].note, draft.review_resolutions?.[0].note);
});

test("content edits invalidate previous decisions, while history remains", () => {
  const { draft, item } = fixture();
  recordReviewResolutions(draft, [item.review_id], "근거를 확인했습니다.");
  draft.draft_parts[0].steps[0].action_title = "수정한 행동 제목";
  assert.equal(isReviewItemResolved(draft, item), false);
  assert.equal(validateReviewDraft(draft).canPublish, false);
  recordReviewResolutions(draft, [item.review_id], "수정 후 다시 대조했습니다.");
  assert.equal(isReviewItemResolved(draft, item), true);
  assert.equal(draft.review_resolutions?.length, 2);
});

test("revocation blocks publishing and preserves audit notes", () => {
  const { draft, item } = fixture();
  recordReviewResolutions(draft, [item.review_id], "검토했습니다.");
  revokeReviewResolutions(draft, [item.review_id]);
  assert.equal(currentReviewResolution(draft, item), undefined);
  assert.equal(validateReviewDraft(draft).canPublish, false);
  assert.ok(draft.review_resolutions?.[0].revoked_at);
});

test("human decisions cannot dismiss concrete part, step or unassigned-phase requirements", () => {
  const { draft, item } = fixture();
  for (const type of ["part_needs_review", "step_needs_review", "unassigned_phase"] as const) {
    item.type = type;
    assert.throws(() => recordReviewResolutions(draft, [item.review_id], "확인했습니다."));
  }
  item.type = "unaccounted_action_anchor";
  recordReviewResolutions(draft, [item.review_id], "확인했습니다.");
  draft.draft_parts[0].steps[0].source_utterance_ids = [];
  // A fresh decision must still not satisfy the independent evidence validator.
  recordReviewResolutions(draft, [item.review_id], "확인했습니다.");
  assert.equal(validateReviewDraft(draft).canPublish, false);
});

test("blank notes and changed review targets cannot reuse an old decision", () => {
  const { draft, item } = fixture();
  assert.throws(() => recordReviewResolutions(draft, [item.review_id], "  "));
  recordReviewResolutions(draft, [item.review_id], "확인했습니다.");
  item.utterance_ids = ["another-anchor"];
  assert.equal(isReviewItemResolved(draft, item), false);
});

test("global PART review follows every remaining PART instead of blocking forever", () => {
  const draft = readyReview();
  const item: ReviewQueueItem = { review_id: "REVIEW-ALL-PARTS", type: "part_needs_review", severity: "blocking", part_id: null, phase_id: null, step_id: null, utterance_ids: [], message: "전체 PART 검수" };
  draft.review_queue.push(item);
  draft.draft_parts[0].needs_review = true;
  assert.equal(isReviewItemResolved(draft, item), false);
  draft.draft_parts[0].needs_review = false;
  assert.equal(isReviewItemResolved(draft, item), true);
});

test("part-scoped action warnings require actual anchor coverage or an explicit human decision", () => {
  const { draft, item } = fixture();
  item.part_id = draft.draft_parts[0].part_id;
  item.utterance_ids = ["missing-anchor"];
  assert.equal(isReviewItemResolved(draft, item), false);
  recordReviewResolutions(draft, [item.review_id], "중복된 설명이라 기존 행동으로 충분함을 확인했습니다.");
  assert.equal(isReviewItemResolved(draft, item), true);
});

test("Python final validator accepts resolved projection and still rejects missing evidence", () => {
  const { draft, item } = fixture();
  recordReviewResolutions(draft, [item.review_id], "원본 행동이 기존 STEP에 포함되어 있습니다.");
  const validated = reviewForPublishValidation(draft);
  assert.equal(validated.review_resolutions, undefined);
  assert.ok(draft.review_resolutions?.length);
  const run = () => {
    const r = spawnSync("python3", [path.join(process.cwd(), "internal-tools/youtube-content-pipeline/ddock_publication_validator.py")], {
      input: JSON.stringify({ review: validated, content: toPublishedCandidate(validated) }), encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    assert.ok(r.stdout, r.stderr);
    return JSON.parse(r.stdout) as { errors: string[] };
  };
  assert.deepEqual(run().errors, []);
  validated.draft_parts[0].steps[0].source_utterance_ids = [];
  assert.ok(run().errors.length > 0);
});
