// Model-proposed relations are disposable evidence, never confirmed user rules.
import { z } from "zod";

const field = z.string().trim().min(2).max(80);
export const relation = z.object({
  entity: field, property: field, value: z.string().trim().min(1).max(240),
  aliases: z.array(field).max(5).default([]),
  keys: z.array(field).max(5).default([]),
  questions: z.array(field).max(3).optional(),
  position: z.number().int().nonnegative(),
  state: z.enum(["current", "past"]),
});
export const relationPrompt = '在同一 JSON 中增加 relations 数组（最多12项）。结合上下文识别可复用的实体属性、项目关联、明确的用户工作规则和变更。格式 {"entity":"具体对象","aliases":["用户称呼"],"property":"属性","keys":["属性别称"],"questions":["能用这条事实回答的自然问题"],"value":"原文中的连续值","position":1,"state":"current"}。questions 最多3个，每个问题需明确对象与属性，每个别名列表最多5项。对象别称和属性别称分开，包含用户查询时自然会用的简短叫法。仓库保留原文 owner/repo 或完整 URL。过时值用 past。只引用直接支持该关系的消息。不要把提问、建议、假设、演示、一次性要求或凭据提炼为事实。没有则返回 []。';

export const sensitive = /(?:password|secret|token|api[_ -]?key|密码|密钥)\s*[:=：]\s*\S+|\b(?:sk-|ghp_|github_pat_)[\w-]{12,}|BEGIN .*PRIVATE KEY/i;
export function supported(r, message) {
  return message && !sensitive.test(message.text) && !sensitive.test(JSON.stringify(r)) &&
    message.text.includes(r.value) && !/^(?:密码|密钥|口令|token|password|secret|api[_ -]?key)$/i.test(r.property);
}

const normalize = text => text.normalize("NFKC").toLowerCase().replace(/[\s？?。]/g, "");
const compact = text => normalize(text).replace(/^(?:请问|告诉我)?(?:我的)?/, "").replace(/(?:是什么|是哪个|在哪里|是多少|在哪|是什么呢|是啥|呢)$/, "");
function matches(query, r) {
  if (query.length >= 4 && r.questions?.some(q=>compact(q)===query)) return true;
  const subject = [r.entity,...r.aliases].map(normalize);
  const attrs = [r.property,...r.keys].map(normalize);
  return subject.some(s => attrs.some(a => query === s+a || query === s+"的"+a));
}
const repo = /^(?:https:\/\/github\.com\/|git@github\.com:)?([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/i;
function display(r) {
  const m = repo.exec(r.value);
  return m && (/github/i.test(r.property+" "+r.keys.join(" ")) || /github\.com/i.test(r.value))
    ? "https://github.com/"+m[1] : r.value;
}

// Narrow offline fallback for explicit repository coordinates in a publish report.
// Require a named subject and an unambiguous repository, not arbitrary path matches.
function publishedRepo(query, text) {
  const subject = query.match(/^(.+?)的?github(?:仓库)?(?:地址|链接|网址)?$/)?.[1];
  if (!subject || subject.length < 2 || !normalize(text).includes(subject)) return;
  const line = text.split(/[。！？\n]/).find(s => normalize(s).includes(subject) && /已.{0,24}(?:发布|推送|提交)/.test(s));
  if (!line || /假设|示例|如果|失败|未能|没有|取消|[?？]/.test(line)) return;
  const hits = [...line.replace(/[`*]/g,"").matchAll(/(?:github\s*[（(:：]\s*|github\.com[/:])([\w-]+\/[\w.-]+)/gi)];
  if (hits.length !== 1) return;
  return {entity:subject,property:"GitHub 仓库",keys:[],state:"current",value:hits[0][1]};
}

export function lookup(question) {
  const query = compact(question);
  const candidates = [];
  const pending = [];
  const echo = m => m.role === "user" && normalize(question).length >= 5 &&
    normalize(m.text).startsWith(normalize(question)) && /[?？]|什么|怎么|如何|哪里|哪个|多少|在哪/.test(question);
  function add(row, relations = []) {
    function save(m, index, r, model) {
      if (echo(m) || !supported(r,m)) return;
      const pos = Math.max(0,m.text.indexOf(r.value)-65);
      candidates.push({entity:r.entity,property:r.property,value:display(r),state:r.state,model,
        ref:{sessionId:row.id,position:m.position ?? index+1,project:row.project,title:row.title,
          source:row.source,role:m.role,at:m.at || row.at,text:m.text.slice(pos,pos+360),
          kind:m.role==="user"?"用户原文":"助手报告"}});
    }
    for (const r of relations) {
      const i = row.messages.findIndex((m,j)=>(m.position ?? j+1)===r.position);
      if (i>=0 && supported(r,row.messages[i]) && !echo(row.messages[i])) {
        const matched = matches(query,r);
        const key = JSON.stringify([normalize(r.entity),normalize(r.property)]);
        pending.push({matched,key,include:()=>save(row.messages[i],i,r,true)});
      }
    }
    if (!query.includes("github")) return;
    row.messages.forEach((m,i)=>{
      if (m.role!=="assistant" || !/github/i.test(m.text)) return;
      const r = publishedRepo(query,m.text);
      if (r) save(m,i,r,false);
    });
  }
  function answer() {
    // One model may know the user's alias while another only knows the canonical name.
    const keys = new Set(pending.filter(p=>p.matched).map(p=>p.key));
    for (const p of pending) if (keys.has(p.key)) p.include();
    const groups = new Map();
    const modeled = new Set(candidates.filter(c=>c.model).map(c=>c.ref.sessionId));
    for (const {ref,...item} of candidates.sort((a,b)=>(b.ref.at||"").localeCompare(a.ref.at||""))) {
      if (!item.model && modeled.has(ref.sessionId)) continue;
      const key = JSON.stringify([item.state,item.value]);
      if (!groups.has(key)) groups.set(key,{...item,refs:[]});
      const group=groups.get(key);
      group.model ||= item.model;
      if (!group.refs.some(r=>r.sessionId===ref.sessionId && r.position===ref.position)) group.refs.push(ref);
    }
    return [...groups.values()].sort((a,b)=>a.state.localeCompare(b.state));
  }
  return {echo,add,answer};
}

// Format explicitly labelled coordinates only. This does not decide which
// repository belongs to the user or whether an operation succeeded.
export function repositoryLinks(text) {
  const links=new Set();
  for (const match of text.matchAll(/(?:^|[^\w./@-])(?:https:\/\/github\.com\/|git@github\.com:|github\s*[（(:：]\s*[`*]*)([a-z0-9][a-z0-9-]{0,38}\/[\w.-]{1,100})(?=$|[\s`*）)，。；、])/gi)) {
    const name=match[1].replace(/\.git$/i,"");
    if (!name.endsWith(".") && !name.includes("..")) links.add("https://github.com/"+name);
  }
  return [...links];
}
