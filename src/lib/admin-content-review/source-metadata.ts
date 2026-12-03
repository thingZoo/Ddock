import type { SourceData } from "./types";

export function sourceDisplayTitle(source: SourceData): string {
  return source.title?.trim() || "제목 없는 영상";
}

export function sourceDisplayChannel(source: SourceData): string {
  return source.channel_name?.trim() || "채널 정보 없음";
}

export function formatSourceDuration(seconds?: number): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return "길이 정보 없음";
  }
  const rounded = Math.round(seconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const remaining = rounded % 60;
  return hours > 0
    ? `${hours}시간 ${minutes}분 ${remaining}초`
    : `${minutes}분 ${remaining}초`;
}

export function formatSourcePublishedAt(value?: string): string {
  if (!value?.trim()) return "게시일 정보 없음";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}
