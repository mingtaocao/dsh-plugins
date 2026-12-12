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
