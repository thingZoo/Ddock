"use client";

import { type FormEvent, type ReactNode, useState } from "react";

import styles from "./AdminAccessGate.module.css";

export function AdminAccessGate({
  children,
  initialAuthenticated,
  setupRequired,
}: {
  children: ReactNode;
  initialAuthenticated: boolean;
  setupRequired: boolean;
}) {
  const [authenticated, setAuthenticated] = useState(initialAuthenticated);
  const [accessCode, setAccessCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const login = async (event: FormEvent) => {
    event.preventDefault();
    if (!accessCode || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ access_code: accessCode }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) throw new Error(payload?.error || "로그인하지 못했어요.");
      setAccessCode("");
      setAuthenticated(true);
    } catch (loginError) {
      setAccessCode("");
      setError(loginError instanceof Error ? loginError.message : "로그인하지 못했어요.");
    } finally {
      setSubmitting(false);
    }
  };

  const logout = async () => {
    await fetch("/api/admin/session", { method: "DELETE" }).catch(() => undefined);
    setAuthenticated(false);
  };

  if (authenticated) {
    return (
      <div className={styles.authenticatedRoot}>
        {children}
        <button className={styles.logoutButton} type="button" onClick={() => void logout()}>
          로그아웃
        </button>
      </div>
    );
  }

  return (
    <main className={styles.loginRoot}>
      <section className={styles.loginCard}>
        <span>D:ock 관리자</span>
        <h1>안전하게 시작해요.</h1>
        {setupRequired ? (
          <div className={styles.setupNotice} role="alert">
            <strong>접근 암호 설정이 필요해요.</strong>
            <p>서버의 <code>DDOCK_ADMIN_ACCESS_CODE</code>를 12자 이상으로 설정한 뒤 다시 시작해 주세요.</p>
          </div>
        ) : (
          <form onSubmit={(event) => void login(event)}>
            <label htmlFor="admin-access-code">접근 암호</label>
            <input
              id="admin-access-code"
              type="password"
              autoComplete="current-password"
              value={accessCode}
              disabled={submitting}
              onChange={(event) => setAccessCode(event.target.value)}
            />
            <small>암호는 브라우저 저장소에 저장하지 않아요.</small>
            <button type="submit" disabled={submitting || !accessCode}>
              {submitting ? "확인 중…" : "관리자 열기"}
            </button>
          </form>
        )}
        {error && <p className={styles.errorText} role="alert">{error}</p>}
      </section>
    </main>
  );
}
