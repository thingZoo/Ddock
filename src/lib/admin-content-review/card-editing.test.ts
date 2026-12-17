import test from "node:test";
import assert from "node:assert/strict";
import { createReviewFixture } from "./test-fixture";
import { applyStepText, duplicateStep, moveLineQuotesToPrompt, splitStepAtLine, stepText } from "./card-editing";
import { isVerbatimPrompt } from "./prompt-candidates";

test("splitting keeps first ID, all original sources and blocks, with correct second-card playback", () => {
  const draft = createReviewFixture(), part = draft.draft_parts[0], step = part.steps[0];
  step.action_lines.push({text:'결과를 확인해요.',segments:[{type:'text',text:'결과를 확인해요.'}],source_utterance_ids:['UT-00002']});
  step.source_utterance_ids = ['UT-00001','UT-00002'];
  const original = structuredClone(draft);
  const next = splitStepAtLine(draft,part.part_id,step.step_id,1), [first,second] = next.draft_parts[0].steps;
  assert.equal(first.step_id,step.step_id);
  assert.notEqual(second.step_id,first.step_id);
  assert.equal(first.action_lines.length,1);assert.equal(second.action_lines.length,1);
  assert.equal(second.playback_start_seconds,10);assert.equal(second.playback_end_seconds,18);
  assert.deepEqual(new Set([...first.source_utterance_ids,...second.source_utterance_ids]),new Set(step.source_utterance_ids));
  assert.deepEqual(first.warning,step.warning);assert.deepEqual(first.learn_more,step.learn_more);
  assert.equal(first.needs_review,true);assert.equal(second.needs_review,true);
  assert.deepEqual(draft,original);
  assert.throws(()=>splitStepAtLine(draft,part.part_id,step.step_id,0));
});

test("duplicate preserves complete content and evidence with a unique ID and fresh review", () => {
  const draft=createReviewFixture(),part=draft.draft_parts[0],step=part.steps[0];
  const next=duplicateStep(draft,part.part_id,step.step_id),copy=next.draft_parts[0].steps[1];
  assert.notEqual(copy.step_id,step.step_id);assert.equal(copy.order,2);
  assert.deepEqual(copy.action_lines,step.action_lines);assert.deepEqual(copy.evidence,step.evidence);
  assert.deepEqual(copy.warning,step.warning);assert.deepEqual(copy.learn_more,step.learn_more);
  assert.equal(copy.needs_review,true);
});

test("bulk editing roundtrips copy text while retaining source, timestamp and other blocks", () => {
  const draft=createReviewFixture(),part=draft.draft_parts[0],step=part.steps[0];
  const edited=stepText(step).replace(step.action_title,'프롬프트를 붙여넣어요.');
  const next=applyStepText(draft,part.part_id,step.step_id,edited),updated=next.draft_parts[0].steps[0];
  assert.equal(updated.action_title,'프롬프트를 붙여넣어요.');
  assert.deepEqual(updated.evidence,step.evidence);assert.deepEqual(updated.source_utterance_ids,step.source_utterance_ids);
  assert.deepEqual(updated.warning,step.warning);assert.deepEqual(updated.learn_more,step.learn_more);
  assert.deepEqual(next.script,draft.script);
  assert.throws(()=>applyStepText(draft,part.part_id,step.step_id,'unstructured pasted content'));
});

test("all quoted instructions move together without rewriting values or dropping line evidence", () => {
  const draft=createReviewFixture(),part=draft.draft_parts[0],step=part.steps[0];
  draft.script[0].text='예를 들어 “버튼을 15픽셀 옮겨줘”, “글자 크기를 5% 줄여줘”라고 말해요.';
  const before=structuredClone(draft.script);
  const next=moveLineQuotesToPrompt(draft,part.part_id,step.step_id,0),updated=next.draft_parts[0].steps[0];
  assert.equal(updated.prompt?.text,'버튼을 15픽셀 옮겨줘\n글자 크기를 5% 줄여줘');
  assert.equal(updated.action_lines[0].text,'아래 프롬프트를 붙여넣어요.');
  assert.deepEqual(updated.action_lines[0].source_utterance_ids,step.action_lines[0].source_utterance_ids);
  assert.deepEqual(next.script,before);
  assert.equal(isVerbatimPrompt(updated.prompt!.text,draft.script[0].text),true);
  assert.equal(isVerbatimPrompt(updated.prompt!.text.replace('15','16'),draft.script[0].text),false);
  assert.equal(isVerbatimPrompt(updated.prompt!.text.split('\n').reverse().join('\n'),draft.script[0].text),false);
  assert.equal(isVerbatimPrompt('버튼을 15픽셀 옮겨줘\n새 파일을 만들어줘',draft.script[0].text),false);
});
