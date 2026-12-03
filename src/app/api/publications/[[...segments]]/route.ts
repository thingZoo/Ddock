import {
  beginPublication,
  uploadAsset,
  commitPublication,
  changePublication,
  publicationStatus,
} from "@/lib/publication/service";
import {
  errorResponse,
  limitedBody,
  PublicationError,
  safeRevision,
  safeVideoId,
  verifySignature,
} from "@/lib/publication/protocol";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handle(
  request: Request,
  { params }: { params: Promise<{ segments?: string[] }> },
) {
  try {
    const bytes = await limitedBody(request);
    verifySignature(request, bytes);
    const segments = (await params).segments ?? [];
    let result: unknown;
    if (request.method === "GET" && !segments.length) {
      const video = new URL(request.url).searchParams.get("video_id") ?? "";
      if (!safeVideoId(video))
        throw new PublicationError("영상 ID가 필요합니다.");
      result = await publicationStatus(video);
    } else if (request.method === "POST" && !segments.length)
      result = await beginPublication(JSON.parse(bytes.toString("utf8")));
    else if (
      request.method === "POST" &&
      safeRevision(segments[0] ?? "") &&
      segments.length === 3 &&
      segments[1] === "assets"
    )
      result = await uploadAsset(segments[0], segments[2], bytes);
    else if (
      request.method === "POST" &&
      safeRevision(segments[0] ?? "") &&
      segments.length === 2 &&
      segments[1] === "commit"
    )
      result = await commitPublication(segments[0]);
    else if (
      request.method === "POST" &&
      segments.length === 1 &&
      segments[0] === "change"
    ) {
      const b = JSON.parse(bytes.toString("utf8"));
      result = await changePublication(
        b.video_id,
        b.expected_revision,
        b.target_revision,
      );
    } else throw new PublicationError("발행 API를 찾지 못했습니다.", 404);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
export const GET = handle;
export const POST = handle;
