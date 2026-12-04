import { useEffect, useRef, useState } from "react";
import { groupReviewQueue, reviewGroupForId, type ReviewQueueGroup } from "@/lib/admin-content-review/review-queue";
import { isAutomaticReviewRecord, canRecordReviewResolution } from "@/lib/admin-content-review/review-resolution";
import type {
  EditorSelection,
  EvidenceMode,
  ReviewDraft,
} from "@/lib/admin-content-review/types";
import styles from "./AdminContentReview.module.css";

export type RightPanelTab = "source" | "queue" | "phases";
export type QueueFilter = "all" | "blocking" | "warning";

const tabLabels: Record<RightPanelTab, string> = {
  source: "원본 근거",
  queue: "검토 필요",
  phases: "작업 단계",
};

function evidenceModeLabel(mode: Exclude<EvidenceMode, null>): string {
  if (mode.kind === "tool") return `도구 ${mode.index + 1}`;
  if (mode.kind === "action_line") return `작업 문장 ${mode.index + 1}`;
  if (mode.kind === "step") return "STEP";
  if (mode.kind === "prompt") return "프롬프트";
  if (mode.kind === "warning") return "주의";
  return "더 알아보기";
}

interface SourceReviewPanelProps {
  draft: ReviewDraft;
  selection: EditorSelection;
  tab: RightPanelTab;
  queueFilter: QueueFilter;
  evidenceMode: EvidenceMode;
  onTabChange: (tab: RightPanelTab) => void;
  onQueueFilterChange: (filter: QueueFilter) => void;
  onSelect: (selection: EditorSelection) => void;
  onEvidenceToggle: (utteranceId: string) => void;
  onEvidenceModeClose: () => void;
}

function reviewTarget(group: ReviewQueueGroup): EditorSelection {
  return { kind: "review", reviewId: group.id };
}

function evidenceContext(draft: ReviewDraft, mode: Exclude<EvidenceMode, null>) {
  if (mode.kind === "tool") return {
    allowed: new Set(draft.script.map((row) => row.utterance_id)),
    selected: new Set(draft.video_detail.tools[mode.index]?.evidence.map((item) => item.utterance_id) ?? []),
  };
  const part = draft.draft_parts.find((value) => value.part_id === mode.partId);
  const step = part?.steps.find((value) => value.step_id === mode.stepId);
  if (!part || !step) return { allowed: new Set<string>(), selected: new Set<string>() };
  const allowed = new Set(
    mode.kind === "step" || mode.kind === "action_line"
      ? draft.script.map((row) => row.utterance_id)
      : part.source_utterance_ids,
  );
  const selected = new Set(
    mode.kind === "action_line"
      ? step.action_lines[mode.index]?.source_utterance_ids ?? []
      : mode.kind === "step"
      ? step.source_utterance_ids
      : mode.kind === "prompt"
        ? step.prompt?.evidence.map((value) => value.utterance_id) ?? []
        : mode.kind === "warning"
          ? step.warning?.evidence.map((value) => value.utterance_id) ?? []
          : step.learn_more[mode.index]?.evidence.map((value) => value.utterance_id) ?? [],
  );
  return { allowed, selected };
}

function selectedRows(draft: ReviewDraft, selection: EditorSelection) {
  const primary = new Set<string>();
  const context = new Set<string>();
  if (selection.kind === "part") {
    draft.draft_parts
      .find((part) => part.part_id === selection.partId)
      ?.source_utterance_ids.forEach((id) => primary.add(id));
  } else if (selection.kind === "step") {
    draft.draft_parts
      .find((part) => part.part_id === selection.partId)
      ?.steps.find((step) => step.step_id === selection.stepId)
      ?.source_utterance_ids.forEach((id) => primary.add(id));
  } else if (selection.kind === "phase" || selection.kind === "unassigned") {
    const phase = draft.action_phases.find((value) => value.phase_id === selection.phaseId);
    phase?.action_utterance_ids.forEach((id) => primary.add(id));
    phase?.context_utterance_ids.forEach((id) => context.add(id));
  } else if (selection.kind === "review") {
    reviewGroupForId(draft, selection.reviewId)?.utterance_ids.forEach((id) => primary.add(id));
  }
  return { primary, context };
}

