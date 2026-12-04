"use client";
import { useCallback, useEffect, useState } from "react";
import { AdminContentReview } from "./AdminContentReview";
import { parseReviewDraft } from "@/lib/admin-content-review/guards";
import { DEMO_DRAFT_KEY, DEMO_PUBLISHED_KEY, demoDraft } from "@/lib/admin-workspace/demo";
import type { PublishedContent, ReviewDraft } from "@/lib/admin-content-review/types";
export function DemoStudio({sample}:{sample:PublishedContent}){
 const [draft,setDraft]=useState<ReviewDraft|null>(null);const [epoch,setEpoch]=useState(0);const [notice,setNotice]=useState("");
 useEffect(()=>{const timer=setTimeout(()=>{try{const text=localStorage.getItem(DEMO_DRAFT_KEY);setDraft(text?parseReviewDraft(JSON.parse(text)):demoDraft(sample));}catch{setDraft(demoDraft(sample));setNotice("이전 체험 자료를 읽지 못해 샘플을 열었습니다.");}},0);return()=>clearTimeout(timer);},[sample]);
 const save=useCallback(async(value:ReviewDraft)=>{localStorage.setItem(DEMO_DRAFT_KEY,JSON.stringify(value));},[]);
 function reset(){try{localStorage.removeItem(DEMO_DRAFT_KEY);localStorage.removeItem(DEMO_PUBLISHED_KEY);setDraft(demoDraft(sample));setEpoch(n=>n+1);setNotice("샘플을 초기화했습니다.");}catch{setNotice("브라우저 저장 공간을 확인해 주세요.");}}
 return <><div style={{padding:16,background:"#fff7ed"}}><strong>D:ock 포트폴리오 체험</strong> · 샘플 편집 → 검수 → 체험 발행을 이용해 보세요. 변경사항은 이 브라우저에 저장됩니다. <button onClick={reset}>샘플 초기화</button><span role="status">{notice}</span></div>
 {draft?<AdminContentReview key={epoch} mode="demo" initialDraft={draft} onSave={save}/>:<p>체험 공간을 열고 있어요.</p>}</>;
}
