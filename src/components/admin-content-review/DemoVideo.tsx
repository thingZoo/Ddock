"use client";
import { useEffect, useState } from "react";
import { VideoDetail } from "@/components/VideoDetail";
import { publishedContentToCourse } from "@/lib/published-content/adapter";
import { DEMO_PUBLISHED_KEY } from "@/lib/admin-workspace/demo";
import type { PublishedContent } from "@/lib/admin-content-review/types";
export function DemoVideo({videoId}:{videoId:string}){
 const [content,setContent]=useState<PublishedContent|null>(null);
 useEffect(()=>{const timer=setTimeout(()=>{try{const value=JSON.parse(localStorage.getItem(DEMO_PUBLISHED_KEY)??"null");if(value?.source?.video_id===videoId&&Array.isArray(value.catchup_parts)&&Array.isArray(value.script))setContent(value);}catch{}},0);return()=>clearTimeout(timer);},[videoId]);
 if(!content)return <main style={{padding:32}}><p>이 브라우저에서 먼저 체험 발행을 해 주세요.</p><a href="/demo/admin">체험 관리자 열기</a></main>;
 const course=publishedContentToCourse(content);course.progressScope=`demo:${videoId}`;
 return <><div style={{padding:12,background:"#fff7ed"}}>체험 발행 화면 · <a href="/demo/admin">체험 편집으로 돌아가기</a></div><VideoDetail course={course}/></>;
}
