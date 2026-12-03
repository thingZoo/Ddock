import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

import {
  isAdminRequestAuthorized,
  isSameOriginMutation,
} from "@/lib/admin-content-review/server-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Candidate = {
  candidate_index?: number;
  relative_path?: string;
  target_seconds?: number;
  target_timestamp?: string;
  source_utterance_id?: string;
  selection_role?: string;
  status?: string;
};

type AssetItem = {
  content_chapter_id?: string;
  screenshot_candidates?: Candidate[];
};

type ScreenshotAssets = {
  status?: string;
  warnings?: string[];
  items?: AssetItem[];
};

function jsonError(error: string, status: number) {
  return Response.json(
    { error },
    { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
  );
}

function runsDirectory() {
  return process.env.DDOCK_YOUTUBE_DRAFT_RUNS?.trim()
    || path.join(process.cwd(), "internal-tools", "youtube-content-pipeline", "runs");
}

function validVideoId(value: string) {
  return /^[\w-]{11}$/.test(value);
}

function validRunId(value: string) {
  return /^[A-Za-z0-9._-]{12,120}$/.test(value);
}

async function latestRunId(videoId: string) {
  const directory = path.join(/* turbopackIgnore: true */ runsDirectory(), videoId);
  const names = await readdir(/* turbopackIgnore: true */ directory);
  for (const name of names.sort().reverse()) {
    if (!validRunId(name)) continue;
    try {
      await stat(path.join(directory, name, "05_screenshot_assets.json"));
      return name;
    } catch {
      // Keep looking for the latest run that has image metadata.
    }
  }
  return null;
}

async function loadAssets(videoId: string, requestedRunId: string) {
  const runId = requestedRunId || await latestRunId(videoId);
  if (!runId || !validRunId(runId)) throw new Error("NOT_FOUND");
  const runDirectory = path.join(/* turbopackIgnore: true */ runsDirectory(), videoId, runId);
  const assets = JSON.parse(
    await readFile(path.join(runDirectory, "05_screenshot_assets.json"), "utf8"),
  ) as ScreenshotAssets;
  return { runId, runDirectory, assets };
}

function publicCandidate(candidate: Candidate, videoId: string, runId: string) {
  const relativePath = String(candidate.relative_path || "");
  const query = new URLSearchParams({ video_id: videoId, run_id: runId, path: relativePath });
  return {
    candidate_index: Number(candidate.candidate_index) || 0,
    relative_path: relativePath,
    target_seconds: Number(candidate.target_seconds) || 0,
    target_timestamp: candidate.target_timestamp || null,
    source_utterance_id: candidate.source_utterance_id || null,
    selection_role: candidate.selection_role || null,
    image_url: `/api/admin/youtube-draft/images?${query.toString()}`,
  };
}

function completedCandidates(item: AssetItem) {
  return (item.screenshot_candidates || []).filter(
    (candidate) => candidate.status === "completed" && typeof candidate.relative_path === "string",
  );
}

function requestedCandidate(assets: ScreenshotAssets, relativePath: string) {
  for (const item of assets.items || []) {
    const candidate = completedCandidates(item).find(
      (value) => value.relative_path === relativePath,
    );
    if (candidate) return { item, candidate };
  }
  return null;
}

export async function GET(request: Request) {
  if (!isAdminRequestAuthorized(request)) return jsonError("관리자 로그인이 필요합니다.", 401);
  const url = new URL(request.url);
  const videoId = url.searchParams.get("video_id") || "";
  const requestedRunId = url.searchParams.get("run_id") || "";
  if (!validVideoId(videoId) || (requestedRunId && !validRunId(requestedRunId))) {
    return jsonError("올바른 영상 정보가 필요합니다.", 400);
  }
  try {
    const { runId, runDirectory, assets } = await loadAssets(videoId, requestedRunId);
    const relativePath = url.searchParams.get("path");
    if (relativePath !== null) {
      const match = requestedCandidate(assets, relativePath);
      if (!match) return jsonError("이미지 후보를 찾지 못했습니다.", 404);
      const candidateRoot = path.resolve(runDirectory, "05_screenshot_candidates");
      const imagePath = path.resolve(candidateRoot, relativePath);
      if (!imagePath.startsWith(`${candidateRoot}${path.sep}`)) {
        return jsonError("허용되지 않은 이미지 경로입니다.", 400);
      }
      const image = await readFile(imagePath);
      return new Response(image, {
        headers: {
          "Content-Type": "image/jpeg",
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    const items = (assets.items || []).map((item) => ({
      part_id: item.content_chapter_id || "",
      candidates: completedCandidates(item).map((candidate) =>
        publicCandidate(candidate, videoId, runId)),
    }));
    return Response.json(
      { video_id: videoId, run_id: runId, status: assets.status || "failed", warnings: assets.warnings || [], items },
      { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return jsonError(
      code === "ENOENT" || (error instanceof Error && error.message === "NOT_FOUND")
        ? "이 영상의 이미지 후보가 아직 없습니다."
        : "이미지 후보를 읽지 못했습니다.",
      code === "ENOENT" || (error instanceof Error && error.message === "NOT_FOUND") ? 404 : 500,
    );
  }
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return jsonError("허용되지 않은 요청입니다.", 403);
  if (!isAdminRequestAuthorized(request)) return jsonError("관리자 로그인이 필요합니다.", 401);
  const body = (await request.json().catch(() => null)) as {
    video_id?: unknown;
    run_id?: unknown;
    part_id?: unknown;
    relative_path?: unknown;
  } | null;
  const videoId = typeof body?.video_id === "string" ? body.video_id : "";
  const runId = typeof body?.run_id === "string" ? body.run_id : "";
  const partId = typeof body?.part_id === "string" ? body.part_id : "";
  const relativePath = typeof body?.relative_path === "string" ? body.relative_path : "";
  if (!validVideoId(videoId) || !validRunId(runId) || !/^PART-\d{2,}$/.test(partId)) {
    return jsonError("올바른 이미지 선택 정보가 필요합니다.", 400);
  }
  try {
    const loaded = await loadAssets(videoId, runId);
    const match = requestedCandidate(loaded.assets, relativePath);
    if (!match || match.item.content_chapter_id !== partId) {
      return jsonError("해당 PART의 이미지 후보를 찾지 못했습니다.", 404);
    }
    const candidateRoot = path.resolve(loaded.runDirectory, "05_screenshot_candidates");
    const sourcePath = path.resolve(candidateRoot, relativePath);
    if (!sourcePath.startsWith(`${candidateRoot}${path.sep}`)) {
      return jsonError("허용되지 않은 이미지 경로입니다.", 400);
    }
    const outputDirectory = path.join(process.cwd(), "public", "generated-content", videoId);
    const imageBytes=await readFile(sourcePath);
    const hash=createHash("sha256").update(imageBytes).digest("hex");
    const filename=`${partId}-${hash.slice(0,16)}.jpg`;
    const outputPath = path.join(outputDirectory, filename);
    const temporaryPath = `${outputPath}.${randomUUID()}.tmp`;
    await mkdir(outputDirectory, { recursive: true });
    await writeFile(temporaryPath, imageBytes);
    await rename(temporaryPath, outputPath);
    const selectionsDirectory=path.join(loaded.runDirectory,"06_selected_images");
    await mkdir(selectionsDirectory,{recursive:true});
    await writeFile(path.join(selectionsDirectory,`${filename}.json`),JSON.stringify({video_id:videoId,run_id:runId,part_id:partId,selected_at:new Date().toISOString(),candidate:match.candidate,sha256:hash,local_image_path:`/generated-content/${videoId}/${filename}`},null,2));
    return Response.json(
      {
        thumbnail: {
          content_chapter_id: partId,
          relative_path: `/generated-content/${videoId}/${filename}`,
          overlap_utterance_count: match.candidate.source_utterance_id ? 1 : 0,
          overlap_ratio: match.candidate.source_utterance_id ? 1 : 0,
          mapping_method: "admin_selected_screenshot_candidate_v0.1",
        },
      },
      { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return jsonError(code === "ENOENT" ? "이미지 후보를 찾지 못했습니다." : "이미지를 선택하지 못했습니다.", code === "ENOENT" ? 404 : 500);
  }
}
