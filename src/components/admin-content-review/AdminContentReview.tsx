"use client";
import { workspaceBody, workspaceJson } from "@/lib/admin-workspace/transport";
import { validateReviewDraft } from "@/lib/admin-content-review/validation";
import { withFinalReviewApproval } from "@/lib/admin-content-review/review-resolution";

import { useEffect, useRef, useState } from "react";
import { addPart, addStep, cloneDraft, syncDerivedFields, toggleEvidence } from "@/lib/admin-content-review/operations";
import { downloadJson } from "@/lib/admin-content-review/download";
import { YoutubeRunProgress } from "./YoutubeRunProgress";
import { parseReviewDraftText, ReviewImportError } from "@/lib/admin-content-review/guards";
import {
  injectGeneratedDraft,
  generatedDraftSummary,
  parsePreprocessedInputText,
  requestLocalDraft,
  type LocalGenerationStage,
  type PreprocessedInput,
} from "@/lib/admin-content-review/local-ai";
import { draftFilename, publishedFilename, toPublishedCandidate } from "@/lib/admin-content-review/publish";
import { sourceDisplayTitle } from "@/lib/admin-content-review/source-metadata";
import { loadLastReviewDraft, savePublishedPreview, saveReviewDraft } from "@/lib/admin-content-review/storage";
import type { EditorSelection, EvidenceMode, ReviewDraft, ValidationIssue, ValidationReport } from "@/lib/admin-content-review/types";
import {
  isPlausibleYoutubeApiKey,
  parseYoutubeVideoId,
  requestYoutubeDraft,
  youtubeDraftStageLabels,
  type YoutubeDraftStage,
} from "@/lib/admin-content-review/youtube-draft";
import {
  loadScreenshotCandidates,
  selectScreenshotCandidate,
  type ScreenshotCandidate,
  type ScreenshotCandidateSet,
} from "@/lib/admin-content-review/youtube-images";
import { EditorPanel, type DraftMutator } from "./EditorPanel";
import { NavigationPanel } from "./NavigationPanel";
import { PreviewDialog } from "./PreviewDialog";
import { SourceReviewPanel, type QueueFilter, type RightPanelTab } from "./SourceReviewPanel";
import styles from "./AdminContentReview.module.css";
import type { WorkspaceMode } from "@/lib/admin-workspace/types";
import { DemoPublicationPanel } from "./DemoPublicationPanel";
import { PublicationPanel } from "./PublicationPanel";

type SaveState = "saved" | "saving" | "dirty" | "error";

function issueSelection(issue: ValidationIssue): EditorSelection {
  if (issue.toolIndex !== undefined) return { kind: "video" };
  if (issue.stepId && issue.partId) return { kind: "step", partId: issue.partId, stepId: issue.stepId };
  if (issue.partId) return { kind: "part", partId: issue.partId };
  if (issue.phaseId) return { kind: "unassigned", phaseId: issue.phaseId };
  return { kind: "video" };
}

const generationLabels: Record<LocalGenerationStage, string> = {
  idle: "로컬 AI 초안 생성",
  preparing: "초안 준비 중",
  classifying: "작업 기준점 찾는 중",
  composing: "PART 구성 중",
  repairing_composition: "PART 경계 보정 중",
  writing_steps: "STEP 작성 중",
  repairing_steps: "누락된 STEP 보정 중",
  writing_video_detail: "영상 정보 작성 중",
  finalizing: "초안 정리 중",
  complete: "생성 완료",
};

