import type { ReviewDraft, ValidationIssue, ValidationReport } from "../admin-content-review/types";

export function pythonIssues(draft: ReviewDraft, errors: string[]): ValidationIssue[] {
  return [...new Set(errors.map((value) => value.replace(/^publish:/, "")))].map((error, index) => {
    const match = error.match(/catchup_parts\[(\d+)\](?:\.steps\[(\d+)\])?(?:\.action_lines\[(\d+)\])?/);
    const part = match ? draft.draft_parts[Number(match[1])] : undefined;
    const step = match?.[2] !== undefined ? part?.steps[Number(match[2])] : undefined;
    const line = match?.[3] !== undefined ? step?.action_lines[Number(match[3])] : undefined;
    const toolMatch = error.match(/video_detail\.tools\[(\d+)\]/);
    const toolIndex = toolMatch ? Number(toolMatch[1]) : undefined;
    const tool = toolIndex !== undefined ? draft.video_detail.tools[toolIndex] : undefined;
    const location = toolMatch ? `영상 정보 · 도구 ${toolIndex! + 1}${tool?.name ? ` (${tool.name})` : ""}` : part ? `Part.${part.order}${step ? ` · STEP ${step.order}` : ""}${line ? ` · 문장 ${Number(match![3]) + 1}` : ""}` : "콘텐츠";
    const detail = error.endsWith(":concept_only_action_line")
      ? "연결한 원문에서 실행 동작을 확인하지 못했습니다. 배경 설명이면 더 알아보기로 옮기고, 실행 문장이면 실제 동작을 말한 원문을 연결해 주세요."
      : toolMatch && error.endsWith(":evidence_required")
        ? "도구가 언급되는 원문이 연결되지 않았습니다. ‘도구 근거 선택’에서 원문을 선택해 주세요."
      : error.endsWith(":unsupported_prompt")
        ? "프롬프트가 연결된 원문과 일치하지 않습니다. 원문에 나온 실제 지시문을 그대로 선택해 주세요."
      : error.endsWith(":missing_prompt_source_cue")
        ? "연결된 원문에서 AI에게 입력하는 지시문임을 확인하지 못했습니다. 프롬프트를 말하는 원문 구간을 선택해 주세요."
      : error.endsWith(":text_must_equal_joined_segments")
        ? "문장 내용과 세부 형식이 일치하지 않습니다. 문장을 다시 저장해 주세요."
        : `최종 검증을 통과하지 못했습니다. (${error})`;
    return { id: `PYTHON-${index + 1}`, severity: "blocking", code: error.split(":").at(-1) ?? "python_validation", message: `${location}: ${line ? `“${line.text}” — ` : ""}${detail}`, partId: part?.part_id, stepId: step?.step_id, lineIndex: match?.[3] !== undefined ? Number(match[3]) : undefined, toolIndex, utteranceIds: line?.source_utterance_ids ?? step?.source_utterance_ids };
  });
}

export function finalCheckReport(draft: ReviewDraft, result: { errors: string[]; warnings: string[] }): ValidationReport {
  const issues = pythonIssues(draft, result.errors);
  return { issues, errorCount: issues.length, blockingCount: issues.length, warningCount: result.warnings.length, canPublish: issues.length === 0 };
}
