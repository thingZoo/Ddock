import type { DraftStep, ReviewDraft } from "./types";

/** Suggestions copy exact source spans; choosing one never invents a prompt. */
export function promptCandidates(draft: ReviewDraft, step: DraftStep) {
  const ids = new Set(step.source_utterance_ids);
  return draft.script.filter((row) => ids.has(row.utterance_id)).flatMap((row) => {
    if (!/프롬프트|prompt|명령어|command|예를\s*들어|라고\s*(?:요청|말|지시)|요청해|입력해|입력하/i.test(row.text)) return [];
    return [...row.text.matchAll(/["“]([^"”\n]{2,400})["”]|['‘]([^'’\n]{2,400})['’]/g)]
      .map((match) => ({ text: match[1] ?? match[2], row }));
  });
}

/** One source span, or an ordered list of complete source quotations. */
export function isVerbatimPrompt(text: string, source: string) {
  const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
  if (!normalize(text)) return false;
  if (normalize(source).includes(normalize(text))) return true;
  const lines = text.split(/\r?\n/).map(normalize).filter(Boolean);
  if (lines.length < 2) return false;
  const quotes = [...source.matchAll(/["“]([^"”\n]{2,400})["”]|['‘]([^'’\n]{2,400})['’]/g)].map((match) => normalize(match[1] ?? match[2]));
  let cursor = 0;
  return lines.every((line) => {
    const index = quotes.findIndex((quote, at) => at >= cursor && quote === line);
    if (index < 0) return false;
    cursor = index + 1;
    return true;
  });
}
