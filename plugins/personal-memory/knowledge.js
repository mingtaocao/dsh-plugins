// Derived, disposable evidence. No model calls or changes to confirmed memory.
import { sensitive as secret, lookup } from "./relations.js";
import { digestOf, transcriptDigest } from "./insights.js";
import { technologies } from "./profile.js";

const subjects = [
  ["个人知识管理", /obsidian|黑曜石|知识库|知识管理|第二大脑|个人记忆|personal-memory|有道(?:云)?笔记|双链笔记/i],
  ["DSH 插件开发", /dsh[- ]|deepseek harness|(?:安装|更新|开发).{0,10}dsh|插件.{0,8}(?:宿主|侧栏)|personal-memory/i],
  ["博客与发布", /vitepress|hexo|博客|发布文章|写文章|静态站点/i],
  ["自动化与 Skill", /自动化|playwright|computer use|\bskills?\b|工作流|自动整理/i],
  ["任务管理", /待办|任务管理|看板|四象限|task-manager|todoist/i],
  ["版本管理", /github|gitlab|\bgit\b|提交代码|推送代码|push code|拉取代码/i],
  ["界面与体验", /交互设计|用户体验|界面设计|页面布局|页面样式|视觉验收|产品设计/],
];
const actions = [
  ["更新", /更新|升级|拉取|同步代码|git pull|update/i],
  ["安装", /安装|装上|install/i],
  ["提交", /提交代码|提交到|推送|git push|push code|commit/i],
  ["发布", /发布|上线|部署|deploy/i],
  ["整理", /整理|归档|提炼|汇总/],
  ["测试", /测试|验收|复测|test\b/i],
  ["修复", /修复|解决|失败|报错|错误|异常|白屏|不成功|无法|打不开|fix\b/i],
  ["导出", /导出|下载|export/i],
];
const clean = text => text.replace(/&#x20;|&#32;|&nbsp;|\\\n/gi, " ").replace(/[*#\x60]/g, "")
  .replace(/\s+/g, " ").trim();
const ignore = /^(?:你好呀?|您好|在吗|谢谢|好的?|嗯|继续|可以|ok|hello|hi|greeting|test)[ !！。.?？,，]*$|^<(?:command-|system-|local-command|environment_context|turn_aborted)|^\/\w+$|^# AGENTS\.md/i;
const question = /[?？]|怎么|为什么|如何|能否|是否|有没有|能不能|可不可以|what |why |how /i;
const conditional = /如果|假如|比如|例如|假设|希望|计划|准备|打算|待验证|预计|可能|请先|需要先|一旦|等到|应该|尚待|^\s*(请|帮我|建议)|\b(if|would|should|could)\b/i;
const failure = /仍然失败|还没解决|没解决|未解决|没通过|不通过|没有通过|未通过|没成功|未成功|还是不行|又失败|仍然不行|不能用|失败了|未完成|还未|又报错|无法使用|仍有问题|not working|still fails/i;
const success = /(?:已经|终于|现在)(?:可以了|能用了|正常了|成功了|解决了|好了)|已(?:经)?(?:修复|解决|完成|上线|发布|通过|恢复正常)|(?:验证|测试|验收|复测)通过|解决了|成功了|问题消失|修好了|works now|tests passed/i;

function kindOf(t, user) {
  if (!user) {
    if (conditional.test(t) || question.test(t)) return "助手建议";
    if (failure.test(t)) return "助手报告受阻";
    return success.test(t) || /已(?:从.{1,30}拉取|推送|提交|加载|更新|安装|创建|保存|生成|导出|写入|部署|在.{1,22}加载)|已将.{1,35}(?:保存|提交|导出|发布)/.test(t) ? "助手报告进展" : "助手建议";
  }
  if (!question.test(t) && !conditional.test(t)) {
    if (/取消了|不用做了|先不.{0,12}了|决定放弃|不再继续|暂时搁置/.test(t)) return "已搁置";
    if (failure.test(t)) return "失败反馈";
    if (!/不(?:是|算)|没有|未能|并未|并非|并不|还没|没能|未曾|不要|未经|尚未|没验证/.test(t) && success.test(t)) return "用户确认";
  }
  if (/^>|^\w+ ERROR|^error:|^\[.*ERROR/i.test(t)) return "问题";
  if (/请记住|以后都|每次都|我习惯|一律|默认使用|我喜欢|我偏好|我希望.{0,26}(?:每次|回复|回答|尽量|简洁|默认)|还需要(?:更|再)?(?:简短|简洁)|always use|i prefer/i.test(t)) return "偏好";
  if (/不对|改成|纠正|不要再|说错|不是.{1,30}而是|instead of/i.test(t)) return "纠正";
  if (/我想做|我希望|我想要|有个想法|考虑一下|能不能做|要不要开发/.test(t)) return "想法";
  if (question.test(t)) return "问题";
  if (/下一步|稍后|后面再|记得要|待办[：:]|接下来要|还需要/.test(t)) return "跟进意向";
  if (/决定采用|决定使用|最终选择|就用|就按|确定使用|选择了/.test(t)) return "决定";
  if (/先.{1,65}(再|然后)|步骤|流程|解决办法|解决方案|修复方法|通过.{1,70}解决/.test(t)) return "做法";
  if (/报错|失败|出错|白屏|异常|打不开/.test(t)) return "问题";
  return "请求";
}

function tagsFor(text) {
  const tags = subjects.filter(([, re]) => re.test(text)).map(([name]) => name);
  for (const [name] of technologies([{ role: "user", text }])) tags.push(name);
  for (const id of text.match(/\b[a-z][a-z0-9]+(?:[-_][a-z0-9]+)+\b/ig) ?? [])
    if (id.length < 44) tags.push(id.toLowerCase());
  return [...new Set(tags)].slice(0, 8);
}
function targetOf(text) {
  const object = text.match(/personal-memory|dsh-html-library|dsh-json-diff|task-manager|dsh-gor-tasks|拾忆|recollect|会话知识库|个人记忆|知识库插件|任务管理插件|文件对比插件|obsidian|vitepress|dsh\s*插件|dsh-plugins|[a-z][a-z0-9_-]{2,}\s*插件/iu)?.[0];
  if (!object) {
    const named = text.match(/\b[a-z][a-z0-9]*(?:[-_][a-z0-9]+)+\b/i)?.[0];
    return named?.toLowerCase() || technologies([{role:"user",text}])[0]?.[0] || "";
  }
  const key = object.toLowerCase().replace(/\s/g, "");
  return ({ "personal-memory": "个人记忆", "会话知识库": "个人记忆", "拾忆": "个人记忆", "recollect": "个人记忆", "dsh-html-library": "知识库插件", "task-manager": "任务管理插件",
    "dsh-json-diff": "文件对比插件", "dsh-plugins": "dsh插件" })[key] ?? key;
}
const priority = { 用户确认: 10, 失败反馈: 9, 纠正: 8, 偏好: 8, 决定: 7, 做法: 7, 跟进意向: 6, 已搁置: 6,
  想法: 5, 问题: 4, 助手报告受阻: 3, 助手报告进展: 3, 请求: 2, 助手建议: 1 };
const score = e => priority[e.kind] ?? 0;

export function extract(row) {
  let context, headline = "", best = 0;
  const events = [];
  for (const [i, m] of row.messages.entries()) {
    const user = m.role === "user";
    if (ignore.test(m.text.trim()) || secret.test(m.text)) { if (user) context = null; continue; }
    const text = clean(m.text.slice(0, 1600));
    if (text.length < 2 || ignore.test(text) || (!user && !context)) continue;
    const sentence = text.split(/(?<=[。！？!?])\s*/u).find(s => s.length > 3 && !ignore.test(s)) || text;
    const kind = kindOf(sentence, user);
    const position = m.position ?? i + 1;
    const at = m.at || row.at || "";
    if (user) {
      let target = targetOf(text), tags = tagsFor(text);
      let action = actions.find(([, pattern]) => pattern.test(sentence))?.[0] || "";
      const feedback = ["用户确认", "失败反馈", "已搁置"].includes(kind);
      if (feedback && context && (target === context.target || (!target && text.length <= 22)) && (!tags.length || tags.some(t => context.tags.includes(t)))) {
        target ||= context.target;
        if (!tags.length) tags = context.tags;
        if (!action || ["修复", "测试"].includes(action)) action = context.action || action;
      }
      context = { tags, target, action, request: position };
      const quality = (target ? 5 : 0) + (action ? 2 : 0) + (tags.length ? 2 : 0) + (sentence.length >= 8 ? 1 : 0);
      if (!feedback && quality > best) {
        headline = sentence.replace(/^(请你|请帮我|麻烦你|帮我|你好)[，, ]*/u, "").slice(0, 52);
        best = quality;
      }
    }
    const event = { ...context, kind, role: m.role, position, ordinal:i, at, text: text.slice(0, 260) };
    events.push(event);
  }
  const title = secret.test(row.title || "") ? "" : clean(row.title || "");
  const weak = !title || ignore.test(title) || !events.length || /^(session-|<|[0-9a-f-]{25,})/i.test(title) || title.length > 55;
  return { title: (weak ? headline || events.find(e => e.role === "user")?.text || "未命名会话" : title).slice(0, 55),
    events: events.slice(-48), omitted: Math.max(0, events.length - 48) };
}

const byTime = (a,b) => b.at.localeCompare(a.at) || b.position - a.position;
const distinct = (list, key) => [...new Set(list.map(key).filter(Boolean))];
function group(list, keys) {
  const groups = new Map();
  for (const e of list) for (const key of keys(e)) {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  return [...groups];
}
function bundle(name, rows) {
  const sessions = distinct(rows, e => e.sessionId);
  return { name, count: sessions.length, sources: distinct(rows, e => e.source),
    projects: distinct(rows, e => e.project), latest: rows[0].at, rows };
}

export function cases(events) {
  const groups = group(events.filter(e => e.role === "user" && e.action && e.target),
    e => [JSON.stringify([e.project || e.sessionId, e.target, e.action])]);
  return groups.map(([, items]) => {
    const rows = items.slice().sort(byTime), last = rows[0];
    let status = ({ 用户确认: "用户反馈已解决", 已搁置: "已搁置", 失败反馈: "最近反馈失败", 跟进意向: "待核对" })[last.kind] || "待核对";
    const olderSuccess = rows.slice(1).some(e => e.kind === "用户确认");
    if (olderSuccess && ["问题", "失败反馈"].includes(last.kind)) status = "再次出现";
    if (!last.at || rows.some(e => e.sessionId !== last.sessionId && (!e.at || e.at === last.at))) status = "时间待核对";
    return { ...bundle(last.action + " · " + last.target, rows), status, project: last.project };
  });
}

export function buildKnowledge(sessions, data = {}, now = Date.now(), span = 7, offset = 0, keyword = "") {
  if (![1,7,30,90,180,365].includes(span) || !Number.isInteger(offset) || offset < 0 || offset > 365)
    throw Error("回顾时间超出范围。");
  const iso = n => new Date(now - n * 86400000).toISOString().slice(0,10);
  const start = iso((offset + 1) * span - 1), end = iso(offset * span);
  const inside = at => !!at && at.slice(0,10) >= start && at.slice(0,10) <= end;
  const events = sessions.flatMap(s => s.outline.events.map(e => ({ ...e, sessionId: s.id, source: s.source,
    title: s.outline.title, project: s.project, digest: s.digest }))).sort(byTime);
  const user = events.filter(e => e.role === "user");
  const topics = group(user, e => e.tags).map(([name, rows]) => bundle(name, rows))
    .sort((a,b) => b.sources.length - a.sources.length || b.count - a.count || b.latest.localeCompare(a.latest));
  if (keyword.trim()) {
    const terms = keyword.split(/[、,，|]/).map(t => t.trim().toLowerCase()).filter(Boolean);
    topics.unshift(bundleForQuery(terms, user));
  }
  const histories = cases(user);
  const routines = group(user.filter(e => e.action && !["已搁置","失败反馈","问题","用户确认","纠正"].includes(e.kind)),
    e => e.target || e.tags.length ? [e.action + " · " + (e.target || e.tags[0])] : [])
    .map(([name, rows]) => bundle(name, rows)).filter(t => t.count >= 2)
    .sort((a,b) => b.count - a.count);
  const hidden = new Set(data.dismissed ?? []);
  const known = new Set([...(data.memory?.cards ?? []), ...(data.memory?.archived ?? [])].flatMap(c => c.evidence.map(e => e.sessionId + "#" + e.position)));
  const candidates = group(user.filter(e => score(e) >= 5 && !known.has(e.sessionId + "#" + e.position)),
    e => [JSON.stringify([e.project, e.kind]) + ":" + e.text.toLowerCase().replace(/\s+/g, "")])
    .map(([, rows]) => {
      const e = rows[0], count = distinct(rows, r => r.sessionId).length;
      return { ...e, count, key: digestOf([e.project, e.kind, e.text]), rank: score(e) + Math.min(5, count - 1) };
    }).filter(e => !hidden.has(e.key)).sort((a,b) => b.rank - a.rank || byTime(a,b));
  const period = events.filter(e => inside(e.at));
  const achievements = [];
  for (const [project, recap] of Object.entries(data.recaps ?? {})) for (const c of recap.cards) {
    const at = c.completedAt || c.at;
    if (inside(at) && (c.completedAt || c.category === "progress" || c.category === "decision"))
      achievements.push({ title: c.title, project, at, kind: c.completedAt ? "已完成跟进" : c.category === "progress" ? "确认进展" : "确认决定", evidence: c.evidence });
  }
  for (const c of data.memory?.cards ?? []) if (c.scope && inside(c.at))
    achievements.push({ title: c.title, project: c.scope, at: c.at, kind: "已存记忆", evidence: c.evidence });
  const trends = topics.map(t => ({ name:t.name, count:distinct(t.rows.filter(e => inside(e.at)),e => e.sessionId).length,
    before:distinct(t.rows.filter(e => e.at.slice(0,10) >= iso((offset+2)*span-1) && e.at.slice(0,10) < start),e => e.sessionId).length }))
    .filter(t => t.count || t.before).sort((a,b) => b.count - a.count);
  const explicit = period.filter(e => ["跟进意向","失败反馈"].includes(e.kind) && (!e.action || !e.target));
  const report = { start, end, achievements, trends, sessions: distinct(period,e => e.sessionId).length,
    outcomes: period.filter(e => ["用户确认","决定"].includes(e.kind)),
    lessons: period.filter(e => ["纠正","做法","偏好","失败反馈"].includes(e.kind)),
    ideas: period.filter(e => e.kind === "想法"),
    followups: [...histories.filter(h => inside(h.latest) && ["最近反馈失败","再次出现","待核对"].includes(h.status) &&
      ["跟进意向","失败反馈"].includes(h.rows[0].kind)).map(h => h.rows[0]),
      ...explicit].sort(byTime),
    claims: period.filter(e => e.kind === "助手报告进展") };
  const seenSessions = new Set();
  const highlights = [...achievements, ...[...report.outcomes, ...report.claims, ...report.lessons, ...report.ideas]
    .filter(e => !seenSessions.has(e.sessionId) && seenSessions.add(e.sessionId))].slice(0,3);
  const recent = sessions.filter(s => s.outline.events.length).slice(0, 4).map(s => {
    const last = s.outline.events.at(-1);
    return { id:s.id, title:s.outline.title, latest: events.find(e => e.sessionId === s.id && e.position === last.position) };
  });
  return { topics, histories, routines, candidates, recent, report, highlights, dismissed:hidden.size,
    omitted:sessions.reduce((n,s) => n + s.outline.omitted, 0) };
}
function bundleForQuery(terms, user) {
  const rows = user.filter(e => terms.some(t => e.text.toLowerCase().includes(t)));
  return rows.length ? bundle(terms.join(" / "), rows) : { name:terms.join(" / "), count:0, sources:[], projects:[], rows:[] };
}

const fillers = /以前|之前|最近|过去|我们|关于|怎么|如何|为什么|哪些|什么|什么样|问题|情况|帮我|一下|曾经|整理一下|我用过|我有|我做|研究过|的时候|有没有|总结一下|历史|后来|解决过|那个|这个|告诉我|请问|怎样/g;
function words(text) {
  const lower = text.normalize("NFKC").toLowerCase().replace(fillers, " ");
  return new Set([...(lower.match(/[a-z0-9][a-z0-9_+#.-]+/g) ?? []),
    ...[...lower.matchAll(/(?=(\p{Script=Han}{2}))/gu)].map(m => m[1])]);
}

// Binary term frequency + inverse document frequency. No external embedding service.
// Compute weights over the eligible sessions for this query, never across scopes.
const aliases = [
  ["obsidian","黑曜石"],["personal-memory","个人记忆","会话知识库","拾忆","recollect"],
  ["dsh","deepseek harness"],["k8s","kubernetes"],
  ["node.js","nodejs"],["typescript","tsconfig"],["git push","推送代码","提交代码","push code"],
];
export function vectorRank(query, passages) {
  const vectors = [query,...passages].map(text => {
    const terms=words(text);
    const lower=text.toLowerCase();
    for (const [key,...other] of aliases)
      if ([key,...other].some(s=>lower.includes(s))) terms.add("@"+key);
    return terms;
  });
  const df=new Map();
  for (const vector of vectors.slice(1)) for (const term of vector) df.set(term,(df.get(term)||0)+1);
  const weight=t=>(1+Math.log((1+passages.length)/(1+(df.get(t)||0))))**2;
  const norm=v=>Math.sqrt([...v].reduce((n,t)=>n+weight(t),0))||1;
  const q=vectors[0], length=norm(q);
  return vectors.slice(1).map(v=>[...q].reduce((n,t)=>n+(v.has(t)?weight(t):0),0)/(length*norm(v)));
}

export function questionMatcher(query) {
  if (typeof query !== "string" || !query.trim() || query.length > 240) throw Error("请输入 1–240 字的问题。");
  const terms = words(query), tags = tagsFor(query);
  const target = targetOf(query);
  const equivalents=aliases.filter(list=>list.some(t=>query.toLowerCase().includes(t)))
    .flat().filter(t=>!query.toLowerCase().includes(t));
  const matches = [];
  const required = [...terms].filter(t => /[a-z]/.test(t) && !/^(the|how|what|did|with|why|use|for|was|and|can|when|my|to|me)$/.test(t));
  const direct = lookup(query);
  function add(row, analysis) {
    direct.add(row, analysis?.id===row.id && analysis?.relations?.length && analysis.digest===transcriptDigest(row)
      ? analysis.relations : []);
    let best;
    for (const [index, m] of row.messages.entries()) {
      if (ignore.test(m.text.trim()) || secret.test(m.text) || direct.echo(m)) continue;
      const text = clean(m.text).toLowerCase();
      const shared = [...terms].filter(t => text.includes(t));
      const alias=equivalents.find(t=>text.includes(t));
      const same = (target && targetOf(text) === target) || !!alias;
      if (!shared.length && !same) continue;
      if (required.length && !required.some(t => text.includes(t)) && !same) continue;
      if (!same && !shared.some(t => !["怎么","软件","什么","如何","以前","研究","关于","使用","工具","安装","更新","哪些","发布","一个","上次","已经","之前"].includes(t))) continue;
      if (!same && !required.length && shared.length < Math.min(2, terms.size)) continue;
      const anchor = text.indexOf(shared[0] || alias || target);
      const pos = Math.max(0, text.lastIndexOf("。",anchor) + 1, anchor - 65);
      const excerpt = clean(m.text).slice(pos, pos + 360);
      const kind = kindOf(excerpt.split(/(?<=[。！？!?])/)[0], m.role === "user");
      const rank = shared.length * 4 + (same ? 8 : 0) + (kind === "助手报告进展" ? 7 : 0) -
        (/我希望系统|如果我是|例如|举个例子|假设|示意/.test(excerpt) ? 12 : 0) + tags.filter(t => tagsFor(excerpt).includes(t)).length +
        (m.role === "assistant" ? 1 : score({kind}) / 2);
      if (!best || rank > best.rank) best = { rank, index, excerpt, kind };
    }
    if (!best) return;
    const quote = (m,i,text,kind) => ({ text, kind, sessionId:row.id, position:m.position ?? i+1,
      project:row.project, title:row.title, source:row.source, role:m.role, at:m.at || row.at });
    const m = row.messages[best.index];
    const refs = [quote(m,best.index,best.excerpt,best.kind)];
    const i = best.index + (m.role === "user" ? 1 : -1), near = row.messages[i];
    if (near && !direct.echo(near) && near.role !== m.role && !secret.test(near.text) && !ignore.test(near.text.trim())) {
      const part = clean(near.text).slice(0,360);
      refs.push(quote(near,i,part,kindOf(part,near.role === "user")));
    }
    matches.push({ rank:best.rank, refs });
  }
  function answer() {
    const cosine=vectorRank(query,matches.map(m=>m.refs[0].text));
    const sorted = matches.map((m,i)=>({...m,rank:m.rank+6*cosine[i]}))
      .sort((a,b) => b.rank - a.rank || byTime(a.refs[0],b.refs[0]));
    const refs = sorted.slice(0,6).flatMap(m => m.refs);
    const best = sorted.slice(0,6).filter(m => m.rank >= sorted[0].rank - 5).map(m=>m.refs[0]);
    const first = best.find(e => e.kind === "用户确认") || best.find(e => e.kind === "助手报告进展") ||
      best.find(e => e.role === "assistant") || sorted[0]?.refs.find(e => e.role === "assistant") || refs[0];
    const values = direct.answer();
    if (!values.length) return { count: sorted.length, refs, lead: first ? refs.indexOf(first) : -1 };
    const count = new Set([...matches.map(m=>m.refs[0].sessionId),...values.flatMap(v=>v.refs.map(r=>r.sessionId))]).size;
    const evidence = [];
    const answers = values.slice(0,6).map(({refs,...item})=>({...item,
      refs:refs.slice(0,2).map(r=>evidence.push(r))}));
    return {count,refs:evidence,lead:0,answers,omitted:values.length-answers.length,
      conflicts:values.filter(v=>v.state==="current").length>1};
  }
  return { add, answer };
}

export function citedAnswer(raw, refs) {
  let rows;
  try { rows = JSON.parse(raw).items; } catch {}
  if (!Array.isArray(rows) || rows.length > 8 || rows.some(r => typeof r?.text !== "string" ||
      !r.text.trim() || r.text.length > 500 || !Array.isArray(r.refs) || !r.refs.length ||
      r.refs.some(id => !Number.isInteger(id) || id < 1 || id > refs.length)))
    throw Error("回答缺少有效出处，请核对下方原文。");
  return rows;
}