function formatElapsed(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

function YoutubeDraftLauncher({
  value,
  apiKey,
  stage,
  elapsedSeconds,
  running,
  compact = false,
  onChange,
  onApiKeyChange,
  onGenerate,
  onResume,
}: {
  value: string;
  apiKey: string;
  stage: YoutubeDraftStage | null;
  elapsedSeconds: number;
  running: boolean;
  compact?: boolean;
  onChange: (value: string) => void;
  onApiKeyChange: (value: string) => void;
  onGenerate: () => void;
  onResume: () => void;
}) {
  return (
    <section className={compact ? styles.youtubeLauncherCompact : styles.youtubeLauncher} aria-label="YouTube AI 초안">
      {!compact && (
        <div>
          <span className={styles.eyebrow}>YouTube에서 바로 시작</span>
          <strong>링크 하나로 AI 초안을 만들어요.</strong>
          <small>수집부터 Review Draft까지 자동으로 진행하고 중간 결과는 로컬 run 폴더에 남겨요.</small>
        </div>
      )}
      <form onSubmit={(event) => { event.preventDefault(); onGenerate(); }}>
        <label className={styles.youtubeField} htmlFor={compact ? "youtube-url-compact" : "youtube-url-empty"}>
          <span>YouTube 링크</span>
          <input
            id={compact ? "youtube-url-compact" : "youtube-url-empty"}
            type="url"
            inputMode="url"
            autoComplete="url"
            placeholder="https://www.youtube.com/watch?v=..."
            value={value}
            disabled={running}
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
        <label className={styles.youtubeField} htmlFor={compact ? "youtube-api-key-compact" : "youtube-api-key-empty"}>
          <span>YouTube API 키</span>
          <input
            id={compact ? "youtube-api-key-compact" : "youtube-api-key-empty"}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="AIza…"
            value={apiKey}
            disabled={running}
            onChange={(event) => onApiKeyChange(event.target.value)}
          />
          {!compact && <small>이번 작업에만 사용하고 저장하지 않아요.</small>}
        </label>
        <button className={styles.localAiButton} type="submit" disabled={running || !value.trim() || !apiKey.trim()}>
          {running ? "초안 준비 중" : "AI 초안 만들기"}
        </button>
        <button className={styles.secondaryButton} type="button" disabled={running || !parseYoutubeVideoId(value)} onClick={onResume}>저장된 작업 이어서 생성</button>
      </form>
      {stage && (
        <div className={styles.youtubeProgress} aria-live="polite">
          <span>{youtubeDraftStageLabels[stage]}</span>
          {running && <YoutubeRunProgress sourceUrl={value} />}
          <small>{running ? `초안 준비 중 · ${formatElapsed(elapsedSeconds)}` : `${stage === "FAILED" ? "중단" : "완료"} · ${formatElapsed(elapsedSeconds)}`}</small>
        </div>
      )}
    </section>
  );
}

function EmptyImport({
  restored,
  preprocessed,
  generationStage,
  elapsedSeconds,
  youtubeUrl,
  youtubeApiKey,
  youtubeStage,
  youtubeElapsedSeconds,
  youtubeRunning,
  onRestore,
  onReviewImport,
  onPreprocessedImport,
  onGenerate,
  onYoutubeUrlChange,
  onYoutubeApiKeyChange,
  onYoutubeGenerate,
  onYoutubeResume,
}: {
  restored: ReviewDraft | null;
  preprocessed: PreprocessedInput | null;
  generationStage: LocalGenerationStage;
  elapsedSeconds: number;
  youtubeUrl: string;
  youtubeApiKey: string;
  youtubeStage: YoutubeDraftStage | null;
  youtubeElapsedSeconds: number;
  youtubeRunning: boolean;
  onRestore: () => void;
  onReviewImport: () => void;
  onPreprocessedImport: () => void;
  onGenerate: () => void;
  onYoutubeUrlChange: (value: string) => void;
  onYoutubeApiKeyChange: (value: string) => void;
  onYoutubeGenerate: () => void;
  onYoutubeResume: () => void;
}) {
  const generating = !["idle", "complete"].includes(generationStage);
  return (
    <main className={styles.emptyRoot}>
      <section className={styles.emptyImport}>
        <span className={styles.brandMark}>D:ock 관리자</span>
        <p className={styles.eyebrow}>콘텐츠 검수</p>
        <h1>AI 초안을 검수하고<br />발행 파일을 만드세요.</h1>
        <p>YouTube 링크를 넣으면 수집부터 로컬 AI 초안 생성까지 한 번에 진행해요.</p>
        <YoutubeDraftLauncher
          value={youtubeUrl}
          apiKey={youtubeApiKey}
          stage={youtubeStage}
          elapsedSeconds={youtubeElapsedSeconds}
          running={youtubeRunning}
          onChange={onYoutubeUrlChange}
          onApiKeyChange={onYoutubeApiKeyChange}
          onGenerate={onYoutubeGenerate}
          onResume={onYoutubeResume}
        />
        {preprocessed && (
          <div className={styles.localAiReady}>
            <span>전처리 JSON 준비됨</span>
            <strong>{preprocessed.video_id}</strong>
            <small>{preprocessed.normalized_utterances.length}개 발화 · API 비용 없음</small>
          </div>
        )}
        <div className={styles.debugFallback}>
          <span>고급/디버그 불러오기</span>
          <small>기존 JSON 경로도 그대로 사용할 수 있어요.</small>
        </div>
        <div className={styles.emptyActions}>
          <button className={styles.primaryButton} onClick={onPreprocessedImport}>전처리 JSON 불러오기</button>
          {preprocessed && (
            <button className={styles.localAiButton} disabled={generating} onClick={onGenerate}>
              {generating ? `${generationLabels[generationStage]} · ${formatElapsed(elapsedSeconds)}` : "로컬 AI 초안 생성"}
            </button>
          )}
          <button className={styles.secondaryButton} onClick={onReviewImport}>Review JSON 불러오기</button>
          {restored && <button className={styles.secondaryButton} onClick={onRestore}>마지막 자동 저장 복원 · {restored.source.video_id}</button>}
        </div>
      </section>
    </main>
  );
}

export function AdminContentReview({ initialDraft = null, mode = "local", onSave, onUnsavedChange }: {
  initialDraft?: ReviewDraft | null;
  mode?: WorkspaceMode;
  onSave?: (draft: ReviewDraft) => Promise<void>;
  onUnsavedChange?: (unsaved: boolean) => void;
}) {
  const imageEndpoint = mode === "cloud" ? "/api/admin/web/images" : "/api/admin/youtube-draft/images";
  const checkEndpoint = mode === "cloud" ? "/api/admin/web/publication/check" : mode === "demo" ? "" : "/api/admin/publication/check";
  const lastSaved = useRef(initialDraft ? JSON.stringify(initialDraft) : "");
  const saveSequence = useRef(0);
  const [savedSnapshot, setSavedSnapshot] = useState(initialDraft ? JSON.stringify(initialDraft) : "");
  const reviewInputRef = useRef<HTMLInputElement>(null);
  const preprocessingInputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<ReviewDraft | null>(initialDraft);
  const [preprocessed, setPreprocessed] = useState<PreprocessedInput | null>(null);
  const [preprocessedText,setPreprocessedText]=useState<string|null>(null);
  const [restored, setRestored] = useState<ReviewDraft | null>(null);
  const [selection, setSelection] = useState<EditorSelection>({ kind: "video" });
  const [rightTab, setRightTab] = useState<RightPanelTab>("source");
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [evidenceMode, setEvidenceMode] = useState<EvidenceMode>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [importError, setImportError] = useState<string | null>(null);
  const [report, setReport] = useState<ValidationReport | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [checking, setChecking] = useState(false);
  const validationSequence = useRef(0);
  const [generationStage, setGenerationStage] = useState<LocalGenerationStage>("idle");
  const [generationStartedAt, setGenerationStartedAt] = useState<number | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [generationError, setGenerationError] = useState<string | null>(null);
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [youtubeApiKey, setYoutubeApiKey] = useState("");
  const [youtubeStage, setYoutubeStage] = useState<YoutubeDraftStage | null>(null);
  const [youtubeStartedAt, setYoutubeStartedAt] = useState<number | null>(null);
  const [youtubeElapsedSeconds, setYoutubeElapsedSeconds] = useState(0);
  const [youtubeError, setYoutubeError] = useState<string | null>(null);
  const [screenshotCandidates, setScreenshotCandidates] = useState<ScreenshotCandidateSet | null>(null);
  const [screenshotLoading, setScreenshotLoading] = useState(false);
  const [screenshotError, setScreenshotError] = useState<string | null>(null);

  useEffect(() => { onUnsavedChange?.(Boolean(draft && JSON.stringify(draft) !== savedSnapshot)); }, [draft, savedSnapshot, onUnsavedChange]);

  useEffect(() => {
    if (mode !== "local") return;
    const timer = window.setTimeout(() => {
      try { setRestored(loadLastReviewDraft(window.localStorage)); } catch { setRestored(null); }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [mode]);

  useEffect(() => {
    if (!draft || lastSaved.current === JSON.stringify(draft)) return;
    const sequence = ++saveSequence.current;
    let saveFrame = 0;
    const timer = window.setTimeout(() => {
      setSaveState("saving");
      saveFrame = window.requestAnimationFrame(() => {
        const snapshot = JSON.stringify(draft);
        const save = onSave ? onSave(draft) : Promise.resolve().then(() => saveReviewDraft(window.localStorage, draft));
        void save.then(() => { lastSaved.current = snapshot; setSavedSnapshot(snapshot); if (sequence === saveSequence.current) setSaveState("saved"); }).catch(error => {
          if (sequence !== saveSequence.current) return;
          setSaveState("error"); setImportError(error instanceof Error ? error.message : "초안을 저장하지 못했습니다. 내보내기로 보관해 주세요.");
        });
      });
    }, 500);
    return () => {
      window.clearTimeout(timer);
      window.cancelAnimationFrame(saveFrame);
    };
  }, [draft, onSave]);

  useEffect(() => {
    if (!draft || lastSaved.current === JSON.stringify(draft)) return;
    const preserve = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", preserve);
    return () => window.removeEventListener("beforeunload", preserve);
  }, [draft, saveState]);

  useEffect(() => {
    if (generationStartedAt === null) return;
    const update = () => setElapsedSeconds(Math.floor((Date.now() - generationStartedAt) / 1000));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [generationStartedAt]);

  useEffect(() => {
    if (youtubeStartedAt === null) return;
    const update = () => setYoutubeElapsedSeconds(Math.floor((Date.now() - youtubeStartedAt) / 1000));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [youtubeStartedAt]);

  useEffect(() => {
    const videoId = draft?.source.video_id;
    if (!videoId || mode === "demo") return;
    let cancelled = false;
    void Promise.resolve()
      .then(() => {
        if (!cancelled) {
          setScreenshotLoading(true);
          setScreenshotError(null);
        }
        return loadScreenshotCandidates(videoId, imageEndpoint);
      })
      .then((value) => {
        if (!cancelled) setScreenshotCandidates(value);
      })
      .catch((error) => {
        if (cancelled) return;
        setScreenshotCandidates(null);
        setScreenshotError(error instanceof Error ? error.message : "이미지 후보를 불러오지 못했습니다.");
      })
      .finally(() => {
        if (!cancelled) setScreenshotLoading(false);
      });
    return () => { cancelled = true; };
  }, [draft?.source.video_id, mode, imageEndpoint]);

  const replace = (next: ReviewDraft) => {
    validationSequence.current += 1;
    setChecking(false);
    setDraft(syncDerivedFields(next));
    setSaveState("dirty");
    setReport(null);
  };
  const inspectIssue = (issue: ValidationIssue) => {
    choose(issueSelection(issue));
    if (issue.toolIndex !== undefined) {
      setEvidenceMode({ kind: "tool", index: issue.toolIndex });
      setRightTab("source");
    } else if (issue.lineIndex !== undefined && issue.partId && issue.stepId) {
      setEvidenceMode({ kind: "action_line", partId: issue.partId, stepId: issue.stepId, index: issue.lineIndex });
      setRightTab("source");
    }
  };
  const mutate: DraftMutator = (mutator) => {
    if (!draft) return;
    const next = cloneDraft(draft);
    mutator(next);
    replace(next);
  };
  const importFile = async (file?: File) => {
    if (!file) return;
    try {
      const imported = parseReviewDraftText(await file.text());
      setDraft(syncDerivedFields(imported));
      setSelection({ kind: "video" });
      setImportError(null);
      setReport(null);
      setSaveState("dirty");
    } catch (error) {
      setImportError(error instanceof ReviewImportError ? error.message : "Review JSON을 읽을 수 없습니다.");
    } finally {
      if (reviewInputRef.current) reviewInputRef.current.value = "";
    }
  };
  const importPreprocessedFile = async (file?: File) => {
    if (!file) return;
    try {
      const sourceText=await file.text();
      setPreprocessed(parsePreprocessedInputText(sourceText));
      setPreprocessedText(sourceText);
      setImportError(null);
      setGenerationError(null);
      setGenerationStage("idle");
    } catch (error) {
      setImportError(error instanceof ReviewImportError ? error.message : "전처리 JSON을 읽을 수 없습니다.");
    } finally {
      if (preprocessingInputRef.current) preprocessingInputRef.current.value = "";
    }
  };
  const generateLocalDraft = async () => {
    if (!preprocessed || !["idle", "complete"].includes(generationStage)) return;
    setGenerationStage("preparing");
    setGenerationStartedAt(Date.now());
    setElapsedSeconds(0);
    setGenerationError(null);
    try {
      const generated = await requestLocalDraft(preprocessed, (progress) => {
        setGenerationStage(progress.stage);
      });
      setDraft(injectGeneratedDraft(generated));
      setSelection({ kind: "video" });
      setReport(null);
      setSaveState("dirty");
      setGenerationStage("complete");
    } catch (error) {
      setGenerationError(error instanceof Error ? error.message : "로컬 AI 생성에 실패했습니다.");
      setGenerationStage("idle");
    } finally {
      setGenerationStartedAt(null);
    }
  };
  const generateYoutubeDraft = async (reusePrevious = false) => {
    if (youtubeStartedAt !== null) return;
    if (!parseYoutubeVideoId(youtubeUrl)) {
      setYoutubeError("지원하는 YouTube 링크를 입력해 주세요.");
      setYoutubeStage("FAILED");
      return;
    }
    if (!reusePrevious && !isPlausibleYoutubeApiKey(youtubeApiKey)) {
      setYoutubeError("올바른 YouTube Data API 키를 입력해 주세요.");
      setYoutubeStage("FAILED");
      return;
    }
    if (draft && !window.confirm("현재 초안은 자동 저장되어 있어요. 새 YouTube 작업이 완료되면 화면을 새 초안으로 바꿀까요?")) return;
    setYoutubeStage("COLLECTING");
    setYoutubeStartedAt(Date.now());
    setYoutubeElapsedSeconds(0);
    setYoutubeError(null);
    try {
      const generated = await requestYoutubeDraft(
        youtubeUrl,
        youtubeApiKey,
        (manifest) => {
          setYoutubeStage(manifest.stage);
          setYoutubeElapsedSeconds(Math.floor(Number(manifest.elapsed_seconds) || 0));
        },
        () => setYoutubeApiKey(""),
        { reusePrevious },
      );
      setDraft(generated);
      setPreprocessed(null);
      setPreprocessedText(null);
      setSelection({ kind: "video" });
      setReport(null);
      setSaveState("dirty");
    } catch (error) {
      setYoutubeError(error instanceof Error ? error.message : "YouTube 초안 생성에 실패했어요.");
      setYoutubeStage("FAILED");
    } finally {
      setYoutubeApiKey("");
      setYoutubeStartedAt(null);
    }
  };
  const validate = async () => {
    if (!draft) return null;
    const checkId = ++validationSequence.current;
    setChecking(true);
    try {
      if (mode === "demo") { const result = validateReviewDraft(withFinalReviewApproval(draft)); setReport(result); return result; }
      const payload={ draft, preprocessed, preprocessed_text: preprocessedText, run_id: preprocessedText ? undefined : screenshotCandidates?.run_id };
      const response = await fetch(checkEndpoint, { method: "POST", ...(mode === "cloud" ? await workspaceBody(payload) : {headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)}) });
      const result = await workspaceJson(response);
      if (checkId !== validationSequence.current) return null;
      if (!response.ok) throw new Error(result.error ?? "발행 전 검사에 실패했습니다.");
      setReport(result);
      return result as ValidationReport;
    } catch (error) {
      if (checkId !== validationSequence.current) return null;
      const message = error instanceof Error ? error.message : "검사를 완료하지 못했습니다.";
      const failed: ValidationReport = { canPublish: false, blockingCount: 1, errorCount: 1, warningCount: 0, issues: [{ id: "CHECK-FAILED", severity: "blocking", code: "check_failed", message }] };
      setReport(failed);
      return failed;
    } finally { if (checkId === validationSequence.current) setChecking(false); }
  };
  const chooseScreenshot = async (partId: string, candidate: ScreenshotCandidate) => {
    if (!screenshotCandidates) return;
    setScreenshotError(null);
    try {
      const thumbnail = await selectScreenshotCandidate(screenshotCandidates, partId, candidate, imageEndpoint);
      mutate((next) => {
        const part = next.draft_parts.find((item) => item.part_id === partId);
        if (part) part.thumbnail = thumbnail;
      });
    } catch (error) {
      setScreenshotError(error instanceof Error ? error.message : "대표 이미지를 선택하지 못했습니다.");
    }
  };
  const publish = async () => {
    if (!draft) return;
    const nextReport = await validate();
    if (!nextReport?.canPublish) return;
    const candidate = toPublishedCandidate(draft);
    savePublishedPreview(window.localStorage, candidate);
    downloadJson(publishedFilename(draft.source.video_id), candidate);
  };
  const choose = (next: EditorSelection) => {
    setSelection(next);
    setEvidenceMode(null);
    if (next.kind === "review") setRightTab("queue");
    if (next.kind === "script") setRightTab("source");
    if (next.kind === "phase" || next.kind === "unassigned") setRightTab("phases");
  };

  if (!draft) {
    return (
      <>
        <input ref={reviewInputRef} hidden type="file" accept="application/json,.json" onChange={(event) => void importFile(event.target.files?.[0])} />
        <input ref={preprocessingInputRef} hidden type="file" accept="application/json,.json" onChange={(event) => void importPreprocessedFile(event.target.files?.[0])} />
        <EmptyImport
          restored={restored}
          preprocessed={preprocessed}
          generationStage={generationStage}
          elapsedSeconds={elapsedSeconds}
          youtubeUrl={youtubeUrl}
          youtubeApiKey={youtubeApiKey}
          youtubeStage={youtubeStage}
          youtubeElapsedSeconds={youtubeElapsedSeconds}
          youtubeRunning={youtubeStartedAt !== null}
          onRestore={() => { if (restored) { setDraft(restored); setSaveState("saved"); } }}
          onReviewImport={() => reviewInputRef.current?.click()}
          onPreprocessedImport={() => preprocessingInputRef.current?.click()}
          onGenerate={() => void generateLocalDraft()}
          onYoutubeUrlChange={setYoutubeUrl}
          onYoutubeApiKeyChange={setYoutubeApiKey}
          onYoutubeGenerate={() => void generateYoutubeDraft()}
          onYoutubeResume={() => void generateYoutubeDraft(true)}
        />
        {importError && <div className={styles.importToast} role="alert"><strong>불러오기 실패</strong><span>{importError}</span><button onClick={() => setImportError(null)}>닫기</button></div>}
        {generationError && <div className={styles.importToast} role="alert"><strong>생성 실패</strong><span>{generationError}</span><button onClick={() => setGenerationError(null)}>닫기</button></div>}
        {youtubeError && <div className={styles.importToast} role="alert"><strong>생성 실패</strong><span>{youtubeError}</span><button onClick={() => setYoutubeError(null)}>닫기</button></div>}
      </>
    );
  }

  const preview = toPublishedCandidate(draft);
  const generatedSummary = generatedDraftSummary(draft);
  return (
    <div className={styles.adminRoot}>
      <input ref={reviewInputRef} hidden type="file" accept="application/json,.json" onChange={(event) => void importFile(event.target.files?.[0])} />
      <input ref={preprocessingInputRef} hidden type="file" accept="application/json,.json" onChange={(event) => void importPreprocessedFile(event.target.files?.[0])} />
      <header className={styles.topBar}>
        <div className={styles.brandBlock}><strong>D:ock</strong><span>관리자 콘텐츠 검수</span></div>
        <div className={styles.documentIdentity}><b>{sourceDisplayTitle(draft.source)}</b><span>{draft.source.video_id} · <code>{draft.schema_version}</code></span></div>
        <div className={styles.headerActions}>
          <span className={styles.saveState} data-state={saveState}><i />{saveState === "saved" ? "저장됨" : saveState === "saving" ? "저장 중…" : saveState === "error" ? "저장 실패 · 내보내기로 보관" : "변경사항 있음"}</span>
          {mode === "local" && <button className={styles.headerButton} onClick={() => preprocessingInputRef.current?.click()}>전처리 JSON 불러오기</button>}
          <button className={styles.headerButton} onClick={() => reviewInputRef.current?.click()}>Review JSON 불러오기</button>
          {preprocessed && (
            <button className={styles.localAiHeaderButton} disabled={generationStartedAt !== null} onClick={() => void generateLocalDraft()}>
              {generationStartedAt !== null ? `${generationLabels[generationStage]} · ${formatElapsed(elapsedSeconds)}` : "로컬 AI 초안 생성"}
            </button>
          )}
          <button className={styles.headerButton} onClick={() => downloadJson(draftFilename(draft.source.video_id), draft)}>초안 내보내기</button>
          <button className={styles.headerButton} disabled={checking} onClick={validate}>{checking ? "검사 중…" : mode === "demo" ? "체험 구조 검사" : "발행 전 검사"}</button>
          <button className={styles.headerButton} onClick={() => setShowPreview(true)}>미리보기</button>
          <button className={styles.publishButton} disabled={checking} onClick={publish}>발행 파일 만들기</button>
        </div>
      </header>

      {mode === "local" && <YoutubeDraftLauncher
        compact
        value={youtubeUrl}
        apiKey={youtubeApiKey}
        stage={youtubeStage}
        elapsedSeconds={youtubeElapsedSeconds}
        running={youtubeStartedAt !== null}
        onChange={setYoutubeUrl}
        onApiKeyChange={setYoutubeApiKey}
        onGenerate={() => void generateYoutubeDraft()}
        onResume={() => void generateYoutubeDraft(true)}
      />}

      {(generationStartedAt !== null || generationStage === "complete") && (
        <section className={styles.localAiStatus} aria-live="polite">
          <span className={styles.eyebrow}>Local MLX Qwen · API 비용 없음</span>
          <strong>{generationStage === "complete" ? generatedSummary.label : generationLabels[generationStage]}</strong>
          <small>{generationStartedAt !== null ? `경과 시간 ${formatElapsed(elapsedSeconds)}` : `PART ${generatedSummary.partCount} · STEP ${generatedSummary.stepCount} · 필수 확인 ${generatedSummary.blockingCount}`}</small>
        </section>
      )}

      {report && (
        <section className={report.canPublish ? styles.validationSuccess : styles.validationPanel} aria-label="검사 결과">
          <div className={styles.validationSummary}>
            <span className={styles.eyebrow}>발행 전 검사</span>
            <strong>{report.canPublish ? "발행 준비 완료" : `${report.blockingCount}개 필수 확인 · ${report.warningCount}개 주의`}</strong>
            <small>최종 발행 검증 기준은 Python validator입니다.</small>
          </div>
          <div className={styles.validationIssues}>
            {report.issues.slice(0, 8).map((issue) => (
              <button key={issue.id} onClick={() => inspectIssue(issue)}>
                <span>{issue.severity === "blocking" ? "필수 확인" : "주의"}</span><b>검사 항목</b><small>{issue.message}</small>
              </button>
            ))}
          </div>
          <button className={styles.iconButton} onClick={() => setReport(null)} aria-label="검사 결과 닫기">×</button>
        </section>
      )}

      {mode === "demo" ? <DemoPublicationPanel draft={draft} onIssue={inspectIssue} /> : <PublicationPanel key={draft.source.video_id} draft={draft} preprocessed={preprocessed} preprocessedText={preprocessedText} runId={screenshotCandidates?.run_id} onIssue={inspectIssue} endpoint={mode === "cloud" ? "/api/admin/web/publication" : undefined} saveReady={saveState === "saved" && savedSnapshot === JSON.stringify(draft)} />}
      <div className={styles.workspace}>
        <NavigationPanel
          draft={draft}
          selection={selection}
          onSelect={choose}
          onAddPart={() => { const next = addPart(draft); replace(next); const part = next.draft_parts.at(-1); if (part) choose({ kind: "part", partId: part.part_id }); }}
          onAddStep={(partId) => { const next = addStep(draft, partId); replace(next); const step = next.draft_parts.find((part) => part.part_id === partId)?.steps.at(-1); if (step) choose({ kind: "step", partId, stepId: step.step_id }); }}
        />
        <EditorPanel key={JSON.stringify(selection)} draft={draft} selection={selection} mutate={mutate} replace={replace} onSelect={choose} onEvidenceMode={(mode) => { setEvidenceMode(mode); setRightTab("source"); }} screenshotCandidates={screenshotCandidates} screenshotLoading={screenshotLoading} screenshotError={screenshotError} onSelectScreenshot={chooseScreenshot} />
        <SourceReviewPanel
          key={JSON.stringify(evidenceMode)}
          draft={draft}
          selection={selection}
          tab={rightTab}
          queueFilter={queueFilter}
          evidenceMode={evidenceMode}
          onTabChange={setRightTab}
          onQueueFilterChange={setQueueFilter}
          onSelect={choose}
          onEvidenceToggle={(utteranceId) => { if (evidenceMode) replace(toggleEvidence(draft, evidenceMode, utteranceId)); }}
          onEvidenceModeClose={() => setEvidenceMode(null)}
        />
      </div>
      {importError && <div className={styles.importToast} role="alert"><strong>불러오기 실패</strong><span>{importError}</span><button onClick={() => setImportError(null)}>닫기</button></div>}
      {generationError && <div className={styles.importToast} role="alert"><strong>생성 실패</strong><span>{generationError}</span><button onClick={() => setGenerationError(null)}>닫기</button></div>}
      {youtubeError && <div className={styles.importToast} role="alert"><strong>생성 실패</strong><span>{youtubeError}</span><button onClick={() => setYoutubeError(null)}>닫기</button></div>}
      {showPreview && <PreviewDialog content={preview} onClose={() => setShowPreview(false)} />}
    </div>
  );
}
