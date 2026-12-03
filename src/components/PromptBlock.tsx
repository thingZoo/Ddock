"use client";

import { useState } from "react";
import Image from "next/image";
import type { PromptBlock as PromptBlockType } from "@/lib/types";

/**
 * 프롬프트 블록 (355:9792)
 * 고정 크기 안에서 본문만 스크롤하고 원문 전체를 복사합니다.
 */
export function PromptBlock({ prompt }: { prompt: PromptBlockType }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      /* 클립보드를 막아둔 브라우저 — 조용히 넘어가요 */
    }
  }

  return (
    <div className="flex h-[104px] w-full flex-col gap-2 rounded-card bg-zinc-100 px-4 pb-4 pt-2">
      <div className="flex items-center justify-between">
        <span className="t-2xs-medium text-icon-inactive">
          {copied ? "복사했어요" : prompt.label ?? "복사해서 그대로 쓰세요"}
        </span>
        <button type="button" onClick={copy} aria-label="프롬프트 전체 복사" className="p-1 -m-1">
          <Image src="/icons/copy.svg" alt="" width={12} height={12} />
        </button>
      </div>
      <p tabIndex={0} aria-label="프롬프트 내용" className="t-2xs-semibold min-h-0 flex-1 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words text-zinc-600">{prompt.code}</p>
    </div>
  );
}
