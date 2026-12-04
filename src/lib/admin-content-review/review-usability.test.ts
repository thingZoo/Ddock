import test from "node:test";
import assert from "node:assert/strict";
import { createReviewFixture } from "./test-fixture";
import { toggleEvidence } from "./operations";
import { promptCandidates } from "./prompt-candidates";
import { toPublishedCandidate } from "./publish";
import { publishedContentToCourse } from "../published-content/adapter";
import { pythonIssues } from "../publication/preflight-report";

test("line evidence updates one line and extends ancestors without modifying source or another line", () => {
  const draft = createReviewFixture();
  const original = structuredClone(draft);
  const part = draft.draft_parts[0], step = part.steps[0];
  step.action_lines.push(structuredClone(step.action_lines[0]));
  const second = structuredClone(step.action_lines[1]);
  const next = toggleEvidence(draft, { kind: "action_line", partId: part.part_id, stepId: step.step_id, index: 0 }, "UT-00004");
  const updated = next.draft_parts[0];
  assert.ok(updated.steps[0].action_lines[0].source_utterance_ids.includes("UT-00004"));
  assert.ok(updated.steps[0].source_utterance_ids.includes("UT-00004"));
  assert.ok(updated.action_utterance_ids.includes("UT-00004"));
  assert.deepEqual(updated.steps[0].action_lines[1], second);
  assert.deepEqual(next.script.map((row) => ({ ...row, catchup_part_ids: [] })), original.script.map((row) => ({ ...row, catchup_part_ids: [] })));
  const removed = toggleEvidence(next, { kind: "action_line", partId: part.part_id, stepId: step.step_id, index: 0 }, "UT-00004");
  assert.ok(!removed.draft_parts[0].steps[0].action_lines[0].source_utterance_ids.includes("UT-00004"));
  assert.deepEqual(draft.script, original.script);
});

test("tool evidence can be selected and removed with original timestamps", () => {
  const draft = createReviewFixture();
  draft.video_detail.tools = [{ name: "Editor", canonical_name: "Editor", description: "", url: null, evidence: [] }];
  const next = toggleEvidence(draft, { kind: "tool", index: 0 }, "UT-00002");
  assert.deepEqual(next.video_detail.tools[0].evidence, [{ utterance_id: "UT-00002", start_seconds: 10, end_seconds: 18 }]);
  assert.deepEqual(draft.video_detail.tools[0].evidence, []);
  assert.deepEqual(toggleEvidence(next, { kind: "tool", index: 0 }, "UT-00002").video_detail.tools[0].evidence, []);
});

test("prompt evidence extends STEP membership without rewriting the quoted text or source", () => {
  const draft = createReviewFixture(), part = draft.draft_parts[0], step = part.steps[0];
  step.prompt = { text: "컴포넌트를 구현해 줘", source_kind: "verbatim", evidence: [] };
  const next = toggleEvidence(draft, { kind: "prompt", partId: part.part_id, stepId: step.step_id }, "UT-00002");
  assert.ok(next.draft_parts[0].steps[0].source_utterance_ids.includes("UT-00002"));
  assert.equal(next.draft_parts[0].steps[0].prompt?.text, step.prompt.text);
  assert.equal(next.draft_parts[0].steps[0].prompt?.evidence[0].start_seconds, 10);
  assert.deepEqual(next.script.map((row) => ({...row, catchup_part_ids: []})), draft.script.map((row) => ({...row, catchup_part_ids: []})));
});

test("quoted source prompts retain exact text through publication and the copy component adapter", () => {
  const draft = createReviewFixture(), part = draft.draft_parts[0], step = part.steps[0];
  draft.script[0].text = '예를 들어 “버튼을 왼쪽으로 옮겨줘”라고 말해요.';
  step.source_utterance_ids = [draft.script[0].utterance_id];
  const before = structuredClone(draft.script);
  const options = promptCandidates(draft, step);
  assert.equal(options.length, 1);
  assert.equal(options[0].text, "버튼을 왼쪽으로 옮겨줘");
  step.prompt = { text: options[0].text, source_kind: "verbatim", evidence: [{ utterance_id: options[0].row.utterance_id, start_seconds: options[0].row.start_seconds, end_seconds: options[0].row.end_seconds }] };
  const content = toPublishedCandidate(draft);
  assert.equal(publishedContentToCourse(content).parts[0].steps[0].prompt?.code, options[0].text);
  assert.deepEqual(draft.script, before);
  step.prompt = null;
  assert.equal(publishedContentToCourse(toPublishedCandidate(draft)).parts[0].steps[0].prompt, undefined);
});

test("tool errors navigate to tool evidence and action-line errors retain their line index", () => {
  const draft = createReviewFixture();
  const [tool, line] = pythonIssues(draft, ["video_detail.tools[0]:evidence_required", "catchup_parts[0].steps[0].action_lines[0]:concept_only_action_line"]);
  assert.equal(tool.toolIndex, 0);
  assert.match(tool.message, /도구 1.*원문이 연결되지/);
  assert.equal(line.lineIndex, 0);
  assert.equal(line.stepId, draft.draft_parts[0].steps[0].step_id);
});
