// Local verification server; never deploys. Load the explicitly configured local test credentials.
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
const require = createRequire(import.meta.url);
require("@next/env").loadEnvConfig(process.cwd(), true);
if (!process.env.SUPABASE_SECRET_KEY)
  throw new Error(
    "Configure SUPABASE_SECRET_KEY in .env.development.local first",
  );
const child = spawn(
  process.execPath,
  [
    "node_modules/next/dist/bin/next",
    "start",
    "-p",
    "3121",
    "--hostname",
    "127.0.0.1",
  ],
  {
    stdio: "inherit",
    env: { ...process.env, NODE_ENV: "production", VERCEL: "1" },
  },
);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 1));
