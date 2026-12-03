import "server-only";

import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

const STALE_AFTER_MS = 2 * 60 * 60 * 1000;

type LockRecord = {
  token: string;
  kind: string;
  started_at: string;
  pid?: number;
  video_id?: string;
  run_id?: string;
};

export class LocalAiBusyError extends Error {}

function lockPath() {
  return process.env.DDOCK_LOCAL_AI_LOCK?.trim()
    || path.join(
      process.cwd(),
      "internal-tools",
      "youtube-content-pipeline",
      "runs",
      ".local-ai.lock",
    );
}

function processIsAlive(pid: number | undefined) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return undefined;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function removeIfStale(file: string) {
  try {
    const [raw, details] = await Promise.all([
      readFile(/* turbopackIgnore: true */ file, "utf8"),
      stat(/* turbopackIgnore: true */ file),
    ]);
    const record = JSON.parse(raw) as LockRecord;
    const alive = processIsAlive(record.pid);
    if (
      alive === false
      || (alive === undefined && Date.now() - details.mtimeMs > STALE_AFTER_MS)
    ) {
      await unlink(/* turbopackIgnore: true */ file);
      return true;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
  }
  return false;
}

export async function claimLocalAiRun(kind: string) {
  const file = lockPath();
  await mkdir(path.dirname(file), { recursive: true });
  const token = randomUUID();
  const record: LockRecord = { token, kind, started_at: new Date().toISOString() };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(/* turbopackIgnore: true */ file, "wx", 0o600);
      await handle.writeFile(JSON.stringify(record), "utf8");
      await handle.close();
      let released = false;
      return {
        async attach(details: Pick<LockRecord, "pid" | "video_id" | "run_id">) {
          Object.assign(record, details);
          await writeFile(/* turbopackIgnore: true */ file, JSON.stringify(record), {
            encoding: "utf8",
            mode: 0o600,
          });
        },
        async release() {
          if (released) return;
          try {
            const current = JSON.parse(
              await readFile(/* turbopackIgnore: true */ file, "utf8"),
            ) as LockRecord;
            if (current.token === token) {
              await unlink(/* turbopackIgnore: true */ file);
            }
            released = true;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            released = true;
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (attempt === 0 && await removeIfStale(file)) continue;
      throw new LocalAiBusyError("다른 로컬 AI 작업이 실행 중이에요. 완료된 뒤 다시 시도해 주세요.");
    }
  }
  throw new LocalAiBusyError("다른 로컬 AI 작업이 실행 중이에요.");
}
