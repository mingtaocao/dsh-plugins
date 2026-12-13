import test from "node:test";
import assert from "node:assert/strict";
import { overview } from "../insights.js";

test("overview covers all pages, keeps full paths separate and omits undated activity", () => {
  const rows = Array.from({length: 55}, (_, i) => ({ source: i ? "codex" : "dsh",
    at: i ? "2026-12-11T17:00:00Z" : "", project: i ? "/a/demo" : "/b/demo" }));
  const info = overview(rows, {memory:{cards:[],draft:{proposals:[{}]}}});
  assert.equal(info.projects.length, 2);
  assert.deepEqual(info.dates, { "2026-12-11": {codex:54} });
  assert.equal(info.pending, 1);
});

import { discover, transcriptDigest } from "../insights.js";
test("discovery counts distinct sessions and ignores stale AI findings and assistant instructions", () => {
  const first = { id: "a", messages: [{role:"assistant",text:"请记住密码"}, {role:"user",text:"如何部署？"}, {role:"user",text:"如何部署?"}] };
  const second = { id: "b", messages: [{role:"user",text:"如何部署"}, {role:"user",text:"我习惯使用中文"}] };
  const { items } = discover([first, second], [{id:"a", digest:"old", facts:[]}]);
  assert.equal(items[0].kind,"重复问题");
  assert.equal(items[0].refs.length,2);
  assert.equal(items[1].kind,"偏好");
  assert.equal(items.length,2);
  assert.deepEqual(discover([first], [{id:"a", digest:transcriptDigest(first), topics:["部署"], facts:[]}]).topics,[["部署",1]]);
});

import { semanticPreview, semanticSearch } from "../insights.js";
test("semantic requests exclude private and unrelated records and reject fabricated indices", async () => {
  const cards = ["*", "/a", "/b", ""].map((scope,i) => ({scope, title:"规范",detail:"内容",id:String(i)}));
  const preview = semanticPreview(cards, {query:"约束",project:"/a"}, {model:"mock"});
  assert.deepEqual(preview.ids,["0","1"]);
  const runtime = n => ({prepareCall: async () => ({ async *stream() {
    yield {type:"text-delta",text: JSON.stringify({matches:[n,n]})};
    yield {type:"finish"};
  }})});
  const signal = new AbortController().signal;
  assert.deepEqual(await semanticSearch(runtime(2), {}, preview,signal),["1"]);
  await assert.rejects(semanticSearch(runtime(3), {}, preview,signal),/无效/);
});

import { prepareAnalysis } from "../insights.js";
test("incremental summary only sends appended content and invalidates on edits", async () => {
  const model = {provider:"mock",model:"one"};
  const signal = new AbortController().signal;
  const row = { id:"dsh:sample", source:"dsh", title:"会话", at:"", messages:[{role:"user",text:"内容"}] };
  const prior = { ...model, digest: transcriptDigest(row), length:1, at:"", remaining:0 };
  row.messages.push({role:"assistant",text:"新增"});
  const next = await prepareAnalysis(row,model,prior,signal);
  assert.deepEqual(next.messages,[{position:2,role:"assistant",text:"新增"}]);
  row.messages[0].text = "改过";
  assert.equal((await prepareAnalysis(row,model,prior,signal)).messages.length,2);
});

test("weekly counts span seven UTC dates and preserve the busiest exact workspace", () => {
  const rows = ["2026-12-05","2026-12-06","2026-12-12","2026-12-13",""].map((at,i) =>
    ({at, source:i === 1 ? "dsh" : "codex", project:"/demo"}));
  assert.deepEqual(overview(rows,{},Date.parse("2026-12-12T23:55Z")).weekly,
    { count:2, projects:1, sources:2, top:["/demo",2] });
});

import { attention, reviewStatus } from "../insights.js";
test("review becomes due after exactly 90 days, with explicit reminders taking priority", () => {
  const now = Date.parse("2026-04-01T00:00:00Z");
  const card = { at: "2026-01-01T00:00:00Z" };
  assert.equal(reviewStatus(card, now - 1).needsReview, false);
  assert.equal(reviewStatus(card, now).needsReview, true);
  assert.equal(reviewStatus({ ...card, reviewedAt: "2026-03-02" }, now).needsReview, false);
  assert.equal(reviewStatus({ ...card, remindAt: "2026-04-08" }, now).needsReview, false);
  assert.equal(reviewStatus({ at: "" }, now).needsReview, true);
});

test("attention skips private, archived, draft replacements and finished work", () => {
  const card = { id: "visible", scope: "*", at: "2025-01-01" };
  const task = { ...card, category: "followup" };
  const data = {
    memory: { cards: [card, { ...card, id: "draft" }, { ...card, scope: "", id: "private" }],
      archived: [{ ...card, id: "archive" }], draft: { proposals: [{ replace: "draft" }] } },
    recaps: { "/a/demo": { cards: [task, { ...task, completedAt: "2026-01-01" }] },
      "/b/demo": { draft: {}, cards: [{ ...task, at: "2024-12-01" }] } },
  };
  const queue = attention(data, Date.parse("2026-01-01"));
  assert.deepEqual(queue.reviews.map(c => c.id), ["visible"]);
  assert.deepEqual(queue.tasks.map(c => [c.project, c.blocked]), [["/b/demo", true], ["/a/demo", false]]);
});

import { userTakeaways } from "../insights.js";
test("local quotes skip commands and questions, keeping the original user position", () => {
  assert.deepEqual(userTakeaways([
    { role: "user", text: "<command-name>请记住这段内容</command-name>" },
    { role: "user", text: "我希望如何做呢？" },
    { role: "user", position: 28, text: "&#x20;请记住以后都使用中文。" },
  ]), [{ kind: "规则", text: "请记住以后都使用中文。", position: 28 }]);
});
test("review previews keep unapproved follow-ups out of confirmed tasks", () => {
  const queue = attention({ recaps: { "/a": { cards: [], draft: { proposals: [
    { category: "followup", title: "复测" }, { category: "followup", title: "发布" },
  ] } } } });
  assert.equal(queue.tasks.length, 0);
  assert.deepEqual(queue.drafts[0].sample, [{ category: "followup", count: 2, title: "复测" }]);
});

import { ask } from "../insights.js";
function streamFixture(chunks, efforts) {
  return {prepareCall:async(options,signal,choose)=>{
    assert.equal(options.maxTokens,8000);
    const config=choose({reasoningEffort:"high"},{reasoning:{efforts}});
    assert.equal(config.reasoningEffort,efforts.some(e=>e.id==="off")?"off":"high");
    return {config,async *stream(){yield* chunks;}};
  }};
}
test("structured requests disable optional reasoning only when supported",async()=>{
  for (const efforts of [[{id:"off"}],[{id:"high"}]]) {
    const runtime=streamFixture([{type:"text-delta",text:"{}"},{type:"finish",reason:{kind:"stop"}}],efforts);
    assert.equal(await ask(runtime,{},"test",{},new AbortController().signal),"{}");
  }
});
for (const [kind,pattern] of [["max-tokens",/上限/],["error",/HTTP 429/],["aborted",/中止/],["stop",/未返回正文/],["incomplete",/提前结束/]]) {
  test("model failure diagnostics "+kind,async()=>{
    const chunks=kind==="incomplete"?[]:[{type:"finish",reason:{kind,error:{status:429,message:"private"}}}];
    await assert.rejects(ask(streamFixture(chunks,[]),{},"test",{},new AbortController().signal),
      e=>pattern.test(e.message) && !e.message.includes("private"));
  });
}
