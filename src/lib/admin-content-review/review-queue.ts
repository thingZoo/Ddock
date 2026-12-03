import type { ReviewDraft, ReviewQueueItem } from "./types";
import { isReviewItemResolved } from "./validation";

export interface ReviewQueueGroup {
  id: string;
  type: ReviewQueueItem["type"];
  severity: ReviewQueueItem["severity"];
  label: string;
  explanation: string;
  action: string;
  part_id: string | null;
  phase_id: string | null;
  step_id: string | null;
  utterance_ids: string[];
  items: ReviewQueueItem[];
  resolved: boolean;
}

const labels: Record<ReviewQueueItem["type"], string> = {
  unassigned_phase: "미배치 작업",
  phase_context_too_broad: "작업 맥락 범위 확인",
  part_needs_review: "PART 검토 필요",
  step_needs_review: "STEP 검토 필요",
  excluded_action: "제외된 작업",
  unattached_context: "연결되지 않은 맥락",
  unsupported_claim_removed: "근거 없는 문장 제거",
  script_not_human_verified: "스크립트 검수 필요",
  uncertain_entity: "이름 확인 필요",
  checkpoint_missing: "완료 확인 근거 없음",
  prompt_removed: "프롬프트 제거",
  weak_grounding: "근거 연결 확인",
  source_claim_needs_verification: "원본 주장 확인 필요",
  unaccounted_action_anchor: "확인되지 않은 작업",
  low_action_anchor_coverage: "PART에 빠진 작업",
  supplemental_action_anchor: "추가로 발견한 작업",
  possible_duplicate_part: "비슷한 PART",
  workflow_grouping_review: "PART 구성 판단 확인",
  writing_style_review: "사용자 문구 확인",
};

