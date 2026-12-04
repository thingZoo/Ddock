import { injectGeneratedDraft } from "./local-ai";
import type { ReviewDraft } from "./types";

export type YoutubeDraftStage =
  | "COLLECTING"
  | "PREPROCESSING"
  | "ANALYZING"
  | "GENERATING_STEPS"
  | "GENERATING_VIDEO_DETAIL"
  | "FINALIZING"
  | "GENERATING_IMAGES"
  | "COMPLETED"
  | "COMPLETED_WITH_REVIEW"
  | "FAILED";

export interface YoutubeDraftManifest {
  schema_version: "ddock_youtube_admin_run_v0.1";
  video_id: string;
  source_url: string;
  status: YoutubeDraftStage;
  stage: YoutubeDraftStage;
  elapsed_seconds: number;
  error_stage?: YoutubeDraftStage | null;
  error_key?: string | null;
  error_message?: string | null;
  [key: string]: unknown;
}

interface YoutubeDraftStartResponse {
  run_id: string;
  video_id: string;
  manifest: YoutubeDraftManifest;
}

interface YoutubeDraftStatusResponse {
  manifest: YoutubeDraftManifest;
  review?: unknown;
}

const TERMINAL = new Set<YoutubeDraftStage>([
  "COMPLETED",
  "COMPLETED_WITH_REVIEW",
  "FAILED",
]);

export const youtubeDraftStageLabels: Record<YoutubeDraftStage, string> = {
  COLLECTING: "영상 정보를 가져오고 있어요",
  PREPROCESSING: "스크립트를 정리하고 있어요",
  ANALYZING: "학습 흐름을 찾고 있어요",
  GENERATING_STEPS: "STEP과 더 알아보기를 만들고 있어요",
  GENERATING_VIDEO_DETAIL: "영상 정보를 정리하고 있어요",
  FINALIZING: "초안을 마무리하고 있어요",
  GENERATING_IMAGES: "대표 이미지 후보를 만들고 있어요",
  COMPLETED: "초안 생성 완료",
  COMPLETED_WITH_REVIEW: "초안 생성 완료 · 검토 필요",
  FAILED: "초안을 만들지 못했어요",
};

export function youtubeDraftFailureLabel(stage?: YoutubeDraftStage | null) {
  if (stage === "COLLECTING") return "영상 정보를 가져오지 못했어요";
  if (stage === "PREPROCESSING") return "스크립트 정리 중 문제가 생겼어요";
  if (stage === "ANALYZING" || stage === "GENERATING_STEPS") {
    return "AI 초안 생성 중 문제가 생겼어요";
  }
  if (stage === "GENERATING_VIDEO_DETAIL") return "영상 정보 정리 중 문제가 생겼어요";
  return "초안을 만들지 못했어요";
}

export function parseYoutubeVideoId(value: string): string | null {
  const trimmed = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  let candidate = "";
  if (host === "youtu.be") {
    candidate = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
  } else if (["youtube.com", "m.youtube.com", "music.youtube.com"].includes(host)) {
    if (parsed.pathname === "/watch") candidate = parsed.searchParams.get("v") ?? "";
    else if (/^\/(live|shorts|embed)\//.test(parsed.pathname)) {
      candidate = parsed.pathname.split("/").filter(Boolean)[1] ?? "";
    }
  }
  return /^[\w-]{11}$/.test(candidate) ? candidate : null;
}

export function isPlausibleYoutubeApiKey(value: string) {
  return /^AIza[0-9A-Za-z_-]{35}$/.test(value.trim());
}

async function responseError(response: Response, fallback: string) {
  const payload = (await response.json().catch(() => null)) as { error?: string } | null;
  return new Error(payload?.error || fallback);
}

export async function requestYoutubeDraft(
  sourceUrl: string,
  youtubeApiKey: string,
  onProgress: (manifest: YoutubeDraftManifest) => void,
  onStarted?: () => void,
  options?: { reusePrevious?: boolean },
): Promise<ReviewDraft> {
  if (!parseYoutubeVideoId(sourceUrl)) {
    throw new Error("지원하는 YouTube 링크를 입력해 주세요.");
  }
  if (!options?.reusePrevious && !isPlausibleYoutubeApiKey(youtubeApiKey)) {
    throw new Error("올바른 YouTube Data API 키를 입력해 주세요.");
  }
  const started = await fetch("/api/admin/youtube-draft", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: sourceUrl.trim(), api_key: options?.reusePrevious ? undefined : youtubeApiKey.trim(), reuse_previous: options?.reusePrevious === true }),
  });
  if (!started.ok) throw await responseError(started, "YouTube 초안 작업을 시작하지 못했어요.");
  const job = (await started.json()) as YoutubeDraftStartResponse;
  onStarted?.();
  onProgress(job.manifest);

  while (true) {
    await new Promise((resolve) => window.setTimeout(resolve, 1_000));
    const params = new URLSearchParams({ run_id: job.run_id, video_id: job.video_id });
    const response = await fetch(`/api/admin/youtube-draft?${params}`, { cache: "no-store" });
    if (!response.ok) throw await responseError(response, "YouTube 초안 상태를 확인하지 못했어요.");
    const payload = (await response.json()) as YoutubeDraftStatusResponse;
    onProgress(payload.manifest);
    if (!TERMINAL.has(payload.manifest.status)) continue;
    if (payload.manifest.status === "FAILED") {
      const label = youtubeDraftFailureLabel(payload.manifest.error_stage);
      const detail = payload.manifest.error_message?.trim();
      throw new Error(detail ? `${label} (${payload.manifest.error_key ?? "unknown"}: ${detail})` : label);
    }
    if (!payload.review) throw new Error("완료된 작업에서 Review Draft를 찾지 못했어요.");
    return injectGeneratedDraft(payload.review);
  }
}
