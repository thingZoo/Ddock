"use client";
import { useState } from "react";
import type { ReviewDraft, ValidationIssue } from "@/lib/admin-content-review/types";
import { validateReviewDraft } from "@/lib/admin-content-review/validation";
import { withFinalReviewApproval } from "@/lib/admin-content-review/review-resolution";
import { toPublishedCandidate } from "@/lib/admin-content-review/publish";
import { DEMO_PUBLISHED_KEY } from "@/lib/admin-workspace/demo";
export function DemoPublicationPanel({draft,onIssue}:{draft:ReviewDraft;onIssue:(issue:ValidationIssue)=>void}) {
 const [approved,setApproved]=useState("");const [message,setMessage]=useState("");
 const snapshot=JSON.stringify(draft);
 function publish(){
  const checked=withFinalReviewApproval(draft),report=validateReviewDraft(checked);
  if(!report.canPublish){onIssue(report.issues.find(i=>i.severity==="blocking")!);setMessage("발행 전 수정이 필요한 항목을 확인해 주세요.");return;}
  try{localStorage.setItem(DEMO_PUBLISHED_KEY,JSON.stringify(toPublishedCandidate(checked)));setMessage("체험 발행 완료 · 아래 링크에서 확인해 주세요.");}
  catch{setMessage("이 브라우저에 저장하지 못했습니다. 초안을 내보내 보관해 주세요.");}
 }
 return <section style={{padding:"24px",background:"#fff7ed",display:"flex",gap:16,alignItems:"center",flexWrap:"wrap"}} aria-label="체험 발행">
  <strong>체험용 발행</strong><span>이 브라우저의 데모 화면에만 반영됩니다. 실제 서비스 게시와 Python 최종 검증은 실제 관리자에서 진행합니다.</span>
  <label><input type="checkbox" checked={approved===snapshot} onChange={e=>setApproved(e.target.checked?snapshot:"")}/> 샘플 내용을 검수했습니다.</label>
  <button disabled={approved!==snapshot} onClick={publish}>체험 화면에 발행</button>
  <a href={`/demo/videos/${encodeURIComponent(draft.source.video_id)}`}>체험 사용자 화면 보기</a>
  <span role="status">{message}</span>
 </section>;
}
