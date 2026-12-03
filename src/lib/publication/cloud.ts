import "server-only";
import { PublicationError, type Manifest } from "./protocol";

export const IMAGE_BUCKET = "ddock-content-images";
export const ARCHIVE_BUCKET = "ddock-admin-archives";
export function cloudConfigured() {
  return Boolean(
    process.env.SUPABASE_URL &&
      (process.env.SUPABASE_SECRET_KEY ||
        process.env.SUPABASE_SERVICE_ROLE_KEY),
  );
}
export async function cloudRequest(target: string, init: RequestInit = {}) {
  const url = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const key =
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key)
    throw new PublicationError(
      "Supabase 서버 환경변수 설정이 필요합니다.",
      503,
    );
  const response = await fetch(`${url}${target}`, {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
    headers: {
      apikey: key,
      ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}),
      ...init.headers,
    },
  });
  if (!response.ok) {
    // Never relay provider responses: they can contain private rows or credentials.
    const body = await response.json().catch(() => null);
    if (body?.code === "40001" || body?.code === "PT409")
      throw new PublicationError(
        "공개 버전이 변경됐습니다. 현재 버전을 확인하고 다시 시도해 주세요.",
        409,
      );
    if (body?.code === "23505")
      throw new PublicationError(
        "같은 요청 ID에 다른 콘텐츠가 등록되어 있습니다.",
        409,
      );
    throw new PublicationError(
      `저장소 요청에 실패했습니다 (${response.status}). 재시도할 수 있습니다.`,
      503,
    );
  }
  return response;
}
export async function rpc<T>(
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  return (
    await cloudRequest(`/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
    })
  ).json();
}
export type CatalogRecord = {
  video_id: string;
  state: "published" | "unpublished";
  active_revision: string | null;
  published_at: string | null;
  manifest: Manifest | null;
};
export function readCatalog() {
  return rpc<CatalogRecord[]>("ddock_read_catalog");
}
export async function readRevision(id: string): Promise<{
  manifest: Manifest;
  state: string;
  manifest_hash: string;
} | null> {
  const rows = await (
    await cloudRequest(
      `/rest/v1/ddock_content_revisions?id=eq.${encodeURIComponent(id)}&select=manifest,state,manifest_hash`,
    )
  ).json();
  return rows[0] ?? null;
}
