import { cloneDraft, nextStepId, syncDerivedFields } from "./operations";
import { promptCandidates } from "./prompt-candidates";
import type { DraftStep, ReviewDraft } from "./types";

function targetStep(draft: ReviewDraft, partId: string, stepId: string) {
  const part = draft.draft_parts.find((item) => item.part_id === partId);
  const index = part?.steps.findIndex((item) => item.step_id === stepId) ?? -1;
  if (!part || index < 0) throw new Error("선택한 STEP을 찾지 못했습니다.");
  return { part, step: part.steps[index], index };
}

function setSources(draft: ReviewDraft, step: DraftStep, ids: string[]) {
  const chosen = new Set(ids);
  const rows = draft.script.filter((row) => chosen.has(row.utterance_id));
  step.source_utterance_ids = rows.map((row) => row.utterance_id);
  step.evidence = rows.map(({ utterance_id, start_seconds, end_seconds }) => ({ utterance_id, start_seconds, end_seconds }));
  step.playback_start_seconds = rows.length ? Math.min(...rows.map((row) => row.start_seconds)) : 0;
  step.playback_end_seconds = rows.length ? Math.max(...rows.map((row) => row.end_seconds)) : 0;
}

/** Original ID stays on the first card; all source refs and blocks survive. */
export function splitStepAtLine(draft: ReviewDraft, partId: string, stepId: string, splitIndex: number) {
  const next = cloneDraft(draft), { part, step, index } = targetStep(next, partId, stepId);
  if (!Number.isInteger(splitIndex) || splitIndex < 1 || splitIndex >= step.action_lines.length) throw new Error("문장 사이의 분리 위치를 선택해 주세요.");
  const originalIds = [...step.source_utterance_ids];
  const second = structuredClone(step);
  second.step_id = nextStepId(next, partId);
  second.action_lines = step.action_lines.slice(splitIndex);
  second.action_title = second.action_lines[0].text;
  second.prompt = null;
  second.warning = null;
  second.learn_more = [];
  step.action_lines = step.action_lines.slice(0, splitIndex);
  const secondIds = new Set(second.action_lines.flatMap((line) => line.source_utterance_ids));
  const firstIds = new Set([
    ...step.action_lines.flatMap((line) => line.source_utterance_ids),
    ...(step.prompt?.evidence.map((item) => item.utterance_id) ?? []),
    ...(step.warning?.evidence.map((item) => item.utterance_id) ?? []),
    ...step.learn_more.flatMap((item) => item.evidence.map((row) => row.utterance_id)),
    ...originalIds.filter((id) => !secondIds.has(id)),
  ]);
  setSources(next, step, firstIds.size ? [...firstIds] : originalIds);
  setSources(next, second, secondIds.size ? [...secondIds] : originalIds);
  step.needs_review = second.needs_review = part.needs_review = true;
  part.steps.splice(index + 1, 0, second);
  return syncDerivedFields(next);
}

export function duplicateStep(draft: ReviewDraft, partId: string, stepId: string) {
  const next = cloneDraft(draft), { part, step, index } = targetStep(next, partId, stepId);
  const copy = structuredClone(step);
  copy.step_id = nextStepId(next, partId);
  copy.needs_review = part.needs_review = true;
  part.steps.splice(index + 1, 0, copy);
  return syncDerivedFields(next);
}

/** Quotes are copied as ordered verbatim excerpts, never rewritten or invented. */
export function moveLineQuotesToPrompt(draft: ReviewDraft, partId: string, stepId: string, lineIndex: number) {
  const next = cloneDraft(draft), { part, step } = targetStep(next, partId, stepId);
  const line = step.action_lines[lineIndex];
  if (!line) throw new Error("선택한 작업 문장이 없습니다.");
  const candidates = promptCandidates(next, { ...step, source_utterance_ids: line.source_utterance_ids });
  if (!candidates.length) throw new Error("연결된 원문에 인용된 지시문이 없습니다. 원문 근거를 확인해 주세요.");
  const ids = new Set(candidates.map(({row}) => row.utterance_id));
  step.prompt = {
    text: candidates.map(({text}) => text).join("\n"), source_kind: "verbatim",
    evidence: next.script.filter((row) => ids.has(row.utterance_id)).map(({utterance_id, start_seconds, end_seconds}) => ({utterance_id, start_seconds, end_seconds})),
  };
  line.text = "아래 프롬프트를 붙여넣어요.";
  line.segments = [{ type: "text", text: line.text }];
  // Keep the complete original line and STEP evidence, including context.
  step.needs_review = part.needs_review = true;
  return syncDerivedFields(next);
}

const TITLE = "## 제목", ACTIONS = "## 작업 문장", PROMPT = "## 프롬프트";
export function stepText(step: DraftStep) {
  return `${TITLE}\n${step.action_title}\n\n${ACTIONS}\n${step.action_lines.map((line) => `- ${line.text}`).join("\n")}\n\n${PROMPT}\n${step.prompt?.text ?? ""}`;
}

/** Human text editing changes surface copy only; metadata remains private/intact. */
export function applyStepText(draft: ReviewDraft, partId: string, stepId: string, text: string) {
  const next = cloneDraft(draft), { part, step } = targetStep(next, partId, stepId);
  const normalized = text.replace(/\r\n/g, "\n");
  const match = normalized.match(/^## 제목\n([\s\S]*?)\n\s*## 작업 문장\n([\s\S]*?)\n\s*## 프롬프트\n?([\s\S]*)$/);
  if (!match) throw new Error("‘## 제목’, ‘## 작업 문장’, ‘## 프롬프트’ 구분은 남겨 주세요.");
  const title = match[1].trim();
  const lines = match[2].split("\n").map((line) => line.replace(/^\s*[-•]\s*/, "").trim()).filter(Boolean);
  if (!title || lines.length < 1 || lines.length > 4) throw new Error("제목과 작업 문장 1~4개를 입력해 주세요. 다른 행동은 별도 STEP으로 나눕니다.");
  step.action_title = title;
  const oldLines = step.action_lines;
  step.action_lines = lines.map((line, index) => {
    const same = oldLines.find((old) => old.text === line);
    if (same) return structuredClone(same);
    const ids = lines.length === oldLines.length ? oldLines[index].source_utterance_ids : step.source_utterance_ids;
    return { text: line, segments: [{ type: "text", text: line }], source_utterance_ids: [...ids] };
  });
  const prompt = match[3].trim();
  step.prompt = prompt ? { text: prompt, source_kind: "verbatim", evidence: structuredClone(step.prompt?.evidence.length ? step.prompt.evidence : step.evidence) } : null;
  step.needs_review = part.needs_review = true;
  return syncDerivedFields(next);
}
