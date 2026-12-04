"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { workspaceBody, workspaceJson } from "@/lib/admin-workspace/transport";
import { AdminContentReview } from "./AdminContentReview";
import type { DraftListItem, SavedDraft } from "@/lib/admin-workspace/types";
import type { ReviewDraft } from "@/lib/admin-content-review/types";
type Job={id:string;video_id:string;state:string;progress:{stage?:string;elapsed_seconds?:number};error?:string};
async function api<T>(path:string,init?:RequestInit):Promise<T>{const response=await fetch(`/api/admin/web/${path}`,{...init,cache:"no-store",headers:{"Content-Type":"application/json",...init?.headers},signal:AbortSignal.timeout(60000)});const data=await workspaceJson(response);if(!response.ok)throw new Error(data.error??"클라우드 연결을 확인해 주세요.");return data;}
function DraftEditor({saved,onUnsavedChange}:{saved:SavedDraft;onUnsavedChange:(value:boolean)=>void}){
 const version=useRef(saved.version),tail=useRef<Promise<void>>(Promise.resolve()),failed=useRef(false);
 const save=useCallback((draft:ReviewDraft)=>{
  const task=tail.current.then(async()=>{
   if(failed.current)throw new Error("저장 오류가 있어 자동 저장을 멈췄습니다. 수정본을 내보낸 뒤 다시 열어 주세요.");
   try{const result=await api<SavedDraft>("drafts",{method:"PUT",...await workspaceBody({draft,bundle_id:saved.bundle_id,expected_version:version.current})});version.current=result.version;}
   catch(error){failed.current=true;throw error;}
  });tail.current=task.catch(()=>undefined);return task;
 },[saved.bundle_id]);
 return <AdminContentReview initialDraft={saved.draft} mode="cloud" onSave={save} onUnsavedChange={onUnsavedChange}/>;
}
export function CloudAdminWorkspace(){
 const [items,setItems]=useState<DraftListItem[]>([]),[jobs,setJobs]=useState<Job[]>([]),[selected,setSelected]=useState<SavedDraft|null>(null),[url,setUrl]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false),[unsaved,setUnsaved]=useState(false);
 const refresh=useCallback(async()=>{try{const [drafts,j]=await Promise.all([api<DraftListItem[]>("drafts"),api<Job[]>("jobs")]);setItems(drafts);setJobs(j);}catch(e){setError(e instanceof Error?e.message:"목록을 읽지 못했습니다.");}},[]);
 useEffect(()=>{const first=setTimeout(()=>void refresh(),0);const timer=setInterval(()=>void refresh(),15000);return()=>{clearTimeout(first);clearInterval(timer);};},[refresh]);
 async function open(video:string){setBusy(true);try{setSelected(await api<SavedDraft>(`drafts/${encodeURIComponent(video)}`));setError("");}catch(e){setError(e instanceof Error?e.message:"초안을 열지 못했습니다.");}finally{setBusy(false);}}
 async function queue(){setBusy(true);try{await api("jobs",{method:"POST",body:JSON.stringify({url})});setUrl("");setError("");await refresh();}catch(e){setError(e instanceof Error?e.message:"작업 요청을 저장하지 못했습니다.");}finally{setBusy(false);}}
 return <><section style={{padding:20,background:"#fff7ed",display:"flex",gap:12,flexWrap:"wrap",alignItems:"center"}}>
 <strong>D:ock 실제 관리자</strong><a href="/demo/admin" target="_blank" rel="noreferrer">체험 공간 보기</a><button onClick={()=>void refresh()}>목록 새로고침</button>
 <select aria-label="저장된 초안" value={selected?.video_id??""} disabled={busy||unsaved} onChange={e=>void open(e.target.value)}><option value="" disabled>저장된 초안 선택</option>{items.map(item=><option key={item.video_id} value={item.video_id}>{item.title}</option>)}</select>
 <details><summary>새 AI 초안 요청</summary><p>요청은 웹에 저장됩니다. 내 컴퓨터의 AI 작업자가 실행 중일 때 생성하며, 꺼져 있으면 대기합니다.</p><input aria-label="YouTube 링크" placeholder="YouTube 링크" value={url} onChange={e=>setUrl(e.target.value)}/><button disabled={busy||!url.trim()} onClick={()=>void queue()}>생성 요청 저장</button></details>
 {unsaved&&<span>변경사항 저장 중에는 다른 초안으로 이동할 수 없습니다. 저장 실패 시 초안을 내보내 보관해 주세요.</span>}
 <span role="alert">{error}</span>
 </section><details style={{padding:16}}><summary>AI 생성 요청 {jobs.filter(j=>j.state==="queued"||j.state==="running").length}개 대기·진행 중</summary>{jobs.map(j=><p key={j.id}>{j.video_id} · {j.state==="queued"?"컴퓨터의 AI 작업자 연결 대기":j.state==="running"?`생성 중 · ${j.progress.stage??"준비"}`:j.state==="completed"?"생성 완료 · 초안 목록에서 열어 주세요":"생성 중단 · 로컬 기록 보존"}{j.error&&` · ${j.error}`}</p>)}</details>
 {selected?<DraftEditor key={`${selected.video_id}:${selected.version}`} saved={selected} onUnsavedChange={setUnsaved}/>:<main style={{padding:40}}><h1>클라우드에 저장된 초안을 선택해 주세요.</h1><p>저장·검수·실제 발행은 이곳에서 진행합니다. 원본 자료를 옮기기 전에는 목록이 비어 있을 수 있습니다.</p></main>}</>;
}
