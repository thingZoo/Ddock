import assert from "node:assert/strict";
import test from "node:test";

import { parseReviewDraft, parseReviewDraftText, ReviewImportError } from "./guards";
import {
  generatedDraftSummary,
  injectGeneratedDraft,
  parsePreprocessedInput,
  parsePreprocessedInputText,
} from "./local-ai";
import {
  addStep,
  assignPhaseToPart,
  copyStepToPart,
  createPartFromPhase,
  excludePhase,
  mergeParts,
  moveStepToPart,
  reorderPart,
  reorderStep,
  toggleEvidence,
} from "./operations";
import { groupReviewQueue } from "./review-queue";
import { toPublishedCandidate } from "./publish";
import {
  formatSourceDuration,
  formatSourcePublishedAt,
  sourceDisplayChannel,
  sourceDisplayTitle,
} from "./source-metadata";
import {
  loadLastReviewDraft,
  loadReviewDraft,
  saveReviewDraft,
  type StorageLike,
} from "./storage";
import { createReviewFixture } from "./test-fixture";
import { PUBLISHED_SCHEMA_VERSION } from "./types";
import { validateReviewDraft } from "./validation";
import {
  isPlausibleYoutubeApiKey,
  parseYoutubeVideoId,
  youtubeDraftFailureLabel,
  youtubeDraftStageLabels,
} from "./youtube-draft";

class MemoryStorage implements StorageLike {
  private values = new Map<string, string>();
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}

test("valid review JSON import", () => {
  const draft = createReviewFixture();
  assert.equal(parseReviewDraftText(JSON.stringify(draft)).source.video_id, "fixture-video");
});

test("old review JSON without optional source metadata still imports", () => {
  const draft = createReviewFixture();
  draft.source = { video_id: "legacy-video" };
  const parsed = parseReviewDraftText(JSON.stringify(draft));
  assert.equal(parsed.source.video_id, "legacy-video");
  assert.equal(sourceDisplayTitle(parsed.source), "제목 없는 영상");
});

test("source metadata helpers expose title and graceful fallbacks", () => {
  const draft = createReviewFixture();
  draft.source = {
    video_id: "metadata-video",
    title: "실제 영상 제목",
    channel_name: "실제 채널",
    published_at: "2026-03-03T05:48:29Z",
    duration_seconds: 2156,
    source_url: "https://www.youtube.com/watch?v=metadata-video",
  };
  assert.equal(sourceDisplayTitle(draft.source), "실제 영상 제목");
  assert.equal(sourceDisplayChannel(draft.source), "실제 채널");
  assert.equal(formatSourceDuration(draft.source.duration_seconds), "35분 56초");
  assert.equal(formatSourcePublishedAt(draft.source.published_at), "2026년 3월 3일");
  assert.equal(sourceDisplayTitle({ video_id: "missing" }), "제목 없는 영상");
  assert.equal(sourceDisplayChannel({ video_id: "missing" }), "채널 정보 없음");
});

test("invalid schema rejection", () => {
  const draft = createReviewFixture() as unknown as Record<string, unknown>;
  draft.schema_version = "invalid";
  assert.throws(() => parseReviewDraft(draft), ReviewImportError);
});

test("localStorage save and restore", () => {
  const storage = new MemoryStorage();
  saveReviewDraft(storage, createReviewFixture());
  assert.equal(loadLastReviewDraft(storage)?.source.video_id, "fixture-video");
});

test("different URL-generated video drafts use separate autosave keys", () => {
  const storage = new MemoryStorage();
  const first = createReviewFixture();
  const second = createReviewFixture();
  first.source.video_id = "video-one01";
  second.source.video_id = "video-two02";
  saveReviewDraft(storage, first);
  saveReviewDraft(storage, second);
  assert.equal(loadReviewDraft(storage, "video-one01")?.source.video_id, "video-one01");
  assert.equal(loadReviewDraft(storage, "video-two02")?.source.video_id, "video-two02");
  assert.equal(loadLastReviewDraft(storage)?.source.video_id, "video-two02");
});

