import "server-only";
import sharp from "sharp";
import { cloudRequest } from "../publication/cloud";
import { canonicalJson, PublicationError, safeRevision, safeVideoId, sha256 } from "../publication/protocol";
import { forEachConcurrent } from "../publication/concurrency";
import { getBundle, rows, SOURCE_BUCKET, sourceBytes, sourceObjectKey, sourceText } from "./server";
import type { SourceBundle } from "./types";
export async function beginSource(value:unknown){
  const b=value as SourceBundle;
  if(!b||!safeRevision(b.id)||!safeVideoId(b.video_id)||typeof b.run_id!=="string"||b.run_id.length>150||!Array.isArray(b.files)||!b.files.length||b.files.length>200||!Array.isArray(b.candidates)||b.candidates.length>100)throw new PublicationError("원본 보관 목록을 확인해 주세요.");
  const seen=new Set<string>();
  for(const f of b.files){
    if(!/^[a-z0-9-]{1,80}$/.test(f.id)||seen.has(f.id)||!f.logical_path||f.logical_path.length>500||!Number.isInteger(f.size)||f.size<=0||f.size>3*1024*1024||!/^[a-f0-9]{64}$/.test(f.sha256)||!["application/json","image/jpeg","application/zip"].includes(f.content_type))throw new PublicationError("보관 파일의 이름·크기·해시를 확인해 주세요.");
    seen.add(f.id);
  }
  if(b.candidates.some(c=>!/^PART-\d{2,}$/.test(c.part_id)||!b.files.some(f=>f.id===c.file_id&&f.content_type==="image/jpeg")||!Number.isFinite(c.seconds)||c.seconds<0))throw new PublicationError("이미지 후보의 원본 연결을 확인해 주세요.");
  for(const required of ["01_collection.json","02_preprocessed.json","04_review.json"])
    if(!b.files.some(f=>f.logical_path===required&&f.content_type==="application/json"))throw new PublicationError("원본·전처리·초안 자료가 필요합니다.");
  const hash=sha256(canonicalJson(b));
  const existing=await rows<{descriptor_hash:string;ready:boolean}[]>(`/rest/v1/ddock_admin_sources?id=eq.${b.id}&select=descriptor_hash,ready`);
  if(existing[0]){if(existing[0].descriptor_hash!==hash)throw new PublicationError("기존 보관 자료와 요청이 다릅니다.",409);return {id:b.id,ready:existing[0].ready};}
  const allocated=await rows<{descriptor:SourceBundle}[]>("/rest/v1/ddock_admin_sources?select=descriptor");
  const total=allocated.reduce((n,r)=>n+r.descriptor.files.reduce((m,f)=>m+f.size,0),0)+b.files.reduce((n,f)=>n+f.size,0);
  if(total>700*1024*1024)throw new PublicationError("무료 저장 공간의 보관 한도에 도달했습니다. 기존 자료를 확인해 주세요.",413);
  await rows("/rest/v1/ddock_admin_sources",{method:"POST",headers:{"Content-Type":"application/json",Prefer:"return=representation"},body:JSON.stringify({id:b.id,video_id:b.video_id,descriptor:b,descriptor_hash:hash})});
  return {id:b.id,ready:false};
}
async function stagedSource(id:string){
  if(!safeRevision(id))throw new PublicationError("보관 자료 ID가 올바르지 않습니다.");
  const result=await rows<{descriptor:SourceBundle;ready:boolean}[]>(`/rest/v1/ddock_admin_sources?id=eq.${id}&select=descriptor,ready`);
  if(!result[0])throw new PublicationError("보관 자료를 찾지 못했습니다.",404);return result[0];
}
export async function ingestFile(bundleId:string,fileId:string,bytes:Buffer){
  const {descriptor:b}=await stagedSource(bundleId),file=b.files.find(f=>f.id===fileId);
  if(!file||bytes.length!==file.size||sha256(bytes)!==file.sha256)throw new PublicationError("원본 보관 파일이 목록과 다릅니다.",409);
  if(file.content_type==="image/jpeg"){
    const meta=await sharp(bytes,{limitInputPixels:20000000}).metadata();if(meta.format!=="jpeg")throw new PublicationError("실제 JPG 파일이 필요합니다.");
    await sharp(bytes,{limitInputPixels:20000000}).raw().toBuffer();
  }else if(file.content_type==="application/json")JSON.parse(bytes.toString("utf8"));
  try{await cloudRequest(`/storage/v1/object/${SOURCE_BUCKET}/${sourceObjectKey(b,file)}`,{method:"POST",headers:{"Content-Type":file.content_type,"x-upsert":"false"},body:new Uint8Array(bytes)});}
  catch(error){const existing=await sourceBytes(b,file).catch(()=>null);if(!existing)throw error;}
  await sourceBytes(b,file);return {verified:true};
}
export async function finishSource(id:string){
  const {descriptor:b}=await stagedSource(id);
  await forEachConcurrent(b.files,8,async file=>{await sourceBytes(b,file);});
  const preprocessed=JSON.parse(await sourceText(b,"02_preprocessed.json"));
  if(preprocessed.video_id!==b.video_id)throw new PublicationError("전처리 자료와 영상 ID가 다릅니다.");
  await rows(`/rest/v1/ddock_admin_sources?id=eq.${id}`,{method:"PATCH",headers:{"Content-Type":"application/json",Prefer:"return=representation"},body:JSON.stringify({ready:true})});
  return getBundle(id);
}
