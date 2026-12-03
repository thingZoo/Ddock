import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

export const ADMIN_SESSION_COOKIE = "ddock_admin_session";

const SESSION_VERSION = "v1";
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const MIN_ACCESS_CODE_LENGTH = 12;

function configuredAccessCode() {
  const value = process.env.DDOCK_ADMIN_ACCESS_CODE?.trim() ?? "";
  return value.length >= MIN_ACCESS_CODE_LENGTH ? value : null;
}

function safeEqual(left: string, right: string) {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function signature(payload: string, accessCode: string) {
  return createHmac("sha256", accessCode).update(payload).digest("base64url");
}

export function adminAccessSetupRequired() {
  return configuredAccessCode() === null;
}

export function verifyAdminAccessCode(candidate: string) {
  const accessCode = configuredAccessCode();
  return accessCode !== null && safeEqual(candidate, accessCode);
}

export function createAdminSessionToken(now = Date.now()) {
  const accessCode = configuredAccessCode();
  if (!accessCode) throw new Error("DDOCK_ADMIN_ACCESS_CODE 설정이 필요합니다.");
  const expiresAt = Math.floor(now / 1000) + SESSION_TTL_SECONDS;
  const payload = `${SESSION_VERSION}.${expiresAt.toString(36)}`;
  return `${payload}.${signature(payload, accessCode)}`;
}

export function verifyAdminSessionToken(token: string | undefined, now = Date.now()) {
  const accessCode = configuredAccessCode();
  if (!accessCode || !token) return false;
  const [version, encodedExpiry, suppliedSignature, ...rest] = token.split(".");
  if (rest.length || version !== SESSION_VERSION || !encodedExpiry || !suppliedSignature) {
    return false;
  }
  const expiresAt = Number.parseInt(encodedExpiry, 36);
  if (!Number.isFinite(expiresAt) || expiresAt <= Math.floor(now / 1000)) return false;
  const payload = `${version}.${encodedExpiry}`;
  return safeEqual(suppliedSignature, signature(payload, accessCode));
}

export function cookieValue(request: Request, name: string) {
  const cookieHeader = request.headers.get("cookie") ?? "";
  for (const item of cookieHeader.split(";")) {
    const [rawName, ...rawValue] = item.trim().split("=");
    if (rawName === name) {
      try {
        return decodeURIComponent(rawValue.join("="));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export function isAdminRequestAuthorized(request: Request) {
  return verifyAdminSessionToken(cookieValue(request, ADMIN_SESSION_COOKIE));
}

function forwardedValue(request: Request, name: string) {
  return request.headers.get(name)?.split(",")[0]?.trim() ?? "";
}

export function requestOrigin(request: Request) {
  const url = new URL(request.url);
  const protocol = forwardedValue(request, "x-forwarded-proto") || url.protocol.slice(0, -1);
  const host = forwardedValue(request, "x-forwarded-host") || request.headers.get("host") || url.host;
  return `${protocol}://${host}`;
}

export function isSameOriginMutation(request: Request) {
  const origin = request.headers.get("origin");
  if (origin !== null) return origin === requestOrigin(request);
  return request.headers.get("sec-fetch-site") !== "cross-site";
}

export function adminSessionCookie(request: Request, token: string, maxAge = SESSION_TTL_SECONDS) {
  const secure = requestOrigin(request).startsWith("https://");
  return [
    `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    `Max-Age=${maxAge}`,
    "HttpOnly",
    "SameSite=Strict",
    secure ? "Secure" : "",
    "Priority=High",
  ].filter(Boolean).join("; ");
}

export function clientIdentifier(request: Request) {
  return (forwardedValue(request, "x-forwarded-for") || "local").slice(0, 128);
}

type AttemptState = { count: number; resetAt: number };

const globalAttempts = globalThis as typeof globalThis & {
  __ddockAdminLoginAttempts?: Map<string, AttemptState>;
  __ddockAdminRunAttempts?: Map<string, AttemptState>;
};

function consumeAttempt(
  store: Map<string, AttemptState>,
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
) {
  if (store.size > 5_000) {
    for (const [storedKey, state] of store) {
      if (state.resetAt <= now) store.delete(storedKey);
    }
    if (store.size > 5_000) store.delete(store.keys().next().value as string);
  }
  const current = store.get(key);
  if (!current || current.resetAt <= now) {
    store.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (current.count >= limit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
    };
  }
  current.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

export function consumeLoginAttempt(request: Request) {
  const store = globalAttempts.__ddockAdminLoginAttempts ??= new Map();
  return consumeAttempt(store, clientIdentifier(request), 5, 15 * 60 * 1000);
}

export function consumeRunAttempt(request: Request) {
  const store = globalAttempts.__ddockAdminRunAttempts ??= new Map();
  return consumeAttempt(store, clientIdentifier(request), 4, 60 * 60 * 1000);
}
