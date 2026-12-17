import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { readyReview } from "../publication/test-fixture";
import { canonicalJson, sha256 } from "../publication/protocol";
import { checkCloudDraft } from "./publisher";
import { workspaceBody, workspaceJson } from "./transport";
import { workspaceInput, workspaceResponse } from "./server-transport";
import { demoDraft } from "./demo";
import { withFinalReviewApproval } from "../admin-content-review/review-resolution";
import { validateReviewDraft } from "../admin-content-review/validation";
import { publishedContentToCourse } from "../published-content/adapter";
import { toPublishedCandidate } from "../admin-content-review/publish";
import type { PublishedContent } from "../admin-content-review/types";

test("large historical records roundtrip compressed without rewriting original bytes",async()=>{
 const input={review_history:"original source ".repeat(400000)};
 const wire=await workspaceBody(input);assert.equal(wire.headers["Content-Encoding"],"gzip");
 const result=await workspaceInput(new Request("https://test.invalid",{method:"POST",...wire}));assert.deepEqual(result,input);
 const response=workspaceResponse(result);assert.equal(response.headers.get("Content-Encoding"),null);assert.equal(response.headers.get("X-Ddock-Content-Encoding"),"gzip");
 // The CDN may replace HTTP Content-Encoding after wrapping the application bytes.
 const delivered=new Response(await response.arrayBuffer(),{headers:{"Content-Encoding":"br","X-Ddock-Content-Encoding":"gzip"}});
 assert.deepEqual(await workspaceJson(delivered),input);
});
test("bounded decompression rejects expansion beyond 16MB",async()=>{
 const {gzipSync}=await import("node:zlib");const bytes=gzipSync("x".repeat(17*1024*1024));
 await assert.rejects(workspaceInput(new Request("https://test.invalid",{method:"POST",headers:{"Content-Encoding":"gzip"},body:bytes})),/압축 자료/);
});
test("demo has user data only and preserves matching video ID and contiguous display order",async()=>{
 const sample=JSON.parse(await readFile("content/demo/sample.json","utf8")) as PublishedContent;
 const draft=demoDraft(sample),report=validateReviewDraft(withFinalReviewApproval(draft));assert.equal(report.canPublish,true);
 assert.equal(draft.review_queue.length,0);assert.equal(draft.curation_generation.admin_skill,undefined);
 const result=toPublishedCandidate(draft),course=publishedContentToCourse(result);
 assert.equal(course.youtubeId,draft.source.video_id);assert.deepEqual(course.parts.map(p=>p.partNo),[1,2,3]);
});
test("cloud final check uses preserved source and actual canonical Python, never a public image URL",async()=>{
 const originalFetch=globalThis.fetch,env={...process.env};process.env.SUPABASE_URL="https://workspace.invalid";process.env.SUPABASE_SECRET_KEY="test-only";delete process.env.VERCEL;
 const id=randomUUID(),draft=readyReview("workspace-fixture");const source=JSON.stringify({video_id:draft.source.video_id,normalized_utterances:draft.script,raw_segments:[{text:"raw source preserved"}],provenance:{original:true}});
 const jpg=await sharp({create:{width:12,height:12,channels:3,background:"orange"}}).jpeg().toBuffer();
 const bundle={id,video_id:draft.source.video_id,run_id:"fixture",candidates:[],files:[{id:"source",logical_path:"02_preprocessed.json",sha256:sha256(source),size:Buffer.byteLength(source),content_type:"application/json"},{id:"jpg",logical_path:"images/PART-01.jpg",sha256:sha256(jpg),size:jpg.length,content_type:"image/jpeg"}]};
 const preserved=canonicalJson(draft);let dbDraft=draft;
 globalThis.fetch=async(url)=>{const path=String(url);if(path.includes("ddock_admin_drafts?"))return Response.json([{draft:dbDraft,bundle_id:id}]);if(path.includes("ddock_admin_sources?"))return Response.json([{descriptor:bundle}]);if(path.endsWith("/source"))return new Response(source);throw new Error("unexpected external request");};
 try{const result=await checkCloudDraft(draft);assert.equal(result.canPublish,true);assert.equal(canonicalJson(draft),preserved);
  const changed=structuredClone(draft);changed.script[0].start_seconds+=1;await assert.rejects(checkCloudDraft(changed),/저장된 뒤/);dbDraft=changed;await assert.rejects(checkCloudDraft(changed),/원본 발화/);
 }finally{globalThis.fetch=originalFetch;process.env=env;}
});
