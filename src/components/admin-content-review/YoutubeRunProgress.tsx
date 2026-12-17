"use client";
import { useEffect, useState } from "react";
import { parseYoutubeVideoId } from "@/lib/admin-content-review/youtube-draft";
type Progress = { stage?: string; preprocessing_cache_hit?: boolean; preprocessing_progress?: { stage?: string; batch_index?: number; total_batches?: number }; model_response_count?: number; last_model_response_at?: string };

export function YoutubeRunProgress({ sourceUrl }: { sourceUrl: string }) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const videoId = parseYoutubeVideoId(sourceUrl);
  useEffect(() => {
    if (!videoId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    const poll = async () => {
      try {
        const response = await fetch(`/api/admin/youtube-draft?video_id=${encodeURIComponent(videoId)}&latest=1`, { cache: "no-store", signal: controller.signal });
        if (response.ok) { const data = await response.json(); if (active) setProgress(data.manifest); }
      } catch { /* The main job poller owns error handling; keep its work running. */ }
      if (active) timer = setTimeout(poll, 2000);
    };
    void poll();
    return () => { active = false; controller.abort(); clearTimeout(timer); };
  }, [videoId]);
  if (progress?.preprocessing_cache_hit) return <small>저장된 정밀 전처리 결과를 재사용했습니다.</small>;
  if (!progress || progress.stage !== "PREPROCESSING") return null;
  const detail = progress.preprocessing_progress;
  return <small aria-live="polite">
    전체 영상 정밀 전처리
    {detail?.stage ? ` · ${detail.stage}` : ""}
    {detail?.batch_index && detail.total_batches ? ` · 현재 ${detail.batch_index}/${detail.total_batches}번째 묶음` : ""}
    {typeof progress.model_response_count === "number" ? ` · 모델 응답 ${progress.model_response_count}회 수신` : ""}
    {progress.last_model_response_at ? ` · 최근 응답 ${new Date(progress.last_model_response_at).toLocaleTimeString("ko-KR", { hour12: false })}` : ""}
  </small>;
}