export function SourceReviewPanel({
  draft,
  selection,
  tab,
  queueFilter,
  evidenceMode,
  onTabChange,
  onQueueFilterChange,
  onSelect,
  onEvidenceToggle,
  onEvidenceModeClose,
}: SourceReviewPanelProps) {
  const [sourceQuery, setSourceQuery] = useState("");
  const sourceList = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tab === "source" && evidenceMode) {
      sourceList.current?.querySelector('[data-picked="true"]')?.scrollIntoView({ block: "center" });
    }
  }, [tab, evidenceMode]);
  const highlighted = selectedRows(draft, selection);
  const picker = evidenceMode ? evidenceContext(draft, evidenceMode) : null;
  const sourceRows = draft.script.filter((row) => !sourceQuery.trim() || `${row.utterance_id} ${row.text}`.toLowerCase().includes(sourceQuery.trim().toLowerCase()));
  const chapterMap = new Map(
    draft.script_chapters.map((chapter) => [chapter.chapter_id, chapter]),
  );
  const queue = groupReviewQueue(draft).filter(
    (group) => queueFilter === "all" || group.severity === queueFilter,
  );

  return (
    <aside className={styles.rightPanel} aria-label="원본 근거와 검토 항목">
      <div className={styles.rightTabs} role="tablist" aria-label="검수 자료">
        {(["source", "queue", "phases"] as const).map((value) => (
          <button
            key={value}
            role="tab"
            aria-selected={tab === value}
            className={tab === value ? styles.rightTabActive : styles.rightTab}
            onClick={() => onTabChange(value)}
          >
            {tabLabels[value]}
          </button>
        ))}
      </div>

      {tab === "source" && (
        <div className={styles.rightContent}>
          {evidenceMode && (
            <div className={styles.evidenceModeBar}>
              <div>
                <strong>근거 구간 선택</strong>
                <span>{evidenceModeLabel(evidenceMode)}</span>
                <span>해당 문장이나 도구가 실제로 언급되는 원문을 선택하세요. 선택 후 완료를 누릅니다.</span>
              </div>
              <button onClick={onEvidenceModeClose}>완료</button>
            </div>
          )}
          <label className={styles.field}>원문 검색<input value={sourceQuery} onChange={(event) => setSourceQuery(event.target.value)} placeholder="단어 또는 발화 ID로 찾기" /></label>
          <div className={styles.scriptList} ref={sourceList}>
            {sourceRows.map((row, index) => {
              const previousChapter = sourceRows[index - 1]?.script_chapter_id;
              const showChapter = row.script_chapter_id !== previousChapter;
              const isPrimary = highlighted.primary.has(row.utterance_id);
              const isContext = highlighted.context.has(row.utterance_id);
              const canPick = Boolean(picker?.allowed.has(row.utterance_id));
              const isPicked = Boolean(picker?.selected.has(row.utterance_id));
              return (
                <div key={row.utterance_id}>
                  {showChapter && (
                    <div className={styles.chapterHeader}>
                      <span>{row.script_chapter_id ?? "챕터 없음"}</span>
                      <strong>
                        {row.script_chapter_id
                          ? chapterMap.get(row.script_chapter_id)?.title
                          : "미배치 스크립트"}
                      </strong>
                    </div>
                  )}
                  <label
                    data-picked={isPicked ? "true" : undefined}
                    className={`${styles.scriptRow} ${isPrimary ? styles.scriptRowPrimary : ""} ${isContext ? styles.scriptRowContext : ""} ${isPicked ? styles.scriptRowPicked : ""}`}
                  >
                    {evidenceMode && (
                      <input
                        type="checkbox"
                        checked={isPicked}
                        disabled={!canPick}
                        onChange={() => onEvidenceToggle(row.utterance_id)}
                        aria-label={`${row.utterance_id} 근거 구간 선택`}
                      />
                    )}
                    <span className={styles.scriptTime}>{row.timestamp}</span>
                    <span className={styles.scriptBody}>
                      <span>{row.text}</span>
                      <small>
                        {row.utterance_id}
                        {row.catchup_part_ids.length
                          ? ` · ${row.catchup_part_ids.join(", ")}`
                          : ""}
                      </small>
                    </span>
                  </label>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === "queue" && (
        <div className={styles.rightContent}>
          <div className={styles.filterRow}>
            {(["all", "blocking", "warning"] as const).map((value) => (
              <button
                key={value}
                className={queueFilter === value ? styles.filterActive : styles.filterButton}
                onClick={() => onQueueFilterChange(value)}
              >
                {value === "all" ? "전체" : value === "blocking" ? "필수 확인" : "주의"}
              </button>
            ))}
          </div>
          <div className={styles.queueList}>
            {queue.map((group) => {
              return (
                <button
                  key={group.id}
                  className={`${styles.queueCard} ${group.resolved ? styles.queueResolved : group.severity === "blocking" && !group.items.every(canRecordReviewResolution) ? styles.queueBlocking : styles.queueWarning}`}
                  onClick={() => onSelect(reviewTarget(group))}
                >
                  <span className={styles.queueCardTop}>
                    <strong>{group.label}</strong>
                    <span>{group.items.every(isAutomaticReviewRecord) ? "참고 기록" : group.resolved ? "해결됨" : group.severity === "blocking" ? "내용 확인" : "최종 검수에서 확인"}</span>
                  </span>
                  <span className={styles.queueMessage}>{group.explanation}</span>
                  <small>
                    {group.items.length > 1 ? `${group.items.length}건 묶음 · ` : ""}
                    {[group.part_id, group.phase_id, group.step_id].filter(Boolean).join(" · ") || "전체 구성"}
                  </small>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {tab === "phases" && (
        <div className={styles.rightContent}>
          <div className={styles.phaseList}>
            {draft.action_phases.map((phase) => {
              const excluded = draft.unassigned_phases.find(
                (item) => item.phase_id === phase.phase_id,
              )?.excluded_reason;
              const state = phase.assigned_part_id ?? (excluded ? "제외됨" : "미배치");
              return (
                <button
                  key={phase.phase_id}
                  className={styles.phaseCard}
                  onClick={() => onSelect({ kind: "phase", phaseId: phase.phase_id })}
                >
                  <span className={styles.phaseCardTop}>
                    <strong>{phase.phase_id}</strong>
                    <span className={phase.assigned_part_id || excluded ? styles.resolvedBadge : styles.blockingBadge}>
                      {state}
                    </span>
                  </span>
                  <b>{phase.phase_label}</b>
                  <span>{phase.operation}</span>
                  <small>
                    작업 {phase.action_utterance_ids.length} · 맥락 {phase.context_utterance_ids.length}
                  </small>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </aside>
  );
}
