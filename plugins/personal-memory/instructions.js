import { z } from "zod";
import { ask } from "./insights.js";
import { maskedCopy } from "./distill.js";
import { sensitive } from "./relations.js";
import { createHash } from "node:crypto";

const categories = [
  ["继续执行", /^(?:好的?[，, ]*)?(?:继续(?:吧|执行|开发)?|下一步|开始吧|go ahead|continue|proceed)[。.!！ ]*$/i],
  ["限制与偏好", /不要|不允许|禁止|别再|以后都|默认使用|必须|do not|don't|always use/i],
  ["提交与发布", /合并|推送|提交代码|发布|部署|\b(commit|push|merge|deploy)\b/i],
  ["排查与修复", /修复|修一下|排查|报错|闪屏|失败|异常|打不开|\b(fix|debug|troubleshoot)\b/i],
  ["规划与设计", /规划|设计|方案|\b(plan|design)\b/i],
  ["优化体验", /优化|体验|流畅|丝滑|美化|配色|\b(optimize|improve)\b/i],
  ["测试与验证", /测试|验证|验收|\b(test|verify)\b/i],
  ["开发与修改", /开发|实现|修改|新增|加个|增加|改成|调整|重构|\b(implement|build|add|refactor|change)\b/i],
  ["整理与写作", /整理|提炼|总结|归纳|翻译|写一|文档|\b(summarize|write|translate)\b/i],
  ["查看与分析", /看一?下|看看|分析|检查|解释|怎么|如何|为什么|什么|[?？]|\b(check|review|analyze|explain)\b/i],
];

// This projection stays in memory. Never combine clipped text by its prefix.
export function userInputs(messages) {
  const result = [];
  for (const [i,m] of messages.entries()) {
    if (m.role !== "user") continue;
    const raw = m.text.trim();
    if (!raw || sensitive.test(raw) ||
      /(?:\bBearer\s+\S+|authorization:|\bAKIA[A-Z0-9]{16}|(?:password|token|api[_ -]?key|密码|密钥)["']?\s*[:=：])/i.test(raw) ||
      /^(?:<[^>]+>|# AGENTS\.md|\x60\x60\x60|> |This session is being continued|You are (?:Codex|Claude Code))/i.test(raw) ||
      /^(?:你好|谢谢|好的?|嗯|ok|hi|hello|thanks)[!！。,.， ]*$/i.test(raw)) continue;
    const key = raw.normalize("NFKC").replace(/\s+/gu," ");
    result.push({
      id:createHash("sha256").update(key).digest("hex"),
      sample:raw.length>640?raw.slice(0,420)+"…"+raw.slice(-219):raw,
      text:raw.slice(0,240), clipped:raw.length>240,
      kind:categories.find(([,pattern])=>pattern.test(key.slice(0,500)))?.[0] || "待分析",
      position:m.position ?? i+1, at:m.at,
    });
  }
  return result;
}

export function instructionReport(rows, lookup, input, labels={}) {
  const seen=new Set(), analyzed=new Set();
  const groups=new Map(), counts=new Map();
  const query=String(input.query||"").normalize("NFKC").trim().toLowerCase();
  let pending=0,failed=0,total=0,covered=0,updating=0,retained=0;
  for(const row of rows) {
    if((input.project!=null && input.project!==row.project)||(input.agent && input.agent!==row.source)) continue;
    const entry=lookup(row);
    if(entry.failed) {
      failed++;
      if(!entry.cached) continue;
      retained++;
    }
    if(entry.pending) {
      pending++;
      if(!entry.cached) continue;
      updating++;
    }
    covered++;
    for(const {sample,...item} of entry.inputs) {
      seen.add(item.id);
      const label=labels[item.id];
      if(label) {
        analyzed.add(item.id);
        item.kind=label.kind;
        item.intent=label.intent;
      }
      if(!item.text.normalize("NFKC").toLowerCase().includes(query)) continue;
      total++;
      counts.set(item.kind,(counts.get(item.kind)||0)+1);
      if(input.kind && input.kind!==item.kind) continue;
      let group=groups.get(item.id);
      if(!group) {
        group={...item, sessions:new Set(), hits:[]};
        groups.set(item.id,group);
      }
      group.sessions.add(row.id);
      group.hits.push({sessionId:row.id,source:row.source,project:row.project,
        position:item.position,at:item.at||row.at});
    }
  }
  const time=hit=>Date.parse(hit.at)||0;
  const list=[...groups.values()];
  for(const g of list) {
    g.hits.sort((a,b)=>time(b)-time(a));
    g.count=g.hits.length;
    g.sessions=g.sessions.size;
    g.hits=g.hits.slice(0,8);
  }
  list.sort((a,b)=>(input.recent?0:b.count-a.count)||time(b.hits[0])-time(a.hits[0]));
  const offset=Math.min(Math.max(0,Math.floor((Number(input.offset)||0)/30)*30),Math.max(0,Math.floor((list.length-1)/30)*30));
  return {updating,retained,hasAnalysis:Object.keys(labels).length>0,analyzed:analyzed.size,distinct:seen.size,pending,failed,total,covered,offset,unique:list.length,items:list.slice(offset,offset+30),
    kinds:[...counts].sort((a,b)=>b[1]-a[1]),
    projects:[...new Set(rows.map(r=>r.project))].sort(),agents:[...new Set(rows.map(r=>r.source))].sort()};
}

const kinds=[...categories.map(([name])=>name),"信息检索","内容创作","配置与安装","数据处理","沟通与确认","反馈与纠正","补充材料","提问与学习","上下文不足"];
export const classification=z.object({
  kind:z.enum(kinds),
  intent:z.string().trim().min(2).max(48).refine(s=>!sensitive.test(s)&&!/[\r\n]|\bBearer\s+|authorization:|\bAKIA[A-Z0-9]{16}/i.test(s)),
});
const prompt="分析用户给 AI 的每条输入。按真实意图选一个最贴切的类型，不按字面关键词机械归类。"+
  "特别区分请求、反馈、补充材料、确认和限制。使用动宾短语概括具体目的，不输出人名、路径、账号或原文。"+
  "确实无法判断时选上下文不足，并说明缺少什么信息。可选类型："+kinds.join("、")+
  '。只输出 JSON {"items":[{"n":1,"kind":"优化体验","intent":"减少页面切换时的闪烁"}]}，严格逐一对应输入编号。';

export const instructionBatchSize=16;
export async function classifyInputs(runtime,selection,batch,signal,onStage) {
  const inputs=batch.map(({text},i)=>({n:i+1,text}));
  const response=await ask(runtime,selection,prompt,maskedCopy({inputs}),signal,3200,onStage);
  let result;
  try { result=JSON.parse(response.trim().replace(/^```(?:json)?\s*|\s*```$/gi,"")); } catch { return {}; }
  if(!Array.isArray(result?.items)) return {};
  const labels={};
  for(const [i,item] of batch.entries()) {
    const matches=result.items.filter(v=>v?.n===i+1);
    if(matches.length!==1) continue;
    const parsed=classification.safeParse(matches[0]);
    if(parsed.success) labels[item.id]=parsed.data;
  }
  return labels;
}

export function instructionQueue(rows,lookup,labels,force) {
  const unique=new Map();
  let pending=0,failed=0;
  for(const row of rows) {
    const entry=lookup(row);
    if(entry.pending) {pending++;continue;}
    if(entry.failed) {failed++;continue;}
    for(const item of entry.inputs) if(!unique.has(item.id))
      unique.set(item.id,{id:item.id,text:item.sample||item.text});
  }
  if(pending) throw Error("正在统计全库指令，请稍后重试。");
  const queue=[...unique.values()].filter(item=>force||!labels[item.id]).sort((a,b)=>a.id.localeCompare(b.id));
  return {queue,failed};
}
