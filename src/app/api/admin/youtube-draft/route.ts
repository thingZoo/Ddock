import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  parseYoutubeVideoId,
  type YoutubeDraftManifest,
} from "@/lib/admin-content-review/youtube-draft";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const terminalStatuses = new Set(["COMPLETED", "COMPLETED_WITH_REVIEW", "FAILED"]);

function jsonError(error: string, status: number) {
  return Response.json({ error }, { status });
}

function pipelineDirectory() {
  return path.join(process.cwd(), "internal-tools", "youtube-content-pipeline");
}

function runsDirectory() {
  return (
    process.env.DDOCK_YOUTUBE_DRAFT_RUNS?.trim() || path.join(pipelineDirectory(), "runs")
  );
}

function childEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  delete environment.ANTHROPIC_API_KEY;
  delete environment.OPENAI_API_KEY;
  delete environment.GEMINI_API_KEY;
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
  if (!process.env.YOUTUBE_DATA_API_KEY?.trim()) {
    throw new Error("YOUTUBE_DATA_API_KEY를 설정해주세요.");
  }
  return python;
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { url?: unknown } | null;
  const sourceUrl = typeof body?.url === "string" ? body.url.trim() : "";
  const videoId = parseYoutubeVideoId(sourceUrl);
  if (!videoId) return jsonError("지원하는 YouTube 링크를 입력해 주세요.", 400);

  let python: string;
  try {
    python = await localConfiguration();
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "로컬 실행 환경을 확인해주세요.", 503);
  }

  const timestamp = new Date().toISOString().replace(/[-:.]/g, "").replace("Z", "Z");
  const runId = `${timestamp}-${randomUUID()}`;
  const runDirectory = path.join(
    /* turbopackIgnore: true */ runsDirectory(),
    videoId,
    runId,
  );
  const manifest = initialManifest(videoId, sourceUrl);
  await mkdir(runDirectory, { recursive: true });
  const manifestPath = path.join(runDirectory, "run_manifest.json");
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

  const orchestrator = path.join(pipelineDirectory(), "ddock_youtube_admin_orchestrator.py");
  const child = spawn(
    python,
    [orchestrator, "--url", sourceUrl, "--run-directory", runDirectory],
    {
      cwd: pipelineDirectory(),
      detached: true,
      env: childEnvironment(),
      stdio: "ignore",
    },
  );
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
  });
  child.once("close", async (code) => {
    if (code !== 0) {
      await recordLaunchFailure(
        "orchestrator_process_exited",
        `로컬 orchestration process가 종료되었습니다. (code ${code ?? "unknown"})`,
      );
    }
  });
  child.unref();

  return Response.json(
    { run_id: runId, video_id: videoId, manifest },
    { status: 202, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const runId = url.searchParams.get("run_id") ?? "";
  const videoId = url.searchParams.get("video_id") ?? "";
  if (!/^[\w-]{11}$/.test(videoId) || !/^[A-Za-z0-9._-]{12,120}$/.test(runId)) {
    return jsonError("올바른 run ID가 필요합니다.", 400);
  }
  const runDirectory = path.join(
    /* turbopackIgnore: true */ runsDirectory(),
    videoId,
    runId,
  );
  try {
    const manifest = JSON.parse(
      await readFile(path.join(runDirectory, "run_manifest.json"), "utf8"),
    ) as YoutubeDraftManifest;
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