test("supported YouTube URL forms are accepted", () => {
  assert.equal(parseYoutubeVideoId("https://www.youtube.com/watch?v=G0d9CHLpnnc"), "G0d9CHLpnnc");
  assert.equal(parseYoutubeVideoId("https://youtu.be/G0d9CHLpnnc"), "G0d9CHLpnnc");
  assert.equal(parseYoutubeVideoId("https://youtube.com/live/G0d9CHLpnnc"), "G0d9CHLpnnc");
});

test("invalid YouTube URL is rejected before orchestration", () => {
  assert.equal(parseYoutubeVideoId("https://example.com/watch?v=G0d9CHLpnnc"), null);
  assert.equal(parseYoutubeVideoId("not-a-url"), null);
});

test("YouTube API key is checked before it is sent", () => {
  assert.equal(isPlausibleYoutubeApiKey(`AIza${"a".repeat(35)}`), true);
  assert.equal(isPlausibleYoutubeApiKey(""), false);
  assert.equal(isPlausibleYoutubeApiKey("your-youtube-data-api-key"), false);
  assert.equal(isPlausibleYoutubeApiKey(`AIza${"a".repeat(36)}`), false);
});

test("orchestration stages and failures have operator-facing labels", () => {
  assert.equal(youtubeDraftStageLabels.PREPROCESSING, "스크립트를 정리하고 있어요");
  assert.equal(youtubeDraftStageLabels.GENERATING_STEPS, "STEP과 더 알아보기를 만들고 있어요");
  assert.equal(youtubeDraftFailureLabel("COLLECTING"), "영상 정보를 가져오지 못했어요");
  assert.equal(youtubeDraftFailureLabel("GENERATING_STEPS"), "AI 초안 생성 중 문제가 생겼어요");
});

test("PART edit keeps ID", () => {
  const draft = createReviewFixture();
  const id = draft.draft_parts[0].part_id;
  draft.draft_parts[0].title = "수정된 제목";
  assert.equal(draft.draft_parts[0].part_id, id);
});

test("PART reorder keeps IDs", () => {
  const draft = createPartFromPhase(createReviewFixture(), "PHASE-002");
  const ids = draft.draft_parts.map((part) => part.part_id);
  const reordered = reorderPart(draft, ids[1], -1);
  assert.deepEqual(reordered.draft_parts.map((part) => part.part_id), [ids[1], ids[0]]);
});

test("STEP add creates a unique ID", () => {
  const draft = createReviewFixture();
  const updated = addStep(draft, "PART-01");
  const ids = updated.draft_parts[0].steps.map((step) => step.step_id);
  assert.equal(ids.length, new Set(ids).size);
});

test("STEP reorder keeps IDs", () => {
  let draft = addStep(createReviewFixture(), "PART-01");
  const ids = draft.draft_parts[0].steps.map((step) => step.step_id);
  draft = reorderStep(draft, "PART-01", ids[1], -1);
  assert.deepEqual(draft.draft_parts[0].steps.map((step) => step.step_id), [ids[1], ids[0]]);
});

test("STEP copies to another PART with content and evidence", () => {
  const draft = createPartFromPhase(createReviewFixture(), "PHASE-002");
  const copied = copyStepToPart(draft, "PART-01", "PART-01-STEP-01", "PART-02");
  assert.equal(copied.draft_parts[0].steps.length, 1);
  assert.equal(copied.draft_parts[1].steps.length, 1);
  assert.equal(copied.draft_parts[1].steps[0].action_title, "MCP 탭을 열어요");
  assert.equal(copied.draft_parts[1].steps[0].parent_part_id, "PART-02");
  assert.ok(copied.draft_parts[1].source_utterance_ids.includes("UT-00001"));
});

test("STEP moves to another PART and leaves no duplicate", () => {
  const draft = createPartFromPhase(createReviewFixture(), "PHASE-002");
  const moved = moveStepToPart(draft, "PART-01", "PART-01-STEP-01", "PART-02");
  assert.equal(moved.draft_parts[0].steps.length, 0);
  assert.equal(moved.draft_parts[1].steps.length, 1);
  assert.equal(moved.draft_parts[1].steps[0].parent_part_id, "PART-02");
  assert.notEqual(moved.draft_parts[1].steps[0].step_id, "PART-01-STEP-01");
});

