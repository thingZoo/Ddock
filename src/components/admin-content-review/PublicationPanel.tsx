"use client";
import { useEffect, useState } from "react";
import type { ReviewDraft } from "@/lib/admin-content-review/types";
import styles from "./AdminContentReview.module.css";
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
}: {
  draft: ReviewDraft;
  preprocessed: unknown;
  preprocessedText?: string | null;
  runId?: string;
}) {
  const [status, setStatus] = useState<Status | null>(null),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const [reviewer, setReviewer] = useState(""),
    [approvedFor, setApprovedFor] = useState("");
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
    const r = await fetch("/api/admin/publication", {
      method,
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error ?? "발행 요청에 실패했습니다.");
    return data;
  }
  async function refresh() {
    const r = await fetch(
      `/api/admin/publication?video_id=${encodeURIComponent(draft.source.video_id)}`,
      { cache: "no-store" },
    );
    const data = await r.json();
    if (!r.ok)
      throw new Error(data.error ?? "게시 상태를 조회하지 못했습니다.");
    setStatus(data);
  }
  useEffect(() => {
    let active = true;
    fetch(
      `/api/admin/publication?video_id=${encodeURIComponent(draft.source.video_id)}`,
      { cache: "no-store" },
    )
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error);
        if (active) setStatus(d);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [draft.source.video_id]);
  async function act(work: () => Promise<unknown>, success: string) {
    setBusy(true);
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
    } finally {
      setBusy(false);
    }
  }
  async function publish() {
    if (!status || !approved) return;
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
          AI 생성과 별도로 검수 승인 후 서비스에 게시합니다. 수정하면 승인이
          해제됩니다.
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
          disabled={busy || !status || !approved}
          onClick={() =>
            void act(
              publish,
              "저장과 검증을 마친 콘텐츠를 서비스에 발행했습니다.",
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
                    )
                  }
                >
                  저장된 요청 재시도
                </button>
              </p>
            ))}
        </details>
      )}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
