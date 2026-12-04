import "server-only";
import { PublicationError } from "./protocol";
export type PublicationProgress = {
  phase: "preparing" | "uploading" | "verifying" | "completed" | "failed";
  completed: number;
  total: number;
  started_at: string;
  updated_at: string;
};
const runtime = globalThis as typeof globalThis & { __ddockPublicationProgress?: Map<string, PublicationProgress> };
const states = runtime.__ddockPublicationProgress ??= new Map<string, PublicationProgress>();
export function publicationProgress(video: string) { return states.get(video) ?? null; }
export function updatePublicationProgress(video: string, patch: Partial<Pick<PublicationProgress, "phase" | "completed" | "total">>) {
  const current = states.get(video);
  if (current) states.set(video, { ...current, ...patch, updated_at: new Date().toISOString() });
}
export async function trackPublication<T>(video: string, work: () => Promise<T>): Promise<T> {
  const current = states.get(video);
  if (current && !["completed", "failed"].includes(current.phase))
    throw new PublicationError("이 영상은 이미 발행 중입니다. 진행 상태를 확인해 주세요.", 409);
  if (states.size > 1000) for (const [key, value] of states) {
    if (["completed", "failed"].includes(value.phase)) states.delete(key);
  }
  const now = new Date().toISOString();
  states.set(video, { phase: "preparing", completed: 0, total: 0, started_at: now, updated_at: now });
  try {
    const result = await work();
    updatePublicationProgress(video, { phase: "completed" });
    return result;
  } catch (error) {
    updatePublicationProgress(video, { phase: "failed" });
    throw error;
  }
}
