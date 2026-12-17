import { randomUUID } from "node:crypto";
import { isAdminRequestAuthorized, isSameOriginMutation } from "@/lib/admin-content-review/server-auth";
import { prepareSnapshot } from "@/lib/publication/local-publisher";
import { errorResponse, limitedBody, PublicationError } from "@/lib/publication/protocol";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    if (!isAdminRequestAuthorized(request)) throw new PublicationError("관리자 로그인이 필요합니다.", 401);
    if (process.env.VERCEL || !isSameOriginMutation(request)) throw new PublicationError("로컬 관리자에서 검사해 주세요.", 403);
    const input = JSON.parse((await limitedBody(request, 15 * 1024 * 1024)).toString("utf8"));
    // Dry run only: no snapshot writes, uploads, public pointer changes or approval.
    const report = await prepareSnapshot({ ...input, approved: true, reviewer: "발행 전 검사 · 승인 아님", request_id: randomUUID(), expected_revision: null }, true);
    return Response.json(report, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
