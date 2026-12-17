import { workspaceInput, workspaceResponse } from "@/lib/admin-workspace/server-transport";
import { randomUUID } from "node:crypto";
import { requireOwner, listDrafts, getDraft, getBundle, saveDraft, imageCandidates, sourceBytes, rows } from "@/lib/admin-workspace/server";
import { checkCloudDraft, publishCloudDraft, resumeCloudPublication, cloudPublicationStatus } from "@/lib/admin-workspace/publisher";
import { changePublication } from "@/lib/publication/service";
import { errorResponse, PublicationError, safeRevision, safeVideoId } from "@/lib/publication/protocol";
import { parseYoutubeVideoId } from "@/lib/admin-content-review/youtube-draft";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
async function handle(request:Request,{params}:{params:Promise<{segments?:string[]}>}){
  try{
    requireOwner(request);
    const segments=(await params).segments??[],path=segments.join("/"),url=new URL(request.url);
    const method=request.method;
    const input=method==="GET"?null:await workspaceInput(request);
    let value:unknown;
    if(method==="GET"&&path==="drafts")value=await listDrafts();
    else if(method==="GET"&&segments[0]==="drafts"&&segments.length===2)value=await getDraft(segments[1]);
    else if(method==="PUT"&&path==="drafts")value=await saveDraft(input.draft,input.bundle_id,input.expected_version);
    else if(method==="GET"&&path==="images")value=await imageCandidates(url.searchParams.get("video_id")??"");
    else if(method==="POST"&&path==="images"){
      const saved=await getDraft(input.video_id),bundle=await getBundle(saved.bundle_id);
      if(bundle.id!==input.run_id||!saved.draft.draft_parts.some(p=>p.part_id===input.part_id))throw new PublicationError("같은 영상의 이미지 후보를 선택해 주세요.");
      const file=bundle.files.find(f=>f.logical_path===input.relative_path&&f.content_type==="image/jpeg");
      if(!file)throw new PublicationError("보관된 JPG를 찾지 못했습니다.",404);
      value={thumbnail:{content_chapter_id:input.part_id,relative_path:file.logical_path,overlap_utterance_count:1,overlap_ratio:1,mapping_method:"admin_selected"}};
    }else if(method==="GET"&&path==="assets"){
      const bundle=await getBundle(url.searchParams.get("bundle_id")??""),file=bundle.files.find(f=>f.id===url.searchParams.get("file_id"));
      if(!file)throw new PublicationError("보관 파일을 찾지 못했습니다.",404);
      const bytes=await sourceBytes(bundle,file);
      return new Response(new Uint8Array(bytes),{headers:{"Content-Type":file.content_type,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff",...(file.content_type!=="image/jpeg"?{"Content-Disposition":`attachment; filename="${file.id}"`}:{})}});
    }else if(method==="POST"&&path==="publication/check")value=await checkCloudDraft(input.draft);
    else if(method==="POST"&&path==="publication")value=input.resume_request_id?await resumeCloudPublication(input.resume_request_id,input.video_id):await publishCloudDraft(input);
    else if(method==="PATCH"&&path==="publication")value=await changePublication(input.video_id,input.expected_revision,input.target_revision);
    else if(method==="GET"&&path==="publication"){
      const video=url.searchParams.get("video_id")??"";
      if(!safeVideoId(video))throw new PublicationError("영상 ID를 확인해 주세요.");
      const state=await cloudPublicationStatus(video);
      if(url.searchParams.get("progress_only")==="1"){
        const latest=state.pending[0];let progress=null;
        if(latest&&safeRevision(latest.request_id)){
          const list=await rows<{verified:boolean}[]>(`/rest/v1/ddock_content_assets?revision_id=eq.${latest.request_id}&select=verified`);
          const completed=list.filter(a=>a.verified).length;
          progress={phase:state.active_revision===latest.request_id?"completed":list.length&&completed===list.length?"verifying":"uploading",completed,total:list.length,started_at:latest.created_at,updated_at:new Date().toISOString()};
        }
        value={progress};
      }else value=state;
    }else if(method==="GET"&&path==="jobs")value=await rows("/rest/v1/ddock_admin_jobs?select=id,video_id,state,progress,error,created_at,updated_at&order=created_at.desc&limit=20");
    else if(method==="POST"&&path==="jobs"){
      const video=parseYoutubeVideoId(String(input.url??""));if(!video)throw new PublicationError("지원하는 YouTube 링크를 입력해 주세요.");
      const active=await rows<{id:string;video_id:string}[]>("/rest/v1/ddock_admin_jobs?state=in.(queued,running)&select=id,video_id");
      const same=active.find(j=>j.video_id===video);
      if(same)value=same;
      else{
        if(active.length>=10)throw new PublicationError("대기 중인 작업 10개를 먼저 처리해 주세요.",429);
        const list=await rows<object[]>("/rest/v1/ddock_admin_jobs",{method:"POST",headers:{"Content-Type":"application/json",Prefer:"return=representation"},body:JSON.stringify({id:randomUUID(),video_id:video,source_url:`https://www.youtube.com/watch?v=${video}`})});value=list[0];
      }
    }else throw new PublicationError("관리자 기능을 찾지 못했습니다.",404);
    return workspaceResponse(value);
  }catch(error){return errorResponse(error);}
}
export const GET=handle;export const POST=handle;export const PUT=handle;export const PATCH=handle;
