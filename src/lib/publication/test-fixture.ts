import { createReviewFixture } from "../admin-content-review/test-fixture";
import { syncDerivedFields } from "../admin-content-review/operations";
export function readyReview(videoId = "publication-test") {
  const d = createReviewFixture();
  d.source.video_id = videoId;
  d.source.title = "Publication Test";
  d.script = d.script.slice(0, 1);
  d.script[0].catchup_part_ids = ["PART-01"];
  d.script_chapters = d.script_chapters.slice(0, 1);
  d.script_chapters[0].utterance_ids = [d.script[0].utterance_id];
  d.script_chapters[0].end_seconds = 8;
  d.action_phases = [];
  d.unassigned_phases = [];
  d.review_queue = [];
  d.video_detail = {
    recommendation: null,
    tools: [],
    tags: [],
    part_preview: [],
  };
  const p = d.draft_parts[0],
    row = d.script[0];
  p.source_utterance_ids = [row.utterance_id];
  p.action_utterance_ids = [row.utterance_id];
  p.source_script_chapter_ids = ["CH-01"];
  p.start_seconds = 0;
  p.end_seconds = 8;
  p.start_timestamp = "00:00";
  p.end_timestamp = "00:08";
  p.needs_review = false;
  p.review_reasons = [];
  p.excluded_actions = [];
  const evidence = [
    { utterance_id: row.utterance_id, start_seconds: 0, end_seconds: 8 },
  ];
  p.evidence = evidence;
  p.thumbnail = {
    content_chapter_id: "PART-01",
    relative_path: "images/PART-01.jpg",
    overlap_utterance_count: 1,
    overlap_ratio: 1,
    mapping_method: "admin_selected",
  };
  p.steps = [
    {
      step_id: "PART-01-STEP-01",
      parent_part_id: "PART-01",
      order: 1,
      action_title: row.text,
      action_lines: [
        {
          text: row.text,
          segments: [{ type: "text", text: row.text }],
          source_utterance_ids: [row.utterance_id],
        },
      ],
      source_utterance_ids: [row.utterance_id],
      evidence,
      playback_start_seconds: 0,
      playback_end_seconds: 8,
      prompt: null,
      warning: null,
      learn_more: [],
      needs_review: false,
    },
  ];
  d.curation_generation = {
    schema_version: "ddock_content_curation_generation_v0.2",
    status: "completed",
    needs_review_count: 0,
    review_reasons: [],
    phase_accounting: [],
    omitted_part_candidates: [],
    high_action_coverage_warnings: [],
    posthoc_chapter_copy_audit: {},
    recommendation_accounting: {},
    script_review_status: {},
  };
  return syncDerivedFields(d);
}
