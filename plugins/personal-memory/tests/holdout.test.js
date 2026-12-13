import test from "node:test";
import assert from "node:assert/strict";
import {corpus,cases,suiteId,trial} from "./holdout.js";
import {readFileSync} from "node:fs";

test("frozen evaluation uses every original held-out question and resolvable grade anchors",()=>{
  const spec=readFileSync(new URL("QUESTIONS.md",import.meta.url),"utf8");
  const questions=spec.split("\n").filter(l=>l.startsWith("| ")).slice(2)
    .flatMap(l=>l.split("|")[3].trim().split("／"));
  assert.deepEqual(questions,cases.map(row=>row[0]));
  assert.equal(suiteId,"d2a251027dc3ed3cf04c0b092f5846ec3ae4910290cd52c939d9b04b664174cd");
  const ids=corpus.flatMap(r=>r.messages.map(m=>r.id.split(":")[1]+":"+m.position));
  for(const [,labels] of cases) for(const k of labels.split(/[ |]/)) assert.ok(ids.includes(k),k);
});
test("holdout runs through production QA without model access to labels, paths, or live data",async()=>{
  const messages=corpus.flatMap(r=>r.messages.map(m=>m.text));
  for(const [i,[query]] of cases.entries()) {
    const run=await trial(i,()=>({provider:"test",model:"mock"}),()=>({
      prepareCall:async()=>({async *stream(req){
        const p=JSON.parse(req.messages[1].content[0].text);
        assert.equal(query,p.query);
        assert.deepEqual(Object.keys(p),p.evidence?["query","evidence"]:["query"]);
        for(const e of p.evidence||[]) {
          assert.ok(messages.includes(e.text));
          assert.equal(e.project,undefined);
        }
        yield {type:"text-delta",text:JSON.stringify(p.evidence?{items:[],gap:"无依据"}:{groups:[["文章","随笔"]]})};
        yield {type:"finish"};
      }})
    }),new AbortController().signal);
    assert.equal(run.error,undefined);
    assert.equal(run.calls,2);
    assert.equal(run.gap,"缺少可靠依据。");
  }
});

// Reuse frozen planning decisions only. This is a recall regression, not a
// substitute for another scored end-to-end run with fresh model responses.
const measurements=readFileSync(new URL("holdout-2.3.jsonl",import.meta.url),"utf8").trim().split("\n").map(JSON.parse);
test("both offline replays reach the expected evidence including early clarifications",async()=>{
  assert.equal(new Set(measurements.map(r=>r.round+"-"+r.index)).size,24);
  for(const record of measurements){
    const replay=await trial(record.index-1,()=>({provider:"test",model:"mock"}),()=>({
      prepareCall:async()=>({async *stream(req){
        const p=JSON.parse(req.messages[1].content[0].text);
        const plan=record.rounds.length?{groups:record.rounds[0].groups}:{clarify:record.gap};
        yield {type:"text-delta",text:JSON.stringify(p.evidence?{items:[]}:plan)};
        yield {type:"finish"};
      }})
    }),new AbortController().signal);
    assert.equal(replay.error,undefined);
    assert.equal(replay.query,record.query);
    assert.equal(replay.retrieved,true,`round ${record.round} question ${record.index}`);
  }
});
