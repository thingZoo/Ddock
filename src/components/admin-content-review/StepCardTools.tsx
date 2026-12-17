import { useState } from "react";
import { LearningCard } from "@/components/LearningCard";
import { publishedContentToCourse } from "@/lib/published-content/adapter";
import { toPublishedCandidate } from "@/lib/admin-content-review/publish";
import { applyStepText, duplicateStep, moveLineQuotesToPrompt, splitStepAtLine, stepText } from "@/lib/admin-content-review/card-editing";
import { promptCandidates } from "@/lib/admin-content-review/prompt-candidates";
import type { DraftStep, ReviewDraft } from "@/lib/admin-content-review/types";
import styles from "./AdminContentReview.module.css";

export function StepCardTools({ draft, partId, step, replace }: { draft: ReviewDraft; partId: string; step: DraftStep; replace: (next: ReviewDraft) => void }) {
  const [splitAt, setSplitAt] = useState(1);
  const [text, setText] = useState<string | null>(null);
  const [editingVersion, setEditingVersion] = useState("");
  const [message, setMessage] = useState("");
  const [undo, setUndo] = useState<{ before: ReviewDraft; after: string } | null>(null);
  const presentation = publishedContentToCourse(toPublishedCandidate(draft)).parts.flatMap((part) => part.steps).find((item) => item.id === step.step_id);
  const apply = (work: () => ReviewDraft, success: string) => {
    try {
      const next = work();
      setUndo({ before: structuredClone(draft), after: JSON.stringify(next) });
      replace(next);
      setMessage(success);
      return true;
    } catch (error) { setMessage(error instanceof Error ? error.message : "수정하지 못했습니다."); return false; }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(text ?? stepText(step)); setMessage("STEP 문구 전체를 복사했습니다."); }
    catch { setMessage("아래 편집란의 문구를 직접 선택해 복사할 수 있습니다."); }
  };
  return <section className={styles.editorCard} aria-label="카드 구성 편집">
    <div className={styles.cardHeader}><div><span className={styles.eyebrow}>한 STEP, 한 행동</span><h3>짧은 카드로 정리해요</h3></div></div>
    <p className={styles.helperText}>긴 설명은 줄이고, 실제 지시문은 복사 프롬프트에 둡니다. 내용이 다른 행동은 아래에서 나누세요.</p>
    <div className={styles.actionRow}>
      <button className={styles.secondaryButton} onClick={() => { setText(stepText(step)); setEditingVersion(JSON.stringify(step)); setMessage(""); }}>STEP 문구 한 번에 편집</button>
      <button className={styles.secondaryButton} onClick={() => void copy()}>STEP 문구 전체 복사</button>
      <button className={styles.secondaryButton} onClick={() => apply(() => duplicateStep(draft, partId, step.step_id), "같은 PART의 바로 다음에 STEP을 복제했습니다.")}>이 STEP 복제</button>
    </div>
    {step.action_lines.length > 1 && <div className={styles.actionRow}>
      <label className={styles.field}>분리 위치<select value={splitAt} onChange={(event) => setSplitAt(Number(event.target.value))}>{step.action_lines.slice(0, -1).map((_, index) => <option key={index} value={index + 1}>문장 {index + 1} 뒤에서 나누기</option>)}</select></label>
      <button className={styles.secondaryButton} onClick={() => apply(() => splitStepAtLine(draft, partId, step.step_id, splitAt), "두 STEP으로 나눴습니다. 프롬프트·주의·더 알아보기는 원래 STEP에 보존됩니다.")}>두 STEP으로 나누기</button>
    </div>}
    {step.action_lines.map((line, index) => promptCandidates(draft, { ...step, source_utterance_ids: line.source_utterance_ids }).length > 0 && <button className={styles.secondaryButton} key={index} onClick={() => apply(() => moveLineQuotesToPrompt(draft, partId, step.step_id, index), "인용된 지시문을 한 프롬프트로 묶고 작업 안내를 줄였습니다. 문구는 한 번에 편집할 수 있습니다.")}>문장 {index + 1} 인용문을 프롬프트로 옮기기</button>)}
    {text !== null && <div className={styles.formStack}>
      <label className={styles.field}>STEP 문구 편집<textarea rows={14} value={text} onChange={(event) => setText(event.target.value)} /></label>
      <p className={styles.helperText}>‘##’ 제목은 유지하고 문구를 복사·붙여넣어 수정하세요. 작업 문장은 줄마다 하나씩 쓰며, 원문·시간·근거는 보존됩니다. 프롬프트는 원문과 대조해 최종 검사합니다.</p>
      <div className={styles.actionRow}><button className={styles.primaryButton} onClick={() => {
        if (editingVersion !== JSON.stringify(step)) { setMessage("다른 수정이 반영됐습니다. 편집란을 닫고 다시 열어 주세요."); return; }
        if (apply(() => applyStepText(draft, partId, step.step_id, text), "문구를 적용했습니다. 카드 미리보기에서 확인해 주세요.")) setText(null);
      }}>문구 적용</button><button className={styles.secondaryButton} onClick={() => setText(null)}>편집 취소</button></div>
    </div>}
    {message && <p role="status">{message}</p>}
    {undo && <button className={styles.secondaryButton} disabled={undo.after !== JSON.stringify(draft)} onClick={() => { replace(undo.before); setUndo(null); setMessage("마지막 카드 구성을 되돌렸습니다."); }}>마지막 카드 구성 되돌리기</button>}
    {presentation && <details className={styles.details}><summary>사용자 카드 크기로 미리보기</summary><p className={styles.helperText}>기존 사용자 카드 컴포넌트입니다. 긴 프롬프트는 박스 안에서 스크롤하고 전체를 복사합니다.</p><div className={styles.learningCardPreview}><LearningCard step={presentation} onOpenInfo={() => setMessage("더 알아보기 내용은 아래 보충 설명에서 편집합니다.")} onPlaySegment={() => setMessage("이 미리보기는 카드 구성을 확인하는 용도입니다.")} playing={false} onSeeScript={() => setMessage("오른쪽 원본 근거에서 연결된 발화를 확인할 수 있습니다.")} /></div></details>}
  </section>;
}
