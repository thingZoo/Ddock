import "server-only";
import { getVercelOidcToken } from "@vercel/oidc";
import { spawn } from "node:child_process";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { canonicalJson, PublicationError, signedHeaders } from "../publication/protocol";
import type { PublishedContent, ReviewDraft } from "../admin-content-review/types";
import { VALIDATOR_SHA256 } from "../publication/validator-version";
export type PythonReport = { errors: string[]; warnings: string[]; validator_sha256: string };
export async function canonicalCheck(review: ReviewDraft, content: PublishedContent, preprocessedText: string): Promise<PythonReport> {
  const body = JSON.stringify({ review, content, preprocessed_json: preprocessedText,
    preprocessed_transport_json: canonicalJson(JSON.parse(preprocessedText)) });
  if (Buffer.byteLength(body) > 16*1024*1024) throw new PublicationError("검증 자료는 16MB 이하로 준비해 주세요.",413);
  let value: unknown;
  if (process.env.VERCEL) {
    // Only deployment-controlled hosts are used; never accept a caller-supplied URL.
    const host = process.env.VERCEL_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL;
    const key = process.env.DDOCK_PUBLISH_KEY ?? "";
    if (!host || !/^[a-z0-9.-]+\.vercel\.app$/.test(host) || key.length < 32) throw new PublicationError("검증 서버 연결 설정이 필요합니다.",503);
    const target = "/api/publication_validate";
    const oidcToken = await getVercelOidcToken().catch(() => null);
    const compressed=gzipSync(body);
    if(compressed.length>3*1024*1024)throw new PublicationError("압축 검증 자료가 너무 큽니다.",413);
    const response = await fetch(`https://${host}${target}`, { method:"POST", cache:"no-store", redirect:"error",
      headers:{"Content-Type":"application/json","Content-Encoding":"gzip",...(oidcToken ? {"x-vercel-trusted-oidc-idp-token":oidcToken} : {}),...signedHeaders(key,"POST",target,compressed),...(process.env.VERCEL_AUTOMATION_BYPASS_SECRET ? {"x-vercel-protection-bypass":process.env.VERCEL_AUTOMATION_BYPASS_SECRET} : {})}, body:new Uint8Array(compressed), signal:AbortSignal.timeout(30000) });
    if (!response.ok) throw new PublicationError("최종 검증 서버에 연결하지 못했습니다. 초안은 보존됩니다.",503);
    value = await response.json();
  } else {
    value = await new Promise((resolve,reject) => {
      const child = spawn(process.env.DDOCK_PUBLICATION_PYTHON || process.env.DDOCK_LOCAL_PYTHON || "python3", ["-B",path.join(process.cwd(),"internal-tools/youtube-content-pipeline/ddock_publication_validator.py")],
        {env:{NODE_ENV:process.env.NODE_ENV??"development",PATH:process.env.PATH,LANG:"en_US.UTF-8",PYTHONDONTWRITEBYTECODE:"1"},stdio:["pipe","pipe","pipe"]});
      let output="";
      const timer=setTimeout(()=>{child.kill("SIGKILL");reject(new PublicationError("최종 검증 시간이 초과됐습니다.",503));},30000);
      child.on("error",()=>{clearTimeout(timer);reject(new PublicationError("Python 검증기를 실행하지 못했습니다.",503));});
      child.stdout.on("data",chunk=>{output+=chunk;if(output.length>2000000)child.kill("SIGKILL");});child.stderr.resume();
      child.on("close",()=>{clearTimeout(timer);try{resolve(JSON.parse(output));}catch{reject(new PublicationError("검증 결과를 읽지 못했습니다.",503));}});
      child.stdin.on("error",()=>undefined);child.stdin.end(body);
    });
  }
  const report=value as PythonReport;
  if (!report || !Array.isArray(report.errors) || !Array.isArray(report.warnings) || report.validator_sha256!==VALIDATOR_SHA256)
    throw new PublicationError("최종 검증기와 운영 버전이 일치하지 않습니다.",503);
  return report;
}
