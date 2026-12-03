import { cloudRequest, readRevision } from "@/lib/publication/cloud";
import { IMAGE_BUCKET } from "@/lib/publication/cloud";
import { objectKey } from "@/lib/publication/service";
import {
  errorResponse,
  PublicationError,
  safeRevision,
  safeVideoId,
  sha256,
} from "@/lib/publication/protocol";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(
  _request: Request,
  {
    params,
  }: {
    params: Promise<{ videoId: string; revision: string; assetId: string }>;
  },
) {
  try {
    const { videoId, revision, assetId } = await params;
    if (!safeVideoId(videoId) || !safeRevision(revision))
      throw new PublicationError("이미지를 찾지 못했습니다.", 404);
    const videos = await (
      await cloudRequest(
        `/rest/v1/ddock_videos?video_id=eq.${encodeURIComponent(videoId)}&state=eq.published&select=video_id`,
      )
    ).json();
    const row = videos.length ? await readRevision(revision) : null;
    const a = row?.manifest?.assets.find(
      (a) => a.kind === "image" && a.id === assetId,
    );
    if (
      !row?.manifest ||
      row.state !== "ready" ||
      row.manifest.video_id !== videoId ||
      !a
    )
      throw new PublicationError("이미지를 찾지 못했습니다.", 404);
    const bytes = new Uint8Array(
      await (
        await cloudRequest(
          `/storage/v1/object/${IMAGE_BUCKET}/${objectKey(row.manifest, a)}`,
        )
      ).arrayBuffer(),
    );
    if (sha256(bytes) !== a.sha256)
      throw new PublicationError("이미지를 확인하지 못했습니다.", 503);
    return new Response(bytes, {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