const guidance: Record<ReviewQueueItem["type"], { explanation: string; action: string }> = {
  unassigned_phase: {
    explanation: "원본에서 찾은 작업이 아직 어떤 PART에도 연결되지 않았어요.",
    action: "작업 단계 탭에서 PART에 연결하거나 제외 이유를 적어 주세요.",
  },
  phase_context_too_broad: {
    explanation: "작업과 함께 묶인 설명 범위가 넓어 자동 판단이 어려워요.",
    action: "원본 근거를 보고 이 작업에 꼭 필요한 문장만 남겨 주세요.",
  },
  part_needs_review: {
    explanation: "AI가 만든 PART의 제목·목표·STEP 구성을 사람이 확인해야 해요.",
    action: "내용을 확인한 뒤 PART의 ‘검토 필요’를 해제해 주세요.",
  },
  step_needs_review: {
    explanation: "이 STEP의 행동이나 근거 연결을 사람이 확인해야 해요.",
    action: "STEP 내용과 원본 근거를 확인한 뒤 ‘검토 필요’를 해제해 주세요.",
  },
  excluded_action: {
    explanation: "원본에서 찾은 작업이 사용자 STEP에서 제외되었어요.",
    action: "제외가 맞는지, 이유가 충분한지 확인해 주세요.",
  },
  unattached_context: {
    explanation: "원본 설명이 아직 PART나 STEP 근거에 연결되지 않았어요.",
    action: "필요한 설명이면 관련 PART에 연결하고, 불필요하면 그대로 두세요.",
  },
  unsupported_claim_removed: {
    explanation: "원본으로 확인할 수 없는 문장은 초안에서 자동으로 제거했어요.",
    action: "삭제된 내용이 꼭 필요하지 않은지 원본만 확인해 주세요.",
  },
  script_not_human_verified: {
    explanation: "스크립트가 자동 전처리 결과라 고유명이나 숫자에 오인식이 있을 수 있어요.",
    action: "원본 영상과 대조해 중요한 명칭과 숫자를 확인해 주세요.",
  },
  uncertain_entity: {
    explanation: "제품명·기능명 등 공식 표기를 확정하지 못했어요.",
    action: "원본 화면이나 공식 이름을 확인해 표기를 바로잡아 주세요.",
  },
  checkpoint_missing: {
    explanation: "작업이 끝났다는 결과 화면이나 확인 문장이 충분하지 않아요.",
    action: "STEP에 완료 기준이 있는지 확인해 주세요. 필요하면 더 알아보기에 보충해도 돼요.",
  },
  prompt_removed: {
    explanation: "원본에 실제 문장 그대로 존재하지 않는 프롬프트를 자동으로 제거했어요.",
    action: "프롬프트가 필요하면 원본 근거에 있는 문장 그대로 다시 넣어 주세요.",
  },
  weak_grounding: {
    explanation: "사용자 문구와 연결된 원본 근거가 약해요.",
    action: "원본 근거 탭에서 해당 행동을 직접 뒷받침하는 문장을 선택해 주세요.",
  },
  source_claim_needs_verification: {
    explanation: "영상 속 주장이나 설명을 원본 기준으로 한 번 더 확인해야 해요.",
    action: "원본 문장과 사용자 문구가 같은 의미인지 확인해 주세요.",
  },
  unaccounted_action_anchor: {
    explanation: "원본에서 찾은 작업이 어떤 STEP에도 반영되지 않았어요.",
    action: "관련 STEP에 이미 포함됐는지 확인하고, 빠졌다면 STEP을 추가해 주세요.",
  },
  low_action_anchor_coverage: {
    explanation: "원본의 작업 중 일부만 PART에 반영되었어요.",
    action: "빠진 작업을 기존 STEP에 합치거나 새 STEP으로 추가해 주세요.",
  },
  supplemental_action_anchor: {
    explanation: "두 번째 검토에서 추가 행동 후보를 발견했어요.",
    action: "기존 STEP에 같은 행동이 있으면 추가하지 않아도 돼요. 없을 때만 반영해 주세요.",
  },
  possible_duplicate_part: {
    explanation: "서로 비슷한 목표를 가진 PART가 있어요.",
    action: "같은 흐름이면 병합하고, 결과가 다르면 분리 상태를 유지해 주세요.",
  },
  workflow_grouping_review: {
    explanation: "AI가 같은 원본 작업을 핵심·보조·제외 후보로 다르게 판단했어요. 원본 작업은 삭제되지 않았습니다.",
    action: "PART 묶음과 순서만 확인해 주세요. 같은 행동이 STEP에 이미 있으면 별도 조치가 필요 없어요.",
  },
  writing_style_review: {
    explanation: "사용자 문구가 길거나 딱딱해 자동 기준에 걸렸어요.",
    action: "뜻은 유지하고 짧은 한국어 해요체와 행동형 제목으로 다듬어 주세요.",
  },
};

function groupKey(item: ReviewQueueItem) {
  if (item.type === "workflow_grouping_review") return `${item.type}:${item.severity}`;
  return [item.type, item.severity, item.part_id, item.phase_id, item.step_id].join(":");
}

export function groupReviewQueue(draft: ReviewDraft): ReviewQueueGroup[] {
  const groups = new Map<string, ReviewQueueItem[]>();
  for (const item of draft.review_queue) {
    const key = groupKey(item);
    groups.set(key, [...(groups.get(key) || []), item]);
  }
  return [...groups.entries()].map(([key, items]) => {
    const first = items[0];
    const info = guidance[first.type];
    return {
      id: key,
      type: first.type,
      severity: first.severity,
      label: labels[first.type],
      explanation: info.explanation,
      action: info.action,
      part_id: first.part_id,
      phase_id: first.phase_id,
      step_id: first.step_id,
      utterance_ids: [...new Set(items.flatMap((item) => item.utterance_ids))],
      items,
      resolved: items.every((item) => isReviewItemResolved(draft, item)),
    };
  });
}

export function reviewGroupForId(draft: ReviewDraft, reviewId: string | undefined) {
  if (!reviewId) return null;
  return groupReviewQueue(draft).find(
    (group) => group.id === reviewId || group.items.some((item) => item.review_id === reviewId),
  ) || null;
}
