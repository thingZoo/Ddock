import "server-only";
import { isAdminRequestAuthorized, isSameOriginMutation } from "../admin-content-review/server-auth";
import { cloudRequest, rpc } from "../publication/cloud";
import { canonicalJson, PublicationError, safeRevision, safeVideoId, sha256 } from "../publication/protocol";
import { parseReviewDraft } from "../admin-content-review/guards";
import type { DraftListItem, SavedDraft, SourceBundle, SourceFile } from "./types";
export const SOURCE_BUCKET = "ddock-admin-archives";
export function requireOwner(request: Request) {
  if (!isAdminRequestAuthorized(request)) throw new PublicationError("관리자 로그인이 필요합니다.",401);
  if (request.method!=="GET" && !isSameOriginMutation(request)) throw new PublicationError("허용되지 않은 요청입니다.",403);
}
export async function rows<T>(target: string, init?: RequestInit): Promise<T> { return (await cloudRequest(target,init)).json(); }
export async function listDrafts(): Promise<DraftListItem[]> {
  const list = await rows<DraftListItem[]>("/rest/v1/ddock_admin_drafts?select=video_id,bundle_id,version,updated_at,title:draft->source->>title&order=updated_at.desc&limit=100");
  return list.map(r=>({...r,title:r.title || r.video_id}));
}
export async function getDraft(video: string): Promise<SavedDraft> {
  if (!safeVideoId(video)) throw new PublicationError("영상 ID를 확인해 주세요.");
  const list=await rows<SavedDraft[]>(`/rest/v1/ddock_admin_drafts?video_id=eq.${encodeURIComponent(video)}&select=*`);
  if (!list[0]) throw new PublicationError("저장된 초안을 찾지 못했습니다.",404);
  parseReviewDraft(list[0].draft);return list[0];
}
export async function getBundle(id: string): Promise<SourceBundle> {
  if (!safeRevision(id)) throw new PublicationError("원본 자료 ID를 확인해 주세요.");
  const list=await rows<{descriptor:SourceBundle}[]>(`/rest/v1/ddock_admin_sources?id=eq.${id}&ready=eq.true&select=descriptor`);
  if (!list[0]) throw new PublicationError("검증된 원본 자료를 찾지 못했습니다.",404);
  return list[0].descriptor;
}
export function sourceObjectKey(bundle: SourceBundle, file: SourceFile) { return `workspace/${bundle.id}/${file.id}`; }
export async function sourceBytes(bundle: SourceBundle, file: SourceFile): Promise<Buffer> {
  const r=await cloudRequest(`/storage/v1/object/${SOURCE_BUCKET}/${sourceObjectKey(bundle,file)}`);
  const bytes=Buffer.from(await r.arrayBuffer());
  if (bytes.length!==file.size || sha256(bytes)!==file.sha256) throw new PublicationError("원본 보관 파일의 무결성을 확인하지 못했습니다.",503);
  return bytes;
}
export async function sourceText(bundle: SourceBundle, logical: string) {
  const file=bundle.files.find(f=>f.logical_path===logical&&f.content_type==="application/json");
  if (!file) throw new PublicationError("필수 원본 자료를 찾지 못했습니다.",422);
  const bytes=await sourceBytes(bundle,file),value=JSON.parse(bytes.toString("utf8"));
  if(value?.format!=="ddock_chunked_archive_v1")return bytes.toString("utf8");
  if(!Array.isArray(value.chunks)||value.byte_length>16*1024*1024)throw new PublicationError("보관 원본의 크기를 확인해 주세요.",413);
  const pieces:Buffer[]=[];
  for(const logical of value.chunks){const chunk=bundle.files.find(f=>f.logical_path===logical);if(!chunk)throw new PublicationError("원본 보관 조각이 없습니다.",503);const data=JSON.parse((await sourceBytes(bundle,chunk)).toString("utf8"));pieces.push(Buffer.from(data.bytes,"base64"));}
  const original=Buffer.concat(pieces);if(original.length!==value.byte_length||sha256(original)!==value.sha256)throw new PublicationError("원본 보관 자료의 해시가 다릅니다.",503);
  return original.toString("utf8");
}
export async function saveDraft(value: unknown, bundle: string, expected: number): Promise<SavedDraft> {
  const draft=parseReviewDraft(value);
  if (!safeRevision(bundle) || !Number.isInteger(expected) || expected<0) throw new PublicationError("저장 버전을 확인해 주세요.");
  if (Buffer.byteLength(canonicalJson(draft))>12*1024*1024) throw new PublicationError("초안은 12MB 이하로 저장해 주세요.",413);
  try{return await rpc("ddock_save_admin_draft",{p_video:draft.source.video_id,p_bundle:bundle,p_draft:draft,p_expected:expected});}
  catch(error){if(error instanceof PublicationError&&error.status===409)throw new PublicationError("다른 창에서 초안이 변경됐습니다. 현재 수정본을 내보낸 뒤 저장된 버전을 다시 열어 주세요.",409);throw error;}
}
export async function imageCandidates(video: string) {
  const saved=await getDraft(video),bundle=await getBundle(saved.bundle_id);
  const parts=new Map<string, typeof bundle.candidates>();
  for(const item of bundle.candidates) parts.set(item.part_id,[...(parts.get(item.part_id)||[]),item]);
  return {video_id:video,run_id:bundle.id,status:"completed",warnings:[],items:[...parts].map(([part_id,candidates])=>({part_id,candidates:candidates.map((c,i)=>{
    const file=bundle.files.find(f=>f.id===c.file_id)!;
    return {candidate_index:i,relative_path:file.logical_path,target_seconds:c.seconds,target_timestamp:null,source_utterance_id:c.utterance_id,selection_role:"source",image_url:`/api/admin/web/assets?bundle_id=${bundle.id}&file_id=${file.id}`};
  })}))};
}