test("STEP evidence selection can extend the parent PART range", () => {
  const draft = createReviewFixture();
  const updated = toggleEvidence(
    draft,
    { kind: "step", partId: "PART-01", stepId: "PART-01-STEP-01" },
    "UT-00004",
  );
  assert.ok(updated.draft_parts[0].steps[0].source_utterance_ids.includes("UT-00004"));
  assert.ok(updated.draft_parts[0].source_utterance_ids.includes("UT-00004"));
  assert.ok(updated.draft_parts[0].action_utterance_ids.includes("UT-00004"));
});

test("unassigned phase assigns to existing PART", () => {
  const draft = assignPhaseToPart(createReviewFixture(), "PHASE-002", "PART-01");
  assert.equal(draft.action_phases[1].assigned_part_id, "PART-01");
  assert.equal(draft.unassigned_phases.length, 0);
});

test("unassigned phase creates PART", () => {
  const draft = createPartFromPhase(createReviewFixture(), "PHASE-002");
  assert.equal(draft.draft_parts.length, 2);
  assert.equal(draft.action_phases[1].assigned_part_id, draft.draft_parts[1].part_id);
});

test("phase exclusion requires reason", () => {
  assert.throws(() => excludePhase(createReviewFixture(), "PHASE-002", "  "));
  assert.equal(
    excludePhase(createReviewFixture(), "PHASE-002", "반복 설명").unassigned_phases[0]
      .excluded_reason,
    "반복 설명",
  );
});

test("blocking unassigned phase prevents candidate", () => {
  assert.equal(validateReviewDraft(createReviewFixture()).canPublish, false);
});

test("excluded phase clears unassigned blocker", () => {
  const draft = excludePhase(createReviewFixture(), "PHASE-002", "중복 workflow");
  const report = validateReviewDraft(draft);
  assert.equal(
    report.issues.some((issue) => issue.code === "unresolved_unassigned_phase"),
    false,
  );
});

test("STEP evidence outside PART is rejected", () => {
  const draft = createReviewFixture();
  draft.draft_parts[0].steps[0].source_utterance_ids = ["UT-00004"];
  assert.ok(
    validateReviewDraft(draft).issues.some(
      (issue) => issue.code === "step_evidence_outside_part",
    ),
  );
});

test("Learn More evidence outside PART is rejected", () => {
  const draft = createReviewFixture();
  draft.draft_parts[0].steps[0].learn_more = [
    {
      question: "왜인가요?",
      body: "설명",
      source_timestamp: "00:30",
      evidence: [{ utterance_id: "UT-00004", start_seconds: 30, end_seconds: 38 }],
    },
  ];
  assert.ok(
    validateReviewDraft(draft).issues.some(
      (issue) => issue.code === "learn_more_evidence_outside_part",
    ),
  );
});

test("duplicate IDs are rejected", () => {
  const draft = createReviewFixture();
  draft.draft_parts.push(structuredClone(draft.draft_parts[0]));
  assert.ok(
    validateReviewDraft(draft).issues.some((issue) => issue.code === "duplicate_part_id"),
  );
});

test("draft converts to published candidate", () => {
  const published = toPublishedCandidate(createReviewFixture());
  assert.ok(Array.isArray(published.catchup_parts));
  assert.equal("draft_parts" in published, false);
});

test("review-only fields are removed", () => {
  const published = toPublishedCandidate(createReviewFixture()) as unknown as Record<
    string,
    unknown
  >;
  assert.equal("action_phases" in published, false);
  assert.equal("unassigned_phases" in published, false);
  assert.equal("review_queue" in published, false);
  assert.equal(
    "review_reasons" in (published.catchup_parts as Record<string, unknown>[])[0],
    false,
  );
});

test("published schema version is correct", () => {
  assert.equal(
    toPublishedCandidate(createReviewFixture()).schema_version,
    PUBLISHED_SCHEMA_VERSION,
  );
});

