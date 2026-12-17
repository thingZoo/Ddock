import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import path from "node:path";
import { withLiveRunProgress } from "@/lib/admin-content-review/youtube-run-progress";

import {
  isPlausibleYoutubeApiKey,
  parseYoutubeVideoId,
  type YoutubeDraftManifest,
} from "@/lib/admin-content-review/youtube-draft";
import {
  consumeRunAttempt,
  isAdminRequestAuthorized,
  isSameOriginMutation,
} from "@/lib/admin-content-review/server-auth";
import {
  claimLocalAiRun,
  LocalAiBusyError,
} from "@/lib/admin-content-review/server-run-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const terminalStatuses = new Set(["COMPLETED", "COMPLETED_WITH_REVIEW", "FAILED"]);

function jsonError(error: string, status: number) {
  return Response.json(
    { error },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

function pipelineDirectory() {
  return path.join(process.cwd(), "internal-tools", "youtube-content-pipeline");
}

function runsDirectory() {
  return (
    process.env.DDOCK_YOUTUBE_DRAFT_RUNS?.trim() || path.join(pipelineDirectory(), "runs")
  );
}

function childEnvironment(youtubeApiKey: string): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  for (const key of Object.keys(environment)) {
    if (/^(SUPABASE_|POSTGRES_|DDOCK_PUBLISH_|NEXT_PUBLIC_SUPABASE_)/.test(key)) delete environment[key];
  }
  delete environment.ANTHROPIC_API_KEY;
  delete environment.OPENAI_API_KEY;
  delete environment.GEMINI_API_KEY;
  delete environment.DDOCK_ADMIN_ACCESS_CODE;
  delete environment.NGROK_AUTHTOKEN;
  environment.YOUTUBE_DATA_API_KEY = youtubeApiKey;
  environment.DDOCK_ENABLE_LOCAL_AI = "1";
  environment.HF_HUB_OFFLINE = "1";
  environment.TRANSFORMERS_OFFLINE = "1";
  environment.HF_HUB_DISABLE_TELEMETRY = "1";
  environment.PYTHONUNBUFFERED = "1";
  return environment;
}

function initialManifest(videoId: string, sourceUrl: string): YoutubeDraftManifest {
  return {
    schema_version: "ddock_youtube_admin_run_v0.1",
    video_id: videoId,
    source_url: sourceUrl,
    started_at: new Date().toISOString(),
    completed_at: null,
    status: "COLLECTING",
    stage: "COLLECTING",
    stage_history: [{ stage: "COLLECTING", at: new Date().toISOString() }],
    elapsed_seconds: 0,
    stages: {
      collector: "running",
      preprocessing: "pending",
      curation: "pending",
      video_detail: "pending",
      images: "pending",
    },
    model: "mlx-community/Qwen3-30B-A3B-Instruct-2507-4bit",
    external_api_calls: 0,
    external_ai_api_calls: 0,
    source_acquisition_network_used: true,
    error_stage: null,
    error_key: null,
    error_message: null,
    output_review_path: null,
    artifacts: {},
  };
}

async function localConfiguration() {
  if (process.env.DDOCK_ENABLE_LOCAL_AI !== "1" || process.env.VERCEL) {
    throw new Error("로컬 AI 기능이 비활성화되어 있습니다. DDOCK_ENABLE_LOCAL_AI=1로 실행해주세요.");
  }
  const python = process.env.DDOCK_LOCAL_PYTHON?.trim();
  if (!python) throw new Error("DDOCK_LOCAL_PYTHON에 MLX Qwen이 설치된 Python 경로를 지정해주세요.");
  await access(python);
  return python;
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return jsonError("허용되지 않은 요청입니다.", 403);
  if (!isAdminRequestAuthorized(request)) return jsonError("관리자 로그인이 필요합니다.", 401);
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > 4096) return jsonError("요청이 너무 큽니다.", 413);
  const body = (await request.json().catch(() => null)) as {
    url?: unknown;
    api_key?: unknown;
    reuse_previous?: unknown;
  } | null;
  const sourceUrl = typeof body?.url === "string" ? body.url.trim() : "";
  const videoId = parseYoutubeVideoId(sourceUrl);
  if (!videoId) return jsonError("지원하는 YouTube 링크를 입력해 주세요.", 400);
  const youtubeApiKey = typeof body?.api_key === "string" ? body.api_key.trim() : "";
  let resumeDirectory: string | undefined;
  if (body?.reuse_previous === true) {
    try {
      const previousRuns = (await readdir(path.join(runsDirectory(), videoId), { withFileTypes: true })).filter((entry) => entry.isDirectory() && /^[A-Za-z0-9._-]{12,120}$/.test(entry.name)).map((entry) => entry.name).sort();
      const previous = previousRuns.at(-1);
      if (!previous) return jsonError("이어갈 작업 기록이 없습니다.", 404);
      resumeDirectory = path.join(runsDirectory(), videoId, previous);
      const manifest = JSON.parse(await readFile(path.join(resumeDirectory, "run_manifest.json"), "utf8"));
      if (!terminalStatuses.has(manifest.status)) return jsonError("이 영상의 작업이 아직 진행 중입니다. 현재 작업을 유지합니다.", 409);
      await access(path.join(resumeDirectory, "01_collection.json"));
      if (manifest.status === "COMPLETED" || manifest.status === "COMPLETED_WITH_REVIEW") {
        await access(path.join(resumeDirectory, "04_review.json"));
        return Response.json({ run_id: previous, video_id: videoId, manifest, reused_completed_run: true }, { status: 200, headers: { "Cache-Control": "no-store" } });
      }
    } catch { return jsonError("이어갈 원본 자료를 찾지 못했습니다.", 404); }
  }
  if (!resumeDirectory && !isPlausibleYoutubeApiKey(youtubeApiKey)) {
    return jsonError("올바른 YouTube Data API 키를 입력해 주세요.", 400);
  }
  const canonicalSourceUrl = `https://www.youtube.com/watch?v=${videoId}`;

  let python: string;
  try {
    python = await localConfiguration();
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "로컬 실행 환경을 확인해주세요.", 503);
  }

  const rateLimit = consumeRunAttempt(request);
  if (!rateLimit.allowed) {
    return Response.json(
      { error: `실행 요청이 너무 많아요. ${rateLimit.retryAfterSeconds}초 뒤 다시 시도해 주세요.` },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(rateLimit.retryAfterSeconds),
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  }

  let runSlot: Awaited<ReturnType<typeof claimLocalAiRun>>;
  try {
    runSlot = await claimLocalAiRun("youtube-draft");
  } catch (error) {
    if (error instanceof LocalAiBusyError) return jsonError(error.message, 409);
    return jsonError("로컬 AI 실행 잠금을 만들지 못했습니다.", 500);
  }

  const timestamp = new Date().toISOString().replace(/[-:.]/g, "").replace("Z", "Z");
  const runId = `${timestamp}-${randomUUID()}`;
  const runDirectory = path.join(
    /* turbopackIgnore: true */ runsDirectory(),
    videoId,
    runId,
  );
  const manifest = initialManifest(videoId, canonicalSourceUrl);
  const manifestPath = path.join(runDirectory, "run_manifest.json");
  try {
    await mkdir(runDirectory, { recursive: true });
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
  } catch {
    await runSlot.release();
    return jsonError("run 기록을 준비하지 못했습니다.", 500);
  }

  const orchestrator = path.join(pipelineDirectory(), "ddock_youtube_admin_orchestrator.py");
  let child: ReturnType<typeof spawn> | undefined;
  try {
    child = spawn(
      python,
      [orchestrator, "--url", canonicalSourceUrl, "--run-directory", runDirectory, ...(resumeDirectory ? ["--resume-from", resumeDirectory] : [])],
      {
        cwd: pipelineDirectory(),
        detached: true,
        env: childEnvironment(youtubeApiKey),
        stdio: "ignore",
      },
    );
    await runSlot.attach({ pid: child.pid, video_id: videoId, run_id: runId });
  } catch {
    child?.kill("SIGTERM");
    await runSlot.release();
    return jsonError("로컬 AI 실행 상태를 기록하지 못했습니다.", 500);
  }
  const recordLaunchFailure = async (errorKey: string, message: string) => {
    const current = await readFile(manifestPath, "utf8")
      .then((value) => JSON.parse(value) as YoutubeDraftManifest)
      .catch(() => manifest);
    if (terminalStatuses.has(current.status)) return;
    const failed = {
      ...current,
      status: "FAILED",
      stage: "FAILED",
      completed_at: new Date().toISOString(),
      error_stage: "COLLECTING",
      error_key: errorKey,
      error_message: message,
    } satisfies YoutubeDraftManifest;
    await writeFile(manifestPath, JSON.stringify(failed, null, 2), "utf8").catch(() => undefined);
  };
  child.once("error", async (error) => {
    await recordLaunchFailure("orchestrator_process_failed", error.message);
    await runSlot.release();
  });
  child.once("close", async (code) => {
    if (code !== 0) {
      await recordLaunchFailure(
        "orchestrator_process_exited",
        `로컬 orchestration process가 종료되었습니다. (code ${code ?? "unknown"})`,
      );
    }
    await runSlot.release();
  });
  child.unref();

  return Response.json(
    { run_id: runId, video_id: videoId, manifest },
    { status: 202, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request) {
  if (!isAdminRequestAuthorized(request)) return jsonError("관리자 로그인이 필요합니다.", 401);
  const url = new URL(request.url);
  let runId = url.searchParams.get("run_id") ?? "";
  const videoId = url.searchParams.get("video_id") ?? "";
  if (!runId && url.searchParams.get("latest") === "1" && /^[\w-]{11}$/.test(videoId)) {
    try {
      runId = (await readdir(path.join(runsDirectory(), videoId), { withFileTypes: true })).filter((entry) => entry.isDirectory() && /^[A-Za-z0-9._-]{12,120}$/.test(entry.name)).map((entry) => entry.name).sort().at(-1) ?? "";
    } catch { return jsonError("이 영상의 작업 기록이 없습니다.", 404); }
  }
  if (!/^[\w-]{11}$/.test(videoId) || !/^[A-Za-z0-9._-]{12,120}$/.test(runId)) {
    return jsonError("올바른 run ID가 필요합니다.", 400);
  }
  const runDirectory = path.join(
    /* turbopackIgnore: true */ runsDirectory(),
    videoId,
    runId,
  );
  try {
    const storedManifest = JSON.parse(
      await readFile(path.join(runDirectory, "run_manifest.json"), "utf8"),
    ) as YoutubeDraftManifest;
    const manifest = await withLiveRunProgress(runDirectory, storedManifest);
    if (!terminalStatuses.has(manifest.status)) {
      return Response.json({ manifest }, { headers: { "Cache-Control": "no-store" } });
    }
    if (manifest.status === "FAILED") {
      return Response.json({ manifest }, { headers: { "Cache-Control": "no-store" } });
    }
    const review = JSON.parse(await readFile(path.join(runDirectory, "04_review.json"), "utf8"));
    return Response.json({ manifest, review }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return jsonError(
      code === "ENOENT" ? "해당 run을 찾지 못했습니다." : "run 상태를 읽지 못했습니다.",
      code === "ENOENT" ? 404 : 500,
    );
  }
}
