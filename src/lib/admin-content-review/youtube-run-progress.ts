import "server-only";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { YoutubeDraftManifest } from "./youtube-draft";

export async function withLiveRunProgress(directory: string, manifest: YoutubeDraftManifest): Promise<YoutubeDraftManifest> {
  if (manifest.stage !== "PREPROCESSING") return manifest;
  try {
    const diagnostics = path.join(directory, "02_translation_transport");
    const responses = (await readdir(diagnostics)).filter((name) => /^response-\d+\.json$/.test(name));
    if (!responses.length) return manifest;
    responses.sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
    const latest = await stat(path.join(diagnostics, responses.at(-1)!));
    return { ...manifest, model_response_count: responses.length, last_model_response_at: latest.mtime.toISOString() };
  } catch { return manifest; }
}
