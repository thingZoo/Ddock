"use client";

import { Suspense, useEffect, useState } from "react";
import type { UserCatalog } from "@/lib/published-content/catalog";
import { useRouter, useSearchParams } from "next/navigation";
import { Home } from "@/components/ddock/Home";
import { Explore } from "@/components/ddock/Explore";
import { ComingSoon } from "@/components/ddock/ComingSoon";
import { TabBar, TAB_KEYS, type TabKey } from "@/components/ddock/TabBar";
import { exploreTabs, type ExploreTab } from "@/data/ddockExplore";

/**
 * 메인 셸 — 어떤 탭을 보고 있는지를 URL 에 둬요.
 *   /                          홈
 *   /?tab=discover             발견
 *   /?tab=discover&sub=동영상   발견 › 동영상
 * 상세페이지에 들어갔다 뒤로 나와도 보던 자리가 그대로 남습니다.
 * 투표 결과는 별도 라우트(/poll/[id])예요.
 */
function Shell() {
  const [catalog,setCatalog]=useState<UserCatalog>({weekly:[],popular:[],sections:[],videos:[]});
  const [loadError,setLoadError]=useState(false);
  useEffect(()=>{
    let active=true;
    const refresh=()=>fetch("/api/videos",{cache:"no-store"}).then(async r=>{if(!r.ok)throw new Error("조회 실패");const data=await r.json();if(active){setCatalog(data);setLoadError(false);}}).catch(()=>{if(active){setCatalog({weekly:[],popular:[],sections:[],videos:[]});setLoadError(true);}});
    void refresh();window.addEventListener("focus",refresh);window.addEventListener("pageshow",refresh);
    return()=>{active=false;window.removeEventListener("focus",refresh);window.removeEventListener("pageshow",refresh);};
  },[]);
  const router = useRouter();
  const params = useSearchParams();

  const rawTab = params.get("tab");
  const tab: TabKey = TAB_KEYS.includes(rawTab as TabKey) ? (rawTab as TabKey) : "home";

  const rawSub = params.get("sub");
  const subTab: ExploreTab = exploreTabs.includes(rawSub as ExploreTab)
    ? (rawSub as ExploreTab)
    : "ALL";

  /** 홈은 쿼리 없이 `/` 로 둬서 주소가 지저분해지지 않게 해요 */
  const goTab = (key: TabKey) => router.push(key === "home" ? "/" : `/?tab=${key}`);

  /* 발견 안쪽 탭은 히스토리를 쌓지 않아요. 뒤로가기가 탭 되짚기가 되면 답답하니까요. */
  const goSubTab = (next: ExploreTab) =>
    router.replace(
      next === "ALL" ? "/?tab=discover" : `/?tab=discover&sub=${encodeURIComponent(next)}`,
      { scroll: false }
    );

  const openVideo = (courseId: string) => router.push(`/videos/${courseId}`);

  return (
    <>
      {loadError&&<p role="alert">영상 목록을 불러오지 못했습니다. 잠시 후 다시 열어 주세요.</p>}
      {tab === "home" ? (
        <Home
          weekly={catalog.weekly}
          popular={catalog.popular}
          onPollSelect={(pollId) => router.push(`/poll/${pollId}`)}
          onVideoSelect={openVideo}
        />
      ) : null}
      {tab === "discover" ? (
        <Explore tab={subTab} onTabChange={goSubTab} onVideoSelect={openVideo} catalogSections={catalog.sections} catalogVideos={catalog.videos} />
      ) : null}
      {tab === "depot" || tab === "profile" ? <ComingSoon which={tab} /> : null}
      <TabBar active={tab} onChange={goTab} />
    </>
  );
}

export default function Page() {
  // useSearchParams 는 Suspense 안에서 써야 해요 (Next.js 요구사항)
  return (
    <Suspense fallback={null}>
      <Shell />
    </Suspense>
  );
}
