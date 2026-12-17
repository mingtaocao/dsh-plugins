import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { extract, buildKnowledge, questionMatcher, citedAnswer } from "../knowledge.js";

const now = Date.parse("2026-06-30T12:00:00Z");
const date = n => new Date(now - n * 86400000).toISOString();
function session(id, lines, days = 0, project = "/work") {
  const at = date(days);
  const row = { id, title:"你好", project, at, source:id.split(":")[0],
    messages:lines.map((m,i) => typeof m==="string" ? {role:"user",text:m,at,position:i+10} : m) };
  return { ...row, outline:extract(row) };
}
const reply = text => ({role:"assistant",text,at:date(0)});
const knowledge = (rows,data={},span=7,offset=0,term="") => buildKnowledge(rows,data,now,span,offset,term);
test("meaningful titles skip greeting, command markup and credentials", () => {
  const r=session("codex:1",["你好","<command-name>/clear</command-name>","API_KEY=example","更新 DSH 插件"]);
  assert.equal(r.outline.title,"更新 DSH 插件");
  assert.deepEqual(r.outline.events.map(e=>e.position),[13]);
});
test("separate question, proposal, failure, method, assistant report and user acceptance", () => {
  const r=session("dsh:1",["DSH 插件怎么更新？",reply("建议先备份"),"更新失败了","先更新代码，再重启服务",reply("已完成更新"),"现在可以了"]);
  assert.deepEqual(r.outline.events.map(e=>e.kind),["问题","助手建议","失败反馈","做法","助手报告进展","用户确认"]);
});
for (const t of ["如果测试通过就发布","测试通过了吗？","并没有验证通过","未通过测试","不是已经解决了","假设已完成","请确认是否已完成","没有通过验收","还未解决","尚未完成","不要说已经完成"]) {
  test("not user acceptance: "+t,()=>assert.notEqual(session("dsh:1",[t]).outline.events[0].kind,"用户确认"));
}
test("later failures reopen the same object and action, other projects stay separate",()=>{
  const a=session("dsh:a",["个人记忆更新失败了"],4);
  const b=session("codex:b",["personal-memory 更新已经完成"],3);
  const c=session("codex:c",["个人记忆更新又失败了"],2);
  const d=session("codex:d",["个人记忆更新已经完成"],1,"/other");
  assert.equal(knowledge([a,b]).histories[0].status,"用户反馈已解决");
  const k=knowledge([a,b,c,d]);
  assert.equal(k.histories.length,2);
  assert.equal(k.histories.find(x=>x.project==="/work").status,"再次出现");
  assert.equal(k.report.followups.length,1);
  const e=session("dsh:e",["个人记忆更新先不做了"]);
  assert.equal(knowledge([a,b,c,e]).histories[0].status,"已搁置");
  assert.equal(knowledge([a,b,c,e]).report.followups.length,0);
});
test("a short success must not close the previous object's ticket on a context change",()=>{
  const k=knowledge([session("dsh:1",["个人记忆更新失败了","请处理博客发布","测试通过"])]);
  assert.equal(k.histories.find(h=>h.name.includes("个人记忆")).status,"最近反馈失败");
});
test("user follow-ups are preserved without an identifiable work object, ideas are separate",()=>{
  const k=knowledge([session("dsh:1",["下一步要对照两版说明","我想做一个归档工具",reply("建议明天再试")])]);
  assert.equal(k.report.followups.length,1);
  assert.equal(k.report.ideas.length,1);
});
test("topic aliases cross agents and directories but unrelated subjects do not merge",()=>{
  const a=session("dsh:a",["整理 Obsidian 笔记"],10);
  const b=session("codex:b",["整理黑曜石笔记"],0,"/b");
  const c=session("codex:c",["更新 DSH 插件"]);
  const k=knowledge([a,b,c],{},7,0,"Obsidian，黑曜石");
  assert.equal(k.topics[0].count,2);
  assert.equal(k.topics.find(t=>t.name==="个人知识管理").sources.length,2);
  assert.deepEqual(k.report.trends.find(t=>t.name==="个人知识管理"),{name:"个人知识管理",count:1,before:1});
});
test("automation requires distinct sessions, not turns, suggestions or cancellations",()=>{
  const a=session("dsh:a",["提交代码到 GitHub","提交代码到 GitHub"]);
  const b=session("codex:b",["push code"]);
  const c=session("dsh:c",["提交代码先不做了",reply("提交代码")]);
  assert.equal(knowledge([a,c]).routines.length,0);
  assert.equal(knowledge([a,b]).routines[0].count,2);
});
test("confirmed evidence and ignored items leave the queue, feedback outranks ideas",()=>{
  const a=session("dsh:a",["我想做一个工具","我习惯先检查测试","已经解决了"]);
  const k=knowledge([a]);
  assert.equal(k.candidates[0].kind,"用户确认");
  assert.deepEqual(knowledge([a],{dismissed:[k.candidates[0].key],memory:{cards:[{evidence:[{sessionId:a.id,position:11}]}]}}).candidates.map(e=>e.kind),["想法"]);
});
test("rolling periods use actual message time, preserve private scope and handle empty periods",()=>{
  const r=session("dsh:a",[{role:"user",text:"决定使用 Vue",at:date(0)}],35);
  const d={memory:{cards:[{title:"不公开",scope:"",at:date(0),evidence:[]}]},recaps:{p:{cards:[{title:"交付",category:"progress",at:date(0)}]}}};
  for(const span of [1,7,30,90,180,365]) {
    const rep=knowledge([r],d,span).report;
    assert.equal(rep.outcomes.length,1);
    assert.deepEqual(rep.achievements.map(e=>e.title),["交付"]);
    assert.equal(knowledge([r],d,span,1).report.sessions,0);
  }
  assert.throws(()=>knowledge([],{},-1),/超出/);
});
test("bounded evidence exposes truncation",()=>{
  const r=session("dsh:a",Array(55).fill("更新 DSH 插件"));
  assert.equal(knowledge([r]).omitted,7);
  assert.equal(r.outline.events[0].position,17);
});
test("history QA retrieves paired evidence across sources, abstains and rejects invented citations",()=>{
  const a=session("dsh:a",["更新 DSH 插件",reply("已完成 DSH 插件更新")]);
  const b=session("codex:b",["上次 DSH 插件更新已经解决了"]);
  const m=questionMatcher("上次 DSH 插件怎么更新的？");m.add(a);m.add(b);
  const {refs,count,lead}=m.answer();
  assert.equal(count,2);assert.equal(refs.length,3);assert.equal(refs[lead].kind,"用户确认");
  const absent=questionMatcher("怎么安装 Redis？");absent.add(a);assert.equal(absent.answer().lead,-1);
  assert.throws(()=>citedAnswer('{"items":[{"text":"猜测","refs":[4]}]}',refs),/出处/);
  assert.throws(()=>citedAnswer('{"items":[{"text":"猜测","refs":[]}]}',refs),/出处/);
  assert.throws(()=>questionMatcher(" "),/请输入/);
});
const source=readFileSync(new URL("../client.js",import.meta.url),"utf8");
let client;
vm.runInNewContext(source.replace("    const css = ","    return {template,reportNote,collaborationNote,workflowSteps}; const css = "),{
  window:{__ModuleLoader__:{load(mod){client=mod.factory(()=>({}));}}}
});
for(const type of ["SOP","检查清单","提示词","技术方案","Skill"]) test(type+" output uses only selected requirements and keeps citations",()=>{
  const entry={text:"先检查依赖，再运行测试",title:"更新",position:3,source:"codex",at:date(0),kind:"做法"};
  const md=client.template(type,{name:"更新",rows:[entry,{text:"未选择"}]},[entry]);
  assert.match(md,/检查依赖/);assert.match(md,/#3/);assert.doesNotMatch(md,/未选择/);
  if(type==="Skill") assert.match(md,/^---\nname: .+\ndescription: .+\n---/);
  if(type==="检查清单") assert.match(md,/- \[ \] 运行测试/);
});
test("Markdown report keeps source labels and separates unverified claims",()=>{
  const r=knowledge([session("codex:1",["更新 DSH 插件",reply("已经完成更新")])]).report;
  assert.match(client.reportNote(r),/助手报告的进展 · 未验收[\s\S]+已经完成更新.+Codex/);
});

test("weekly highlights omit complaints and speculative requests and label agent reports",()=>{
  const k=knowledge([session("codex:1",["你为什么忽略了上条信息？","如果能落实每一点，开始做吧",reply("已从 GitHub 拉取更新。")])]);
  assert.deepEqual(k.highlights.map(e=>e.kind),["助手报告进展"]);
  assert.equal(k.report.outcomes.length,0);
});
test("workflow guidance turns a short commit request into reviewable checks",()=>{
  const md=client.template("Skill",{name:"提交 · 版本管理"},[{kind:"请求",text:"先提交代码",at:date(0)}]);
  assert.match(md,/目标分支/);assert.match(md,/敏感内容/);assert.match(md,/仅在请求包含推送/);
});
test("collaboration note exports only selected fields with scope and no transcript excerpts",()=>{
  const md=client.collaborationNote([{title:"简洁",scope:"*",detail:"先写结论",evidence:[{excerpt:"敏感摘录"}]},
    {title:"验证",scope:"/app",detail:"运行测试"}]);
  assert.match(md,/简洁（全局）/);assert.match(md,/验证（\/app）/);assert.doesNotMatch(md,/敏感摘录/);
});
test("same sentence in two different projects can be dismissed independently",()=>{
  const rows=["/a","/b"].map((p,i)=>session("dsh:"+i,["以后都使用中文"],0,p));
  const k=knowledge(rows);
  assert.equal(k.candidates.length,2);
  assert.equal(knowledge(rows,{dismissed:[k.candidates[0].key]}).candidates.length,1);
});
test("archived evidence is not proposed again",()=>{
  const k=knowledge([session("dsh:1",["请记住默认使用中文"])],{memory:{cards:[],archived:[{evidence:[{sessionId:"dsh:1",position:10}]}]}});
  assert.equal(k.candidates.length,0);
});
test("same-day undated evidence cannot decide a cross-session outcome",()=>{
  const k=knowledge([session("dsh:a",["更新个人记忆失败了"]),session("codex:b",["更新个人记忆已完成"])]);
  assert.equal(k.histories[0].status,"时间待核对");
});
test("generic technology targets work outside the initial product categories",()=>{
  const k=knowledge([session("dsh:a",["Docker 安装失败了"],2),session("codex:b",["Docker 安装已完成"])]);
  assert.equal(k.histories[0].count,2);assert.equal(k.histories[0].status,"用户反馈已解决");
});
test("short feedback links to the last action within the same session",()=>{
  const k=knowledge([session("codex:1",["DSH 插件更新失败了",reply("建议重启"),"现在可以了"])]);
  assert.equal(k.histories[0].status,"用户反馈已解决");
  assert.equal(k.report.followups.length,0);
});
test("question matcher prefers actual reports over examples and never returns secret-bearing pairs",()=>{
  const m=questionMatcher("上次 DSH 插件怎么更新的？");
  m.add(session("codex:a",["更新 DSH 插件",reply("如果我是你，上次 DSH 插件更新只是举个例子。")]));
  m.add(session("dsh:b",["更新 DSH 插件",reply("已更新 DSH 插件。")]));
  m.add(session("dsh:c",["更新 DSH 插件",reply("密码=example")]));
  const a=m.answer();
  assert.equal(a.refs[a.lead].sessionId,"dsh:b");
  assert.doesNotMatch(JSON.stringify(a.refs),/example/);
});

function notePanel(picker) {
  const notifications=[];
  const react={
    useState:initial=>[initial,v=>notifications.push(v)], useRef:()=>({}), useEffect:()=>{},
    createElement:(tag,props,...children)=>({tag,props,children}),
  };
  let panel;
  vm.runInNewContext(source.replace("    const css = ","    return {Note}; const css = "),{
    window:{showSaveFilePicker:picker,__ModuleLoader__:{load(mod){panel=mod.factory(()=>react);}}}
  });
  const dialog=panel.Note({text:"# 测试回顾",name:"review.md",close(){}});
  const save=dialog.children.at(-1).children.find(c=>c?.children?.includes("另存到 Obsidian 库"));
  return {save:save.props.onClick,notifications};
}
test("Obsidian picker writes only the reviewed Markdown to a chosen empty file",async()=>{
  const events=[];
  const ui=notePanel(async ({suggestedName})=>({
    getFile:async()=>({size:0}),
    createWritable:async()=>({write:t=>events.push([suggestedName,t]),close:()=>events.push("closed")}),
  }));
  assert.equal(events.length,0);
  await ui.save();
  assert.deepEqual(events,[["review.md","# 测试回顾"],"closed"]);
});
test("unsupported picker, cancellation, write failure and existing files have safe outcomes",async()=>{
  for(const [picker,pattern] of [[undefined,/下载/],[async()=>{throw {name:"AbortError"};},/取消/],
    [async()=>({getFile:async()=>({size:12})}),/已有内容/],
    [async()=>{throw Error("permission");},/失败/]]) {
    const ui=notePanel(picker);
    await ui.save();
    assert.match(ui.notifications.at(-1),pattern);
  }
});
test("long-term report does not convert a bare question or suggestion into a task",()=>{
  const k=knowledge([session("codex:1",["个人记忆怎么更新？",reply("建议明天再试")])]);
  assert.deepEqual(k.report.followups,[]);
  assert.deepEqual(k.report.outcomes,[]);
});
test("different agents on the same project contribute evidence without allowing assistant acceptance",()=>{
  const k=knowledge([session("dsh:a",["更新个人记忆失败了"],2),
    session("codex:b",["更新个人记忆",reply("已经完成更新")])]);
  assert.equal(k.histories[0].count,2);
  assert.equal(k.report.claims.length,1);
  assert.notEqual(k.histories[0].status,"用户反馈已解决");
});

import { vectorRank } from "../knowledge.js";
test("sparse retrieval handles bilingual aliases and prefers focused evidence",()=>{
  const [exact,unrelated,long]=vectorRank("Obsidian 归档",["Obsidian 归档","安装 Python","Obsidian 归档以及很多无关的其他项目"]);
  assert.ok(exact>long && long>unrelated);
  assert.deepEqual(vectorRank("?",["", "Hello"]),[0,0]);
  const m=questionMatcher("Obsidian");
  m.add(session("codex:sample",["黑曜石笔记的整理方法"]));
  assert.equal(m.answer().count,1);
});

test("AI Skill export keeps ordered steps and excludes unverified status or advice",()=>{
  const report={kind:"进展",title:"助手声称已更新"};
  const a={kind:"步骤",title:"核对范围"},b={kind:"步骤",title:"检查结果"};
  assert.equal(client.workflowSteps([report]).length,0);
  assert.deepEqual([...client.workflowSteps([report,a,{kind:"建议"},b])],[a,b]);
});

import { transcriptDigest } from "../insights.js";
const repoQuery="我的文章的 github 地址是什么";
test("publication repository beats the echoed question, unrelated tools and plugin repos",()=>{
  const q=questionMatcher(repoQuery);
  q.add(session("codex:q",[repoQuery+" 你去问下这个问题"]));
  q.add(session("codex:p",[reply("插件已推送到 GitHub（example/plugin 的 main）")]));
  q.add(session("dsh:b",[reply("文章已发布并推送到 GitHub（`example/my-site` 的 `main`，提交 `1234567`）。")]));
  q.add(session("codex:a",[reply("文章已发布失败，未能推送到 GitHub（example/bad）。")]));
  const result=q.answer();
  assert.deepEqual(result.answers.map(a=>a.value),["https://github.com/example/my-site"]);
  assert.deepEqual(result.refs.map(r=>r.sessionId),["dsh:b"]);
});
test("an echo alone cannot answer a historical question or travel as adjacent context",()=>{
  const q=questionMatcher(repoQuery);
  q.add(session("codex:q",[repoQuery]));
  assert.equal(q.answer().lead,-1);
  q.add(session("dsh:a",[repoQuery,reply("尚未找到 GitHub 地址")]));
  assert.ok(q.answer().refs.every(r=>r.role!=="user"));
});
const fact=(value,state="current")=>({entity:"归档服务",aliases:["冷库"],property:"保存周期",keys:["保留时间"],value,position:10,state});
function addFacts(q,id,value,state,edit=false) {
  const r=session(id,["保存周期为"+value]);
  const digest=transcriptDigest(r);
  if(edit) r.messages[0].text+="，已撤回";
  q.add(r,{id,digest,relations:[fact(value,state)]});
}
test("aliases from models join cross-agent evidence and keep historical values separate",()=>{
  const q=questionMatcher("我的冷库的保留时间是多少？");
  addFacts(q,"codex:a","90天"); addFacts(q,"dsh:b","90天");
  addFacts(q,"claude-code:c","30天","past");
  const a=q.answer();
  assert.equal(a.conflicts,false);
  assert.deepEqual(a.answers.map(r=>[r.value,r.state,r.refs.length]),[["90天","current",2],["30天","past",1]]);
  assert.equal(a.count,3);
  addFacts(q,"dsh:d","180天");
  assert.equal(q.answer().conflicts,true);
});
test("edited sources, wrong subjects and credential-bearing messages cannot supply cached answers",()=>{
  const q=questionMatcher("冷库保留时间");
  addFacts(q,"codex:a","30天","current",true);
  addFacts(q,"codex:b","30天 密码=demo");
  assert.equal(q.answer().answers,undefined);
  const unrelated=questionMatcher("热库保留时间");
  addFacts(unrelated,"codex:c","30天");
  assert.equal(unrelated.answer().answers,undefined);
});

test("model-authored questions connect canonical facts even without matching aliases across agents",()=>{
  const q=questionMatcher("备份多久会被清除？");
  for(const id of ["codex:a","dsh:b"]) {
    const row=session(id,["归档周期90天"]);
    const relation={...fact("90天"),aliases:[],keys:[],questions:id==="codex:a"?["备份多久会被清除"]:[]};
    q.add(row,{id,digest:transcriptDigest(row),relations:[relation]});
  }
  const result=q.answer();
  assert.deepEqual(result.answers[0].refs,[1,2]);
  assert.equal(result.answers[0].value,"90天");
});

test("QA restores the reviewed answer after opening the save editor, without another request",()=>{
  let render,saved;
  const effects=[];
  const react={
    createElement:(tag,props,...children)=>({tag,props,children}),
    useState:v=>[v,()=>{}],useRef:v=>({current:v}),useEffect:f=>effects.push(f),
  };
  vm.runInNewContext(source.replace("    const css = ","    return AskHistory; const css = "),{
    window:{__ModuleLoader__:{load(mod){render=mod.factory(()=>react);}}}
  });
  const ref={sessionId:"dsh:x",position:10,source:"dsh",role:"assistant",text:"已执行"};
  const job={stage:"done",items:[{text:"检查结果",refs:[1]}],refs:[ref],calls:2,stats:[]};
  const returnAnswer={current:{job,query:"发布流程",project:"/a"}};
  const tree=render({projects:["/a"],returnAnswer,create:item=>{saved=item;}});
  effects.forEach(f=>f());
  assert.equal(returnAnswer.current,null);
  const all=node=>Array.isArray(node)?node.flatMap(all):node?.children?[node,...all(node.children)]:[];
  const nodes=all(tree);
  assert.ok(nodes.some(n=>n.children.includes("仅有助手报告，未独立核验")));
  nodes.find(n=>n.children.includes("核对后存为记忆")).props.onClick();
  assert.equal(saved.detail,"检查结果");
  assert.equal(saved.refs[0].position,10);
  assert.equal(returnAnswer.current.job,job);
  assert.equal(returnAnswer.current.project,"/a");
});

test("home shows one search before results and separates same-title conversations in handoffs and memory drafts",()=>{
  let api,saved;
  const react={createElement:(tag,props,...children)=>({tag,props,children}),useState:v=>[v,()=>{}],useRef:v=>({current:v}),useEffect:()=>{}};
  vm.runInNewContext(source.replace("    const css = ","    return {AskHistory,groupMatches,handoff}; const css = "),{
    window:{__ModuleLoader__:{load(mod){api=mod.factory(()=>react);}}}
  });
  const nodes=n=>Array.isArray(n)?n.flatMap(nodes):n?.children?[n,...nodes(n.children)]:[];
  const returnAnswer={current:null};
  const render=()=>nodes(api.AskHistory({returnAnswer,projects:[],create:item=>{saved=item;}}));
  const initial=render();
  assert.equal(initial.filter(n=>n.tag==="input").length,1);
  assert.deepEqual(initial.filter(n=>n.tag==="button").map(n=>n.children[0]),["搜索"]);
  const msg={title:"发布",source:"dsh",sessionId:"dsh:A",role:"user",text:"请发布",position:8};
  const local={count:0,exact:[],refs:[{...msg,text:"已发布",role:"assistant",position:143},{...msg,sessionId:"dsh:B",text:"其他记录"},msg]};
  const groups=api.groupMatches(local.refs);
  assert.equal(groups.length,2);
  const text=api.handoff("进度",groups[0]);
  assert.match(text,/#8 用户[\s\S]*#143 助手/);
  assert.doesNotMatch(text,/其他记录/);
  returnAnswer.current={query:"进度",local,focus:1};
  const tree=render();
  tree.find(n=>n.children.includes("存为记忆")).props.onClick();
  assert.equal(saved.ref.sessionId,"dsh:B");
  assert.equal(saved.detail,"其他记录");
  assert.equal(returnAnswer.current.local,local);
  assert.equal(returnAnswer.current.focus,1);
});

test("typeahead filters prior turns immediately without showing stale or unrelated text",()=>{
  let filter;
  vm.runInNewContext(source.replace("    const css = ","    return instantMatches; const css = "),{
    window:{__ModuleLoader__:{load(mod){filter=mod.factory(()=>({}));}}}
  });
  const row=(sessionId,text)=>({sessionId,turns:[{text}]});
  const cache=[{at:Date.now(),matches:[row("a","文件对比"),row("b","文件夹"),row("a","旧文件对比")]},
    {at:Date.now()-20000,matches:[row("c","文件对比")]}];
  assert.equal(filter(cache,"文件").matches.length,2);
  assert.equal(filter(cache,"文件对").matches.length,1);
  assert.equal(filter(cache,"文件对比").matches[0].turns[0].text,"文件对比");
  assert.equal(filter(cache,"文章"),null);
});

test("instant matches can promote a previously collapsed exchange without mixing turns",()=>{
  let filter;
  vm.runInNewContext(source.replace("    const css = ","    return instantMatches; const css = "),{
    window:{__ModuleLoader__:{load(mod){filter=mod.factory(()=>({}));}}}
  });
  const matches=[{sessionId:"a",position:1,turns:[{text:"修复插件"}],more:[
    {position:4,turns:[{text:"插件怎么了"},{text:"已经发布"}]}
  ]}];
  const cache=[{at:Date.now(),matches}];
  assert.equal(filter(cache,"发布 插件").matches[0].position,4);
  assert.equal(filter(cache,"发布 修复"),null);
});

test("dashboard separates current keywords, recurring work, cross-project overlap and individual outcomes",()=>{
  let stats;
  vm.runInNewContext(source.replace("    const css = ","    return boardStats; const css = "),{
    window:{__ModuleLoader__:{load(mod){stats=mod.factory(()=>({}));}}}
  });
  const now=Date.parse("2026-12-13T09:00:00Z");
  const row=(sessionId,project,days,word,action,basis="助手报告")=>{
    const at=new Date(now-days*86400000).toISOString();
    return {sessionId,project,at,summary:word,items:[{kind:"成果",basis,keywords:[word,word],action,at}]};
  };
  const first=row("codex:1","/a/test",0,"ＤＳＨ","检查搜索结果");
  first.items.push({...first.items[0],kind:"决策"});
  const second=row("claude:1","/b/test",1,"dsh","开发时间线");
  const old=row("codex:2","/a/test",9,"dsh","检查搜索结果");
  const sameDay=row("codex:3","",1,"other","开发时间线");
  const uncertain=row("codex:4","",2,"other","开发时间线","待核实");
  const other=row("claude:2","/b/test",1,"检索","核对检索结果");
  other.items[0].groupAction="检查搜索结果";
  other.items[0].groupTopic="DSH";
  const merged=stats([first,other],now);
  assert.equal(merged.repeated[0].all.size,2);
  assert.equal(merged.hot[0].week.size,2);
  other.items[0].groupAction=null;
  assert.equal(stats([first,other],now).repeated.length,0);
  const result=stats([first,second,old,sameDay,uncertain],now);
  assert.equal(result.hot.find(g=>g.key==="dsh").week.size,2);
  assert.equal(result.repeated.length,1);
  assert.equal(result.repeated[0].word,"检查搜索结果");
  assert.equal(result.repeated[0].days.size,2);
  assert.equal(result.common.length,1);
  assert.equal(result.common[0].projects.size,2);
  assert.equal(result.achievements.length,5);
  assert.equal(result.counts["成果"],5);
  assert.equal(result.sessions.at(-1).sessionId,"codex:2");
  assert.equal(stats([first],now).hot.length,0);
  assert.equal(stats([first,old],now).common.length,0);
});

test("session tags count unique sessions and dates without guessing labels for older summaries",()=>{
  let stats;
  vm.runInNewContext(source.replace("    const css = ","    return tagStats; const css = "),{
    window:{__ModuleLoader__:{load(mod){stats=mod.factory(()=>({}));}}}
  });
  const first={sessionId:"a",at:"2026-12-11",tags:[{name:"个人记忆"},{name:"检索"},{name:"开发"}]};
  const next={sessionId:"b",at:"2026-12-11",tags:[{name:"个人记忆"},{name:"博客"},{name:"开发"}]};
  const rows=[first,next,{sessionId:"c",at:"2026-12-01"}];
  const groups=stats(rows);
  assert.equal(groups.length,5);
  assert.equal(groups.find(t=>t.word==="个人记忆").all.size,2);
  assert.equal(groups.find(t=>t.word==="开发").days.size,1);
  assert.ok(groups.find(t=>t.word==="未归类").all.has("c"));
});

test("board chart counts use distinct sessions, days and project paths",()=>{
  let build;
  vm.runInNewContext(source.replace("    const css = ","    return {boardStats,chartRows}; const css = "),{
    window:{__ModuleLoader__:{load(mod){build=mod.factory(()=>({}));}}}
  });
  const now=Date.parse("2026-12-14T10:00:00Z");
  const rows=[0,0,1,2,3,10].map((days,i)=>{
    const at=new Date(now-days*86400000).toISOString();
    const items=[{at,keywords:["缓存","缓存"],action:"检查缓存"}];
    if(i!==1&&i!==5) items.push({at,keywords:["缓存"],action:"检查索引"});
    return {sessionId:String(i),project:i%2?"/b/app":"/a/app",at,summary:"测试",items};
  });
  const stats=build.boardStats(rows,now);
  const [hot,repeated,common,projects]=build.chartRows(stats,stats.projects);
  assert.equal(hot.rows[0].count,5);
  assert.equal(repeated.rows[0].count,5);
  assert.equal(repeated.rows[0].extra,"6 个会话");
  assert.equal(common.rows[0].count,2);
  assert.deepEqual(Array.from(common.rows[0].paths).sort(),["/a/app","/b/app"]);
  assert.equal(projects.rows.length,2);
  assert.equal(projects.rows[0].count,3);
});

test("the new conversation library name matches its earlier name without conflating HTML Library",()=>{
  const [previous,unrelated]=vectorRank("会话知识库",["个人记忆","安装 Python"]);
  assert.ok(previous>unrelated);
  const target=text=>session("dsh:test",[text+"更新失败了"]).outline.events[0].target;
  assert.equal(target("拾忆插件"),target("个人记忆"));
  assert.equal(target("Recollect"),target("会话知识库"));
  assert.equal(target("会话知识库插件"),target("个人记忆"));
  assert.notEqual(target("会话知识库插件"),target("知识库插件"));
});

test("tag atlas uses distinct sessions, local calendar windows, aliases and co-occurrence",()=>{
  let api;
  vm.runInNewContext(source.replace("    const css = ","    return {atlasData,tagLinks,tagTiles}; const css = "),{
    window:{__ModuleLoader__:{load(mod){api=mod.factory(()=>({}));}}}
  });
  const now=new Date(2026,2,13,18).getTime();
  const rows=[0,1,6,7,27,28,-1,null].map((age,i)=>({
    sessionId:String(i),at:age===null?"":new Date(2026,2,13-age,9).toISOString(),
    tags:[{name:"Ａ",aliases:["关键词"]},{name:"a"},...(i<2?[{name:"B"}]:[])]
  }));
  const {tags,rising,added}=api.atlasData(rows,28,now);
  const [a,b]=tags;
  assert.equal(tags.length,2);
  assert.equal(a.all.size,5);
  assert.ok(a.aliases.has("关键词"));
  assert.deepEqual(Array.from(a.cells,c=>c.size),[1,0,0,0,0,2,2]);
  assert.equal(rising[0].delta,2);
  assert.equal(added[0],b);
  assert.deepEqual([...api.tagLinks(tags,a)[0].all],["0","1"]);
  assert.equal(api.atlasData(rows,7,now).tags[0].all.size,3);
  const all=api.atlasData(rows,0,now).tags[0];
  assert.equal(all.all.size,8);
  assert.equal(all.cells.reduce((n,c)=>n+c.size,0),6);
  const tiles=api.tagTiles(tags);
  assert.equal(tiles.length,2);
  assert.ok(Math.abs(tiles[0].w*tiles[0].hgt-10000*5/7)<1e-6);
  assert.equal(api.atlasData([],28,now).tags.length,0);
});

test("preference list selects only eligible filtered cards and submits one batch without refresh",async()=>{
  let render, cursor=0, data, delta, refreshes=0;
  const states=[],requests=[];
  const react={
    createElement:(tag,props,...children)=>({tag,props,children}),
    useState:initial=>{
      const i=cursor++;
      if(!(i in states)) states[i]=initial;
      return [states[i],next=>{states[i]=typeof next==="function"?next(states[i]):next;}];
    },
    Fragment:"fragment"
  };
  const card=(id,category="沟通习惯")=>({id,title:id,category,status:"待确认",duration:"长期",scope:"场景",
    text:"规则",when:"开发",except:"无",signal:"明确声明",revision:0,refs:[{sessionId:"codex:1"}],history:[]});
  data={findings:[card("A"),card("B","工作习惯"),{...card("C"),audit:{verdict:"证据不足"}},{...card("D"),status:"已确认"}]};
  vm.runInNewContext(source.replace("    const css = ","    return Preferences; const css = "),{
    URL,document:{baseURI:"http://localhost/"},window:{__ModuleLoader__:{load(mod){render=mod.factory(()=>react);}}},
    fetch:async(_url,options)=>{
      const request=JSON.parse(options.body);
      requests.push(request);
      return {ok:true,json:async()=>({ok:true,value:{changed:[{id:"A",status:"已确认",revision:1}],removed:[]}})};
    }
  });
  const nodes=n=>Array.isArray(n)?n.flatMap(nodes):n?.children?[n,...nodes(n.children)]:[];
  const view=()=>{cursor=0;return nodes(render({data,refresh:()=>{refreshes++;},applyPreferenceChanges:r=>{delta=r;data={findings:data.findings.map(f=>r.changed.some(c=>c.id===f.id)?{...f,...r.changed.find(c=>c.id===f.id)}:f)};}}));};
  let tree=view();
  assert.equal(tree.filter(n=>n.tag==="input"&&n.props.type==="checkbox").length,3);
  tree.find(n=>n.tag==="select"&&n.props["aria-label"]==="类别").props.onChange({target:{value:"沟通习惯"}});
  tree=view();
  tree.find(n=>n.tag==="input"&&n.props.type==="checkbox"&&!n.props["aria-label"]).props.onChange({target:{checked:true}});
  tree=view();
  assert.equal(tree.find(n=>n.tag==="button"&&n.children.includes("批量确认")).props.disabled,false);
  tree.find(n=>n.tag==="button"&&n.children.includes("批量确认")).props.onClick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(requests,[{op:"preference-confirm-batch",items:[{id:"A",revision:0}]}]);
  assert.equal(delta.changed[0].status,"已确认");
  assert.equal(refreshes,0);
  assert.equal(view().some(n=>n.props?.["aria-label"]==="选择 A"),false);
});
