import { publicationProgress } from "@/lib/publication/local-progress";
import {
  isAdminRequestAuthorized,
  isSameOriginMutation,
} from "@/lib/admin-content-review/server-auth";
import {
  localPublicationStatus,
  publishSnapshot,
  remoteRequest,
  resumeSnapshot,
} from "@/lib/publication/local-publisher";
import {
  errorResponse,
  limitedBody,
  PublicationError,
  safeVideoId,
} from "@/lib/publication/protocol";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function authorize(request: Request) {
  if (!isAdminRequestAuthorized(request))
    throw new PublicationError("관리자 로그인이 필요합니다.", 401);
  if (process.env.VERCEL)
    throw new PublicationError("발행은 로컬 관리자에서 실행해 주세요.", 403);
  if (request.method !== "GET" && !isSameOriginMutation(request))
    throw new PublicationError("허용되지 않은 요청입니다.", 403);
}
export async function GET(request: Request) {
  try {
    authorize(request);
    const video = new URL(request.url).searchParams.get("video_id") ?? "";
    if (!safeVideoId(video))
      throw new PublicationError("영상 ID가 필요합니다.");
    return Response.json(new URL(request.url).searchParams.get("progress_only") === "1"
      ? { progress: publicationProgress(video) }
      : await localPublicationStatus(video), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
export async function POST(request: Request) {
  try {
    authorize(request);
    const input = JSON.parse(
      (await limitedBody(request, 15 * 1024 * 1024)).toString("utf8"),
    );
    return Response.json(
      input.resume_request_id
        ? await resumeSnapshot(input.resume_request_id, input.video_id)
        : await publishSnapshot(input),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
export async function PATCH(request: Request) {
  try {
    authorize(request);
    const input = JSON.parse(
      (await limitedBody(request, 8192)).toString("utf8"),
    );
    return Response.json(
      await remoteRequest(
        "/api/publications/change",
        "POST",
        JSON.stringify(input),
      ),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
