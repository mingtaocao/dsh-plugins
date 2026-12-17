import test from "node:test";
import assert from "node:assert/strict";
import {changePreference,confirmPreferences,guide,makeCard,preferencesSchema} from "../preferences.js";
import {groupPlan} from "../consolidate.js";

const fields={title:"先给结论",text:"先给结论，追问时再展开。",scope:"场景",when:"群聊",except:"用户要求详细说明时",duration:"长期",category:"沟通习惯",signal:"用户纠正"};
const row={sessionId:"codex:1",project:"/test/repo",summary:"验证",items:[{id:"1",refs:[10],kind:"偏好",basis:"用户陈述",keywords:[],title:"群聊",detail:"群聊简短"}]};
const plan=groupPlan([row]);
const make=(patch={})=>makeCard({...fields,...patch},plan.pending,[]);
const store=(...findings)=>({done:plan.pending.map(e=>e.key),findings});
const view=d=>groupPlan([row],d).findings;
function update(d,action,extra={},i=0) {
  const {id,revision}=d.findings[i];
  return changePreference(d,view(d),{id,revision,action,...extra});
}

test("single explicit long-term request, independent time and scope, no implicit global promotion",()=>{
  assert.equal(make({scope:"全局",signal:"明确声明"}).status,"待确认");
  assert.throws(()=>make({scope:"全局"}),/全局依据/);
  assert.throws(()=>make({signal:"重复行为"}),/同一会话/);
  assert.equal(make({duration:"阶段性",scope:"项目"}).duration,"阶段性");
  assert.equal(groupPlan([row],store()).pending.length,0);
  assert.equal(groupPlan([row],store(),true,true).pending.length,1);
});

test("only confirmed matching preferences exported without source, paths, temporary or disabled rules",()=>{
  let d=store(make(),make({scope:"项目",title:"项目限定"}),make({duration:"临时",title:"临时要求"}));
  assert.throws(()=>guide(view(d)),/暂无/);
  for(const i of [0,1,2]) d=update(d,"确认",{},i);
  assert.equal(guide(view(d),"/other","AGENTS.md").count,1);
  const doc=guide(view(d),row.project,"CLAUDE.md");
  assert.equal(doc.name,"CLAUDE.md");
  assert.equal(doc.count,2);
  assert.doesNotMatch(doc.text,/临时要求|codex:1|\/test\/|群聊简短/);
  d=update(d,"停用");
  assert.throws(()=>guide(view(d)),/暂无/);
  d=update(d,"恢复");
  assert.equal(d.findings[0].status,"待确认");
});

test("edits require reconfirmation, history survives reload, stale edits rejected",()=>{
  let d=update(store(make()),"确认");
  assert.throws(()=>update(d,"编辑",{revision:0,fields}),/版本/);
  assert.throws(()=>update(d,"编辑",{fields:{...fields,text:""}}),/检查/);
  d=update(d,"编辑",{fields:{...fields,text:"新版",status:"已确认"}});
  d=preferencesSchema.parse(JSON.parse(JSON.stringify(d)));
  assert.equal(d.findings[0].history.at(-1).text,fields.text);
  assert.equal(d.findings[0].status,"待确认");
  assert.equal(update(d,"删除").findings.length,0);
});

test("replacement requires explicit approval against current version and preserves old history",()=>{
  const old=update(store(make()),"确认").findings[0];
  const next=makeCard({...fields,title:"更新群聊要求",related:0},plan.pending,[old]);
  const d=store(old,next);
  assert.throws(()=>update(d,"确认",{},1),/核对/);
  const after=update(d,"确认",{replaceRevision:old.revision},1);
  assert.deepEqual(after.findings.map(f=>f.status),["已替代","已确认"]);
  assert.equal(guide(view(after)).count,1);
  assert.equal(groupPlan([{...row,items:[]}],after).findings.length,0);
});

test("audit uses only user excerpts, never reviews confirmed or edited cards, and verifies digest",async()=>{
  const {auditPlan}=await import("../preferences.js");
  const {transcriptDigest}=await import("../insights.js");
  const messages=[{position:9,role:"user",text:"这次只画手抄报"},{position:10,role:"assistant",text:"以后绘画都用 SVG"}];
  const read=async()=>({project:row.project,messages});
  const records={[row.sessionId]:{length:2,digest:transcriptDigest({messages}),project:row.project}};
  const d=update(store(make(),make()),"确认");
  const result=await auditPlan(view(d),[{id:row.sessionId}],records,read,new AbortController().signal);
  assert.equal(result.ids.length,1);
  assert.deepEqual(result.items[0].quotes,["这次只画手抄报"]);
  assert.doesNotMatch(JSON.stringify(result.items),/codex:1|test\/repo|以后绘画/);
  messages[0].text="变了";
  await assert.rejects(auditPlan(view(d),[{id:row.sessionId}],records,read,new AbortController().signal),/更新/);
});

test("Skill audit narrows temporary requirements, never grants confirmation or expands project scope",async()=>{
  const {auditPreferences}=await import("../preferences.js");
  const d=store(make({scope:"项目"}));
  const check={...fields,n:0,scope:"全局",verdict:"仅本次",reason:"本次任务",status:"已确认"};
  const llm={prepareCall:async()=>({async *stream({messages}){
    assert.match(messages[0].content[0].text,/用户原话复核/);
    yield {type:"text-delta",text:JSON.stringify({checks:[check]})};
    yield {type:"finish"};
  }})};
  const result=await auditPreferences(d,{ids:[d.findings[0].id],items:[{quotes:["这次"],hasProject:true,scope:"项目"}]},llm,{},new AbortController().signal);
  assert.equal(result.findings[0].scope,"项目");
  assert.equal(result.findings[0].duration,"临时");
  assert.equal(result.findings[0].status,"待确认");
  assert.equal(result.findings[0].history[0].duration,"长期");
});

test("batch confirmation preserves replacement history and rejects conflicting or unreviewed candidates",()=>{
  const old=update(store(make()),"确认").findings[0];
  const a=makeCard({...fields,title:"替代规则",related:0},plan.pending,[old]);
  const b=makeCard({...fields,title:"另一替代",related:0},plan.pending,[old]);
  const c=make({title:"独立规则"});
  const d=store(old,a,b,c);
  const arg=f=>({id:f.id,revision:f.revision,replaceRevision:f.related?old.revision:undefined});
  assert.throws(()=>confirmPreferences(d,view(d),[arg(a),arg(b)]),/同一规则/);
  assert.throws(()=>confirmPreferences(d,view(d),[arg(a),{...arg(c),revision:98}]),/版本/);
  assert.throws(()=>confirmPreferences(d,view(d),[arg(c),arg(c)]),/条目/);
  assert.throws(()=>confirmPreferences(d,view(d),[{...arg(a),replaceRevision:99}]),/核对/);
  const result=confirmPreferences(d,view(d),[arg(a),arg(c)]);
  assert.deepEqual(result.findings.map(f=>f.status),["已替代","已确认","待确认","已确认"]);
  assert.equal(result.findings[0].history.at(-1).status,"已确认");
  assert.equal(d.findings[1].status,"待确认");
  const invalid={...c,audit:{verdict:"证据不足",reason:"缺少依据",at:c.at}};
  const bad=store(a,invalid);
  assert.throws(()=>confirmPreferences(bad,view(bad),[{...arg(a),replaceRevision:undefined},arg(invalid)]),/核实/);
});
