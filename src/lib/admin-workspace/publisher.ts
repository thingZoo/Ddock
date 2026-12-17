import "server-only";
import sharp from "sharp";
import { parseReviewDraft } from "../admin-content-review/guards";
import { syncDerivedFields } from "../admin-content-review/operations";
import { toPublishedCandidate } from "../admin-content-review/publish";
import { withFinalReviewApproval } from "../admin-content-review/review-resolution";
import { reviewForPublishValidation, validateReviewDraft } from "../admin-content-review/validation";
import type { ValidationReport } from "../admin-content-review/types";
import { finalCheckReport } from "../publication/preflight-report";
import { canonicalJson, PublicationError, safeRevision, sha256, type Manifest, type Asset } from "../publication/protocol";
import { beginPublication, commitPublication, publicationStatus, uploadAsset, validateManifest } from "../publication/service";
import { forEachConcurrent } from "../publication/concurrency";
import { canonicalCheck } from "./python-check";
import { getBundle, getDraft, rows, sourceBytes, sourceText } from "./server";

type Input = { draft: unknown; reviewer: string; approved: boolean; request_id: string; expected_revision: string|null; resume_request_id?: string; video_id?: string };
type Package = { manifest: Manifest; source_id: string; files: Record<string,{ source_file?:string; base64?:string }> };
async function prepare(value: unknown) {
  const original=parseReviewDraft(value),saved=await getDraft(original.source.video_id);
  if (canonicalJson(saved.draft)!==canonicalJson(original)) throw new PublicationError("변경사항이 클라우드에 저장된 뒤 다시 검사해 주세요.",409);
  const bundle=await getBundle(saved.bundle_id);
  const preprocessedText=await sourceText(bundle,"02_preprocessed.json");
  const source=JSON.parse(preprocessedText);
  if(source.video_id!==original.source.video_id) throw new PublicationError("원본 자료와 영상 ID가 다릅니다.",422);
  const sourceRows=new Map<string,{start_seconds:number;end_seconds:number}>((source.normalized_utterances??[]).map((r:{utterance_id:string;start_seconds:number;end_seconds:number})=>[r.utterance_id,r]));
  if(original.script.length!==sourceRows.size || original.script.some(row=>{const r=sourceRows.get(row.utterance_id);return !r||r.start_seconds!==row.start_seconds||r.end_seconds!==row.end_seconds;}))
    throw new PublicationError("원본 발화 참조와 시간이 일치하지 않습니다.",422);
  const approved=withFinalReviewApproval(original),report=validateReviewDraft(approved);
  if(!report.canPublish)return {original,bundle,preprocessedText,report,review:null,content:null,python:null};
  const review=reviewForPublishValidation(syncDerivedFields(approved));
  for(const part of review.draft_parts){
    if(!part.thumbnail||!bundle.files.some(f=>f.content_type==="image/jpeg"&&f.logical_path===part.thumbnail?.relative_path))
      throw new PublicationError("원본 자료에 보관된 대표 JPG를 선택해 주세요.",422);
    part.thumbnail={...part.thumbnail,relative_path:`images/${part.part_id}.jpg`};
  }
  const content=toPublishedCandidate(review),python=await canonicalCheck(review,content,preprocessedText);
  return {original,bundle,preprocessedText,review,content,python,report:finalCheckReport(original,python)};
}
export async function checkCloudDraft(value:unknown):Promise<ValidationReport>{return (await prepare(value)).report;}
async function preparePackage(input:Input):Promise<Package>{
  if(!input.approved||!input.reviewer?.trim()||input.reviewer.length>100||!safeRevision(input.request_id)||(input.expected_revision!==null&&!safeRevision(input.expected_revision)))throw new PublicationError("검수자와 검수 승인을 확인해 주세요.");
  const fingerprint=sha256(canonicalJson({draft:input.draft,reviewer:input.reviewer,expected:input.expected_revision}));
  const prior=await rows<{fingerprint:string;package:Package}[]>(`/rest/v1/ddock_admin_publication_attempts?id=eq.${input.request_id}&select=fingerprint,package`);
  if(prior[0]){if(prior[0].fingerprint!==fingerprint)throw new PublicationError("동일 요청의 콘텐츠가 변경됐습니다.",409);return prior[0].package;}
  const p=await prepare(input.draft);
  if(!p.report.canPublish||!p.review||!p.content||!p.python)throw new PublicationError("발행 전 검사 항목을 확인해 주세요.",422,p.report.issues);
  const assets:Asset[]=[],files:Package["files"]={};
  const add=(logical_path:string,bytes:Buffer,kind:Asset["kind"],source_file?:string)=>{
    if(kind==="archive"&&bytes.length>3*1024*1024){
      const chunks:string[]=[];
      for(let offset=0;offset<bytes.length;offset+=1024*1024){const logical=logical_path.replace(/\.json$/,`-chunk-${chunks.length}.json`);chunks.push(logical);add(logical,Buffer.from(JSON.stringify({encoding:"base64",bytes:bytes.subarray(offset,offset+1024*1024).toString("base64")})),"archive");}
      add(logical_path,Buffer.from(JSON.stringify({format:"ddock_chunked_archive_v1",original_path:logical_path,sha256:sha256(bytes),byte_length:bytes.length,chunks})),"archive");return;
    }
    if(!bytes.length||bytes.length>3*1024*1024)throw new PublicationError("발행 파일은 각각 3MB 이하로 준비해 주세요.",413);
    const id=`asset-${assets.length}`;assets.push({id,logical_path,kind,sha256:sha256(bytes),size:bytes.length,content_type:kind==="image"?"image/jpeg":"application/json"});
    files[id]=source_file?{source_file}:{base64:bytes.toString("base64")};
  };
  for(const part of p.original.draft_parts){
    const file=p.bundle.files.find(f=>f.content_type==="image/jpeg"&&f.logical_path===part.thumbnail?.relative_path)!;
    const bytes=await sourceBytes(p.bundle,file);const metadata=await sharp(bytes,{limitInputPixels:20000000}).metadata();
    if(metadata.format!=="jpeg")throw new PublicationError("실제 JPG 이미지가 필요합니다.",422);
    await sharp(bytes,{limitInputPixels:20000000}).raw().toBuffer();add(`images/${part.part_id}.jpg`,bytes,"image",file.id);
  }
  const reviewBytes=Buffer.from(canonicalJson(p.original));add("admin/review.json",reviewBytes,"archive");
  add("admin/preprocessed.json",Buffer.from(p.preprocessedText),"archive");
  add("admin/validation.json",Buffer.from(JSON.stringify({python:p.python,validated_review:p.review,source_bundle:p.bundle.id,source_files:p.bundle.files,original_review_sha256:sha256(reviewBytes)})),"archive");
  const manifest:Manifest={schema_version:"ddock_publication_v1",video_id:p.original.source.video_id,revision_id:input.request_id,expected_revision:input.expected_revision,content:p.content,assets,
    approval:{reviewer:input.reviewer.trim(),approved_at:new Date().toISOString(),review_sha256:sha256(reviewBytes)},validation:{...p.python,content_sha256:sha256(canonicalJson(p.content)),review_sha256:sha256(canonicalJson(p.review))},generation_status:p.original.curation_generation.status};
  validateManifest(manifest);
  const pack:Package={manifest,source_id:p.bundle.id,files};
  // Immutable attempt binds approval and all bytes so retries do not regenerate proofs.
  try{await rows("/rest/v1/ddock_admin_publication_attempts",{method:"POST",headers:{"Content-Type":"application/json","Prefer":"return=representation"},body:JSON.stringify({id:input.request_id,video_id:manifest.video_id,fingerprint,package:pack})});}
  catch(error){const winner=await rows<{fingerprint:string;package:Package}[]>(`/rest/v1/ddock_admin_publication_attempts?id=eq.${input.request_id}&select=fingerprint,package`);if(winner[0]?.fingerprint===fingerprint)return winner[0].package;throw error;}
  return pack;
}
async function transmit(pack:Package){
  const m=pack.manifest;validateManifest(m);
  const started=await beginPublication(m) as {state:string};
  const completed=async()=>{const s=await publicationStatus(m.video_id);if(!s.revisions.some((r:{id:string;state:string})=>r.id===m.revision_id&&r.state==="ready"))return null;return {...s,revision_id:m.revision_id,already_committed:true};};
  if(started.state==="ready"){const result=await completed();if(result)return result;throw new PublicationError("저장된 발행 이력을 확인하지 못했습니다.",409);}
  const bundle=await getBundle(pack.source_id);
  await forEachConcurrent(m.assets,4,async asset=>{
    const file=pack.files[asset.id];const source=file.source_file?bundle.files.find(f=>f.id===file.source_file):null;
    const bytes=source?await sourceBytes(bundle,source):Buffer.from(file.base64??"","base64");
    if(bytes.length!==asset.size||sha256(bytes)!==asset.sha256)throw new PublicationError("보관된 발행 파일이 변경됐습니다.",409);
    await uploadAsset(m.revision_id,asset.id,bytes);
  });
  try{return {...await commitPublication(m.revision_id) as object,video_id:m.video_id};}
  catch(error){const result=await completed().catch(()=>null);if(result)return result;throw error;}
}
export async function publishCloudDraft(input:Input){return transmit(await preparePackage(input));}
export async function resumeCloudPublication(id:string,video:string){
  if(!safeRevision(id))throw new PublicationError("저장된 요청을 확인해 주세요.");
  const prior=await rows<{video_id:string;package:Package}[]>(`/rest/v1/ddock_admin_publication_attempts?id=eq.${id}&select=video_id,package`);
  if(prior[0]?.video_id!==video)throw new PublicationError("저장된 요청을 찾지 못했습니다.",404);
  return transmit(prior[0].package);
}
export async function cloudPublicationStatus(video:string){
  const state=await publicationStatus(video);
  const pending=await rows<{id:string;created_at:string}[]>(`/rest/v1/ddock_admin_publication_attempts?video_id=eq.${encodeURIComponent(video)}&select=id,created_at&order=created_at.desc&limit=20`);
  return {...state,pending:pending.map(p=>({request_id:p.id,created_at:p.created_at}))};
}
