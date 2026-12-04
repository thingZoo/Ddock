"use client";
import { workspaceBody, workspaceJson } from "@/lib/admin-workspace/transport";
import { useEffect, useState } from "react";
import type { ReviewDraft, ValidationIssue } from "@/lib/admin-content-review/types";
import styles from "./AdminContentReview.module.css";
import type { PublicationProgress } from "@/lib/publication/local-progress";
import { VALIDATOR_SHA256 } from "@/lib/publication/validator-version";
type Status = {
  video_id: string;
  state: string;
  active_revision: string | null;
  revisions: { id: string; state: string; created_at: string }[];
  pending: { request_id: string; created_at: string }[];
};
export function PublicationPanel({
  draft,
  preprocessed,
  preprocessedText,
  runId,
  onIssue,
  endpoint = "/api/admin/publication",
  saveReady = true,
}: {
  draft: ReviewDraft;
  preprocessed: unknown;
  preprocessedText?: string | null;
  runId?: string;
  onIssue: (issue: ValidationIssue) => void;
  endpoint?: string;
  saveReady?: boolean;
}) {
  const [status, setStatus] = useState<Status | null>(null),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [progress, setProgress] = useState<PublicationProgress | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [reviewer, setReviewer] = useState(""),
    [approvedFor, setApprovedFor] = useState("");
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [issuesFor, setIssuesFor] = useState("");
  const staleIssues = issues.length > 0 && issuesFor !== JSON.stringify(draft);
  const fingerprint = JSON.stringify({
    draft,
    reviewer,
    runId,
    preprocessed,
    preprocessedText,
    validatorVersion: VALIDATOR_SHA256,
  });
  const approved = approvedFor === fingerprint;
  async function request(method: string, body?: unknown) {
    const r = await fetch(endpoint, {
      method,
      cache: "no-store",
      ...(body ? endpoint.startsWith("/api/admin/web/") ? await workspaceBody(body) : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    const data = await workspaceJson(r);
    if (!r.ok) {
      setIssues(Array.isArray(data.issues) ? data.issues : []);
      setIssuesFor(JSON.stringify(draft));
      throw new Error(data.error ?? "발행 요청에 실패했습니다.");
    }
    return data;
  }
  async function refresh() {
    const r = await fetch(
      `${endpoint}?video_id=${encodeURIComponent(draft.source.video_id)}`,
      { cache: "no-store" },
    );
    const data = await workspaceJson(r);
    if (!r.ok)
      throw new Error(data.error ?? "게시 상태를 조회하지 못했습니다.");
    setStatus(data);
  }
  useEffect(() => {
    let active = true;
    fetch(
      `${endpoint}?video_id=${encodeURIComponent(draft.source.video_id)}`,
      { cache: "no-store" },
    )
      .then(async (r) => {
        const d = await workspaceJson(r);
        if (!r.ok) throw new Error(d.error);
        if (active) setStatus(d);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [draft.source.video_id, endpoint]);
  useEffect(() => {
    if (!tracking) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const started = Date.now();
    async function poll() {
      try {
        const response = await fetch(`${endpoint}?video_id=${encodeURIComponent(draft.source.video_id)}&progress_only=1`, {
          cache: "no-store", signal: AbortSignal.timeout(10_000),
        });
        if (response.ok) {
          const data = await workspaceJson(response);
          if (active) setProgress(data.progress ?? null);
        }
      } catch { /* Progress polling must not interrupt publication. */ }
      if (active) {
        setElapsed(Math.floor((Date.now() - started) / 1000));
        timer = setTimeout(poll, 1500);
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [tracking, draft.source.video_id, endpoint]);
  async function act(work: () => Promise<unknown>, success: string, followProgress = false) {
    setBusy(true);
    setTracking(followProgress);
    setProgress(null);
    setElapsed(0);
    setError("");
    setMessage("");
    try {
      const result = (await work()) as
        | {
            already_committed?: boolean;
            state?: string;
            active_revision?: string;
            revision_id?: string;
          }
        | undefined;
      setMessage(
        result?.already_committed &&
          (result.state !== "published" ||
            result.active_revision !== result.revision_id)
          ? "이미 처리된 요청입니다. 현재 게시 상태를 유지했습니다."
          : success,
      );
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "요청에 실패했습니다.");
      // A disconnected response can arrive after the server has committed.
      await refresh().catch(() => undefined);
    } finally {
      setBusy(false);
      setTracking(false);
    }
  }
  async function publish() {
    if (!status || !approved) return;
    setIssues([]);
    const hash = Array.from(
      new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(fingerprint),
        ),
      ),
    )
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const key = `ddock:publication-request:${draft.source.video_id}`;
    let saved: { hash: string; expected: string | null; id: string } | null =
      null;
    try {
      saved = JSON.parse(localStorage.getItem(key) ?? "null");
    } catch {}
    const id =
      saved?.hash === hash && saved.expected === status.active_revision
        ? saved.id
        : crypto.randomUUID();
    localStorage.setItem(
      key,
      JSON.stringify({ hash, expected: status.active_revision, id }),
    );
    await request("POST", {
      draft,
      preprocessed,
      run_id: preprocessedText ? undefined : runId,
      preprocessed_text: preprocessedText,
      reviewer,
      approved,
      request_id: id,
      expected_revision: status.active_revision,
    });
  }
  return (
    <section className={styles.publicationPanel} aria-label="서비스 게시">
      <div className={styles.validationSummary}>
        <strong>
          서비스 게시:{" "}
          {status
            ? status.state === "published"
              ? "게시됨"
              : "미게시"
            : "상태 확인 필요"}
        </strong>
        <small>
          내용 검토는 아래 항목별 메모 없이 최종 검수 승인 한 번으로 확인합니다. 구조·근거 검사는 별도로 통과해야 합니다.
        </small>
        {status?.active_revision && (
          <small>공개 버전 {status.active_revision}</small>
        )}
      </div>
      <label>
        검수자{" "}
        <input
          aria-label="검수자"
          value={reviewer}
          onChange={(e) => setReviewer(e.target.value)}
          maxLength={100}
          disabled={busy}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={approved}
          disabled={busy || !reviewer.trim()}
          onChange={(e) => setApprovedFor(e.target.checked ? fingerprint : "")}
        />{" "}
        원본·공식명·숫자·캐치업·스크립트·대표 이미지를 검수했습니다.
      </label>
      <div className={styles.headerActions}>
        <button
          className={styles.headerButton}
          disabled={busy}
          onClick={() => void act(refresh, "게시 상태를 확인했습니다.")}
        >
          상태 새로고침
        </button>
        <button
          className={styles.publishButton}
          disabled={busy || !status || !approved || !saveReady}
          onClick={() =>
            void act(
              publish,
              "저장과 검증을 마친 콘텐츠를 서비스에 발행했습니다.",
              true,
            )
          }
        >
          {busy
            ? "처리 중…"
            : status?.state === "published"
              ? "수정 발행"
              : "서비스에 발행"}
        </button>
        {status?.state === "published" && (
          <button
            className={styles.headerButton}
            disabled={busy}
            onClick={() =>
              void act(
                () =>
                  request("PATCH", {
                    video_id: draft.source.video_id,
                    expected_revision: status.active_revision,
                    target_revision: null,
                  }),
                "게시를 취소했습니다. 저장된 버전은 보존됩니다.",
              )
            }
          >
            게시 취소
          </button>
        )}
      </div>
      {status && (
        <details>
          <summary>이전 버전·저장된 요청</summary>
          {status.revisions
            .filter(
              (r) =>
                r.state === "ready" &&
                (r.id !== status.active_revision ||
                  status.state !== "published"),
            )
            .map((r) => (
              <p key={r.id}>
                {r.created_at}{" "}
                <button
                  disabled={busy}
                  onClick={() =>
                    void act(
                      () =>
                        request("PATCH", {
                          video_id: draft.source.video_id,
                          expected_revision: status.active_revision,
                          target_revision: r.id,
                        }),
                      "선택한 버전을 복구했습니다.",
                    )
                  }
                >
                  이 버전 복구
                </button>
              </p>
            ))}
          {status.pending
            .filter(
              (p) =>
                !status.revisions.some(
                  (r) => r.id === p.request_id && r.state === "ready",
                ),
            )
            .map((p) => (
              <p key={p.request_id}>
                {p.created_at}{" "}
                <button
                  disabled={busy}
                  onClick={() =>
                    void act(
                      () =>
                        request("POST", {
                          resume_request_id: p.request_id,
                          video_id: draft.source.video_id,
                        }),
                      "저장된 요청의 발행을 완료했습니다.",
                      true,
                    )
                  }
                >
                  저장된 요청 재시도
                </button>
              </p>
            ))}
        </details>
      )}
      {tracking && <p role="status" aria-live="polite">
        {!progress || progress.phase === "preparing" ? "발행 파일과 최종 검증을 준비하고 있어요."
          : progress.phase === "uploading" ? `이미지·보관 자료 전송 ${progress.completed} / ${progress.total}개`
          : progress.phase === "verifying" ? "파일 저장을 마쳤어요. 서버에서 확인한 뒤 공개하고 있어요."
          : progress.phase === "completed" ? "게시 완료를 확인하고 있어요."
          : "전송이 중단됐어요. 저장된 요청으로 재시도할 수 있어요."}
        {` · ${Math.floor(elapsed / 60)}분 ${elapsed % 60}초`}
      </p>}
      {error && !staleIssues && <p role="alert">{error}</p>}
      {staleIssues && <p role="status">내용을 수정했습니다. 상단 ‘발행 전 검사’를 눌러 현재 남은 항목을 확인해 주세요.</p>}
      {issues.length > 0 && !staleIssues && <div className={styles.publicationIssues}>{issues.map((issue) => <button key={issue.id} onClick={() => onIssue(issue)}><strong>{issue.message}</strong><span>{issue.toolIndex !== undefined ? "도구 근거 연결하기" : issue.lineIndex !== undefined ? "이 문장의 근거 확인하기" : "해당 내용 수정하기"}</span></button>)}</div>}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
