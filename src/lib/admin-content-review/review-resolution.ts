import type { ReviewDraft, ReviewQueueItem, ReviewResolution } from "./types";

// These have concrete editing controls and must satisfy their structural rules.
export function canRecordReviewResolution(item: ReviewQueueItem): boolean {
  return !["unassigned_phase", "part_needs_review", "step_needs_review"].includes(item.type);
}

/** One final human approval covers judgment items; concrete errors remain checked. */
export function withFinalReviewApproval(draft: ReviewDraft): ReviewDraft {
  const next = structuredClone(draft);
  const ids = next.review_queue.filter((item) => canRecordReviewResolution(item) && !currentReviewResolution(next, item)).map((item) => item.review_id);
  if (ids.length) recordReviewResolutions(next, ids, "최종 검수 승인에서 원본과 수정 내용을 함께 확인했습니다.");
  return next;
}

export function isAutomaticReviewRecord(item: ReviewQueueItem): boolean {
  return item.severity !== "blocking" && ["prompt_removed", "unsupported_claim_removed", "supplemental_action_anchor", "workflow_grouping_review", "writing_style_review"].includes(item.type);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().filter((key) => object[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableJson(object[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Exact context comparison, not a replacement for source or a publish approval. */
export function reviewResolutionContext(draft: ReviewDraft, item: ReviewQueueItem): string {
  const parts = item.part_id
    ? draft.draft_parts.filter((part) => part.part_id === item.part_id)
    : draft.draft_parts;
  const sourceIds = new Set([
    ...item.utterance_ids,
    ...parts.flatMap((part) => part.source_utterance_ids),
  ]);
  return stableJson({
    source: draft.source,
    item,
    parts,
    video_detail: draft.video_detail,
    phases: draft.action_phases,
    unassigned_phases: draft.unassigned_phases,
    script_chapters: draft.script_chapters,
    script: draft.script.filter((row) => sourceIds.has(row.utterance_id)),
  });
}

export function currentReviewResolution(draft: ReviewDraft, item: ReviewQueueItem): ReviewResolution | undefined {
  const latest = draft.review_resolutions?.findLast((entry) => entry.review_id === item.review_id);
  if (!canRecordReviewResolution(item) || !latest || latest.revoked_at ||
    typeof latest.note !== "string" || !latest.note.trim() || latest.note.length > 2000 ||
    !Number.isFinite(Date.parse(latest.resolved_at)) ||
    latest.context !== reviewResolutionContext(draft, item)) return undefined;
  return latest;
}

export function recordReviewResolutions(draft: ReviewDraft, reviewIds: string[], note: string): void {
  const trimmed = note.trim();
  if (!trimmed || trimmed.length > 2000) throw new Error("해결 내용을 1~2,000자로 적어 주세요.");
  const items = draft.review_queue.filter((item) => reviewIds.includes(item.review_id));
  if (!items.length || items.some((item) => !canRecordReviewResolution(item)))
    throw new Error("이 항목은 관련 편집 화면에서 검토를 완료해 주세요.");
  const resolved_at = new Date().toISOString();
  draft.review_resolutions ??= [];
  for (const item of items) draft.review_resolutions.push({
    review_id: item.review_id,
    note: trimmed,
    resolved_at,
    context: reviewResolutionContext(draft, item),
  });
}

export function revokeReviewResolutions(draft: ReviewDraft, reviewIds: string[]): void {
  for (const entry of draft.review_resolutions ?? []) {
    if (reviewIds.includes(entry.review_id) && !entry.revoked_at)
      entry.revoked_at = new Date().toISOString();
  }
}
