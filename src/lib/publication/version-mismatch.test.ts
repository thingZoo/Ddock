import test from "node:test";
import assert from "node:assert/strict";
import { remoteRequest } from "./local-publisher";

test("older server version rejection explains deployment instead of repeating human review", async () => {
  const originalFetch = globalThis.fetch;
  const origin = process.env.DDOCK_PUBLISH_ORIGIN, key = process.env.DDOCK_PUBLISH_KEY;
  let calls = 0;
  process.env.DDOCK_PUBLISH_ORIGIN = "https://example.test";
  process.env.DDOCK_PUBLISH_KEY = "fixture-signing-key-for-version-mismatch-only";
  globalThis.fetch = async () => { calls += 1; return Response.json({error: "최종 검증기 버전이 다릅니다. 현재 버전으로 다시 검증해 주세요."}, {status: 422}); };
  try {
    await assert.rejects(() => remoteRequest("/api/publications", "POST", "{}"), /콘텐츠 재검수가 아니라 운영 서버 업데이트/);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (origin === undefined) delete process.env.DDOCK_PUBLISH_ORIGIN; else process.env.DDOCK_PUBLISH_ORIGIN = origin;
    if (key === undefined) delete process.env.DDOCK_PUBLISH_KEY; else process.env.DDOCK_PUBLISH_KEY = key;
  }
});
