import {
  adminAccessSetupRequired,
  adminSessionCookie,
  consumeLoginAttempt,
  createAdminSessionToken,
  isAdminRequestAuthorized,
  isSameOriginMutation,
  verifyAdminAccessCode,
} from "@/lib/admin-content-review/server-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function noStore(payload: unknown, init?: ResponseInit) {
  const response = Response.json(payload, init);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}

export async function GET(request: Request) {
  return noStore({
    authenticated: isAdminRequestAuthorized(request),
    setup_required: adminAccessSetupRequired(),
  });
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return noStore({ error: "허용되지 않은 요청입니다." }, { status: 403 });
  if (adminAccessSetupRequired()) {
    return noStore({ error: "관리자 접근 암호 설정이 필요합니다.", setup_required: true }, { status: 503 });
  }
  const attempt = consumeLoginAttempt(request);
  if (!attempt.allowed) {
    return noStore(
      { error: `로그인 시도가 너무 많아요. ${attempt.retryAfterSeconds}초 뒤 다시 시도해 주세요.` },
      { status: 429, headers: { "Retry-After": String(attempt.retryAfterSeconds) } },
    );
  }
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > 2048) return noStore({ error: "요청이 너무 큽니다." }, { status: 413 });
  const body = (await request.json().catch(() => null)) as { access_code?: unknown } | null;
  const accessCode = typeof body?.access_code === "string" ? body.access_code : "";
  if (!verifyAdminAccessCode(accessCode)) {
    return noStore({ error: "접근 암호가 올바르지 않습니다." }, { status: 401 });
  }
  const response = noStore({ authenticated: true });
  response.headers.append("Set-Cookie", adminSessionCookie(request, createAdminSessionToken()));
  return response;
}

export async function DELETE(request: Request) {
  if (!isSameOriginMutation(request)) return noStore({ error: "허용되지 않은 요청입니다." }, { status: 403 });
  const response = noStore({ authenticated: false });
  response.headers.append("Set-Cookie", adminSessionCookie(request, "", 0));
  return response;
}
