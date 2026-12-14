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
      text:raw.slice(0,240), clipped:raw.length>240,
      kind:categories.find(([,pattern])=>pattern.test(key.slice(0,500)))?.[0] || "其他输入",
      position:m.position ?? i+1, at:m.at,
    });
  }
  return result;
}

export function instructionReport(rows, lookup, input) {
  const groups=new Map(), counts=new Map();
  const query=String(input.query||"").normalize("NFKC").trim().toLowerCase();
  let pending=0,failed=0,total=0,covered=0;
  for(const row of rows) {
    if((input.project!=null && input.project!==row.project)||(input.agent && input.agent!==row.source)) continue;
    const entry=lookup(row);
    if(entry.failed) { failed++; continue; }
    if(entry.pending) { pending++; continue; }
    covered++;
    for(const item of entry.inputs) {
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
  return {pending,failed,total,covered,offset,unique:list.length,items:list.slice(offset,offset+30),
    kinds:[...counts].sort((a,b)=>b[1]-a[1]),
    projects:[...new Set(rows.map(r=>r.project))].sort(),agents:[...new Set(rows.map(r=>r.source))].sort()};
}
