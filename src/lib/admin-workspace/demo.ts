import type { PublishedContent, ReviewDraft } from "../admin-content-review/types";
export const DEMO_DRAFT_KEY="ddock:demo:draft:v1";
export const DEMO_PUBLISHED_KEY="ddock:demo:published:v1";
/** Only an already public sample enters the demo; owner sources and logs stay private. */
export function demoDraft(content:PublishedContent):ReviewDraft{
 return {schema_version:"ddock_content_review_v0.1",source:structuredClone(content.source),video_detail:structuredClone(content.video_detail),
 script_chapters:structuredClone(content.script_chapters),script:structuredClone(content.script),
 draft_parts:content.catchup_parts.map(part=>({...structuredClone(part),review_reasons:[],generation_warnings:[],excluded_actions:[]})),
 action_phases:[],unassigned_phases:[],review_queue:[],
 curation_generation:{schema_version:"ddock_content_review_v0.1",status:"completed_with_review",needs_review_count:0,review_reasons:[],phase_accounting:[]}};
}
