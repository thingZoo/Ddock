import type { NextConfig } from "next";

const publicDevOrigin = process.env.DDOCK_PUBLIC_DEV_ORIGIN
  ?.trim()
  .replace(/^https?:\/\//, "")
  .split("/")[0];

const nextConfig: NextConfig = {
  outputFileTracingExcludes: {
    "/*": ["./internal-tools/youtube-content-pipeline/runs/**/*", "./internal-tools/youtube-content-pipeline/publication-snapshots/**/*", "./public/generated-content/**/*", "./.env*"],
  },
  allowedDevOrigins: ["127.0.0.1", ...(publicDevOrigin ? [publicDevOrigin] : [])],
};

export default nextConfig;