test("valid preprocessing JSON import", () => {
  const input = {
    schema_version: "script_preprocessing_v0.3.16",
    video_id: "fixture-video",
    normalized_utterances: [{ utterance_id: "UT-00001", final_text: "메뉴를 엽니다." }],
  };
  assert.equal(parsePreprocessedInputText(JSON.stringify(input)).video_id, "fixture-video");
});

test("review JSON is rejected as preprocessing input", () => {
  assert.throws(() => parsePreprocessedInput(createReviewFixture()), ReviewImportError);
});

test("unsupported preprocessing schema is rejected", () => {
  assert.throws(
    () =>
      parsePreprocessedInput({
        schema_version: "script_preprocessing_v0.2",
        video_id: "fixture-video",
        normalized_utterances: [{}],
      }),
    ReviewImportError,
  );
});

test("generated review draft is parsed and derived fields are synchronized", () => {
  const generated = createReviewFixture();
  generated.draft_parts[0].steps[0].order = 99;
  const injected = injectGeneratedDraft(generated);
  assert.equal(injected.draft_parts[0].steps[0].order, 1);
});

test("completed_with_review draft exposes Korean status and blocking summary", () => {
  const generated = injectGeneratedDraft(createReviewFixture());
  const summary = generatedDraftSummary(generated);
  assert.equal(summary.label, "초안 생성 완료 · 검토 필요");
  assert.equal(summary.partCount, generated.draft_parts.length);
  assert.equal(summary.stepCount, generated.draft_parts.flatMap((part) => part.steps).length);
  assert.equal(summary.blockingCount, 1);
});

test("generated draft with blocking items still injects into Admin state", () => {
  const generated = createReviewFixture();
  generated.curation_generation.status = "completed_with_review";
  const injected = injectGeneratedDraft(generated);
  assert.equal(injected.curation_generation.status, "completed_with_review");
  assert.ok(injected.review_queue.some((item) => item.severity === "blocking"));
});

test("failed generated draft parsing does not mutate the current draft", () => {
  const current = createReviewFixture();
  const snapshot = structuredClone(current);
  assert.throws(() => injectGeneratedDraft({ schema_version: "invalid" }), ReviewImportError);
  assert.deepEqual(current, snapshot);
});

test("repeated workflow grouping warnings are presented as one review group", () => {
  const draft = createReviewFixture();
  draft.review_queue.push(
    {
      review_id: "REV-010",
      type: "workflow_grouping_review",
      severity: "warning",
      part_id: null,
      phase_id: null,
      step_id: null,
      utterance_ids: ["UT-00001"],
      message: "composition:conflicting_action_classification:A34",
    },
    {
      review_id: "REV-011",
      type: "workflow_grouping_review",
      severity: "warning",
      part_id: null,
      phase_id: null,
      step_id: null,
      utterance_ids: ["UT-00002"],
      message: "composition:conflicting_action_classification:A35",
    },
  );
  const group = groupReviewQueue(draft).find((item) => item.type === "workflow_grouping_review");
  assert.equal(group?.items.length, 2);
  assert.deepEqual(group?.utterance_ids, ["UT-00001", "UT-00002"]);
  assert.match(group?.action || "", /PART/);
});

test("part merge preserves steps and requires a fresh review", () => {
  const draft = createReviewFixture();
  const second = structuredClone(draft.draft_parts[0]);
  second.part_id = "PART-02";
  second.order = 2;
  second.title = "두 번째 작업을 해요";
  second.steps[0].step_id = "PART-02-STEP-01";
  second.steps[0].parent_part_id = "PART-02";
  second.needs_review = false;
  second.review_reasons = [];
  draft.draft_parts.push(second);
  const merged = mergeParts(draft, "PART-01", "PART-02");
  assert.equal(merged.draft_parts.length, 1);
  assert.equal(merged.draft_parts[0].steps.length, 2);
  assert.equal(merged.draft_parts[0].needs_review, true);
  assert.ok(merged.review_queue.some((item) => item.type === "part_needs_review"));
});
