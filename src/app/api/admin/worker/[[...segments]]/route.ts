import { workspaceResponse } from "@/lib/admin-workspace/server-transport";
import { randomUUID } from "node:crypto";
import { beginSource, finishSource, ingestFile } from "@/lib/admin-workspace/ingestion";
import { getBundle, getDraft, rows, saveDraft, sourceText, sourceBytes } from "@/lib/admin-workspace/server";
import { rpc } from "@/lib/publication/cloud";
import { errorResponse, limitedBody, PublicationError, safeRevision, verifySignature } from "@/lib/publication/protocol";
export const runtime="nodejs";export const dynamic="force-dynamic";export const maxDuration=60;
export async function POST(request:Request,{params}:{params:Promise<{segments?:string[]}>}){
  try{
    const body=await limitedBody(request,3*1024*1024);verifySignature(request,body);
    const s=(await params).segments??[],path=s.join("/");let result:unknown;
    if(s.length===4&&s[0]==="sources"&&s[2]==="files")result=await ingestFile(s[1],s[3],body);
    else{
      const data=JSON.parse(body.toString("utf8"));
      if(path==="sources")result=await beginSource(data);
      else if(s.length===3&&s[0]==="sources"&&s[2]==="describe")result=await getBundle(s[1]);
      else if(s.length===5&&s[0]==="sources"&&s[2]==="files"&&s[4]==="read"){
        const b=await getBundle(s[1]),f=b.files.find(f=>f.id===s[3]);if(!f)throw new PublicationError("보관 파일을 찾지 못했습니다.",404);
        return new Response(new Uint8Array(await sourceBytes(b,f)),{headers:{"Content-Type":f.content_type,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
      }
      else if(s.length===3&&s[0]==="sources"&&s[2]==="finish")result=await finishSource(s[1]);
      else if(path==="import"){
        const bundle=await getBundle(data.bundle_id);const draft=JSON.parse(await sourceText(bundle,"04_review.json"));
        const existing=await getDraft(bundle.video_id).catch(error=>{if(error instanceof PublicationError&&error.status===404)return null;throw error;});
        result=existing?{...existing,preserved_existing:true}:await saveDraft(draft,bundle.id,0);
      }else if(path==="claim"){
        if(!safeRevision(data.worker_id))throw new PublicationError("작업자 ID를 확인해 주세요.");
        result=await rpc("ddock_claim_admin_job",{p_worker:data.worker_id});
      }else if(s.length===3&&s[0]==="jobs"&&s[2]==="requeue"&&safeRevision(s[1])){
        if(!safeRevision(data.lease))throw new PublicationError("이전 작업 연결을 확인해 주세요.");
        const changed=await rows<object[]>(`/rest/v1/ddock_admin_jobs?id=eq.${s[1]}&lease=eq.${data.lease}&state=eq.running`,{method:"PATCH",headers:{"Content-Type":"application/json",Prefer:"return=representation"},body:JSON.stringify({state:"queued",lease:null,lease_until:null,updated_at:new Date().toISOString()})});
        if(!changed.length)throw new PublicationError("이전 작업은 이미 종료되거나 다른 작업자가 이어받았습니다.",409);result={requeued:true};
      }
      else if(s.length===2&&s[0]==="jobs"&&safeRevision(s[1])){
        if(!safeRevision(data.lease))throw new PublicationError("작업 연결을 확인해 주세요.");
        const jobs=await rows<{video_id:string;lease:string;state:string}[]>(`/rest/v1/ddock_admin_jobs?id=eq.${s[1]}&select=video_id,lease,state`);
        const job=jobs[0];if(!job||job.state!=="running"||job.lease!==data.lease)throw new PublicationError("작업 연결이 만료됐습니다.",409);
        const patch:Record<string,unknown>={updated_at:new Date().toISOString(),lease_until:new Date(Date.now()+3*60*60*1000).toISOString()};
        if(data.state==="completed"){
          const bundle=await getBundle(data.bundle_id);if(bundle.video_id!==job.video_id)throw new PublicationError("영상 ID가 다릅니다.");
          const existing=await getDraft(job.video_id).catch(error=>{if(error instanceof PublicationError&&error.status===404)return null;throw error;});
          if(!existing)await saveDraft(JSON.parse(await sourceText(bundle,"04_review.json")),bundle.id,0);
          Object.assign(patch,{state:"completed",bundle_id:bundle.id,error:null});
        }else if(data.state==="failed")Object.assign(patch,{state:"failed",error:"로컬 생성이 중단됐습니다. 저장된 원본과 작업 기록을 확인해 주세요."});
        else{
          const p=data.progress??{};
          patch.progress=Object.fromEntries(["stage","elapsed_seconds","preprocessing_utterance_count","model_response_count"].filter(k=>typeof p[k]==="string"||typeof p[k]==="number").map(k=>[k,p[k]]));
        }
        result=await rows(`/rest/v1/ddock_admin_jobs?id=eq.${s[1]}&lease=eq.${data.lease}&state=eq.running`,{method:"PATCH",headers:{"Content-Type":"application/json",Prefer:"return=representation"},body:JSON.stringify(patch)});
      }else if(path==="worker-id")result={id:randomUUID()};
      else throw new PublicationError("작업자 기능을 찾지 못했습니다.",404);
    }
    return workspaceResponse(result);
  }catch(error){return errorResponse(error);}
}
