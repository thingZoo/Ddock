import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { PublishedContent, ValidationIssue } from "../admin-content-review/types";

export type Asset = {
  id: string;
  logical_path: string;
  kind: "image" | "archive";
  sha256: string;
  size: number;
  content_type: "image/jpeg" | "application/json";
};
export type Manifest = {
  schema_version: "ddock_publication_v1";
  video_id: string;
  revision_id: string;
  expected_revision: string | null;
  content: PublishedContent;
  assets: Asset[];
  approval: { reviewer: string; approved_at: string; review_sha256: string };
  validation: {
    validator_sha256: string;
    content_sha256: string;
    review_sha256: string;
    errors: string[];
    warnings: string[];
  };
  generation_status: string;
};
export class PublicationError extends Error {
  constructor(
    message: string,
    public status = 400,
    public issues?: ValidationIssue[],
  ) {
    super(message);
  }
}
export function sha256(value: string | Uint8Array) {
  return createHash("sha256").update(value).digest("hex");
}
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
export function safeVideoId(value: string) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value);
}
export function safeRevision(value: string) {
  return /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    value,
  );
}
export function safeLogicalPath(value: string) {
  return /^(images|admin)\/[A-Za-z0-9_-]+\.(jpg|json)$/.test(value);
}
function signature(
  key: string,
  method: string,
  target: string,
  timestamp: string,
  bodyHash: string,
) {
  return createHmac("sha256", key)
    .update([method.toUpperCase(), target, timestamp, bodyHash].join("\n"))
    .digest("hex");
}
export function signedHeaders(
  key: string,
  method: string,
  target: string,
  body: Uint8Array | string = "",
) {
  const timestamp = String(Date.now());
  return {
    "x-ddock-timestamp": timestamp,
    "x-ddock-signature": signature(
      key,
      method,
      target,
      timestamp,
      sha256(body),
    ),
  };
}
export function verifySignature(
  request: Request,
  body: Uint8Array | string,
  key = process.env.DDOCK_PUBLISH_KEY ?? "",
) {
  if (key.length < 32)
    throw new PublicationError("발행 서버 키 설정이 필요합니다.", 503);
  const timestamp = request.headers.get("x-ddock-timestamp") ?? "";
  if (
    !/^\d{13}$/.test(timestamp) ||
    Math.abs(Date.now() - Number(timestamp)) > 300_000
  )
    throw new PublicationError("발행 요청이 만료되었습니다.", 401);
  const url = new URL(request.url);
  const expected = signature(
    key,
    request.method,
    url.pathname + url.search,
    timestamp,
    sha256(body),
  );
  const actual = request.headers.get("x-ddock-signature") ?? "";
  if (
    !/^[a-f0-9]{64}$/.test(actual) ||
    !timingSafeEqual(Buffer.from(expected), Buffer.from(actual))
  )
    throw new PublicationError("발행 서버 인증이 필요합니다.", 401);
}
export async function limitedBody(request: Request, max = 3 * 1024 * 1024) {
  if (Number(request.headers.get("content-length")) > max)
    throw new PublicationError("요청이 너무 큽니다.", 413);
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > max) {
          await reader.cancel();
          throw new PublicationError("요청이 너무 큽니다.", 413);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  return Buffer.concat(chunks);
}
export function errorResponse(error: unknown) {
  return Response.json(
    {
      ...(error instanceof PublicationError && error.issues ? { issues: error.issues } : {}),
      error:
        error instanceof PublicationError
          ? error.message
          : "발행 저장소 요청에 실패했습니다. 기존 공개본은 유지됩니다.",
    },
    {
      status: error instanceof PublicationError ? error.status : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
