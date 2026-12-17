import type { ThumbnailData } from "./types";

export interface ScreenshotCandidate {
  candidate_index: number;
  relative_path: string;
  target_seconds: number;
  target_timestamp: string | null;
  source_utterance_id: string | null;
  selection_role: string | null;
  image_url: string;
}

export interface PartScreenshotCandidates {
  part_id: string;
  candidates: ScreenshotCandidate[];
}

export interface ScreenshotCandidateSet {
  video_id: string;
  run_id: string;
  status: string;
  warnings: string[];
  items: PartScreenshotCandidates[];
}

async function responseError(response: Response, fallback: string) {
  const payload = (await response.json().catch(() => null)) as { error?: string } | null;
  return new Error(payload?.error || fallback);
}

export async function loadScreenshotCandidates(videoId: string, endpoint = "/api/admin/youtube-draft/images") {
  const response = await fetch(
    `${endpoint}?video_id=${encodeURIComponent(videoId)}`,
    { cache: "no-store" },
  );
  if (!response.ok) throw await responseError(response, "이미지 후보를 불러오지 못했습니다.");
  return (await response.json()) as ScreenshotCandidateSet;
}

export async function selectScreenshotCandidate(
  set: ScreenshotCandidateSet,
  partId: string,
  candidate: ScreenshotCandidate,
  endpoint = "/api/admin/youtube-draft/images",
) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      video_id: set.video_id,
      run_id: set.run_id,
      part_id: partId,
      relative_path: candidate.relative_path,
    }),
  });
  if (!response.ok) throw await responseError(response, "대표 이미지를 선택하지 못했습니다.");
  return ((await response.json()) as { thumbnail: ThumbnailData }).thumbnail;
}
