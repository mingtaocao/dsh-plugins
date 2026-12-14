import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ask, transcriptDigest } from "./insights.js";
import { sensitive } from "./relations.js";

const text = n => z.string().trim().min(1).max(n);
const item = z.object({
  action:text(36).nullable().optional(),
  kind:z.enum(["决策","经验","成果","偏好"]), title:text(70), detail:text(400),
  basis:z.enum(["用户陈述","用户验证","助手报告","待核实"]),
  keywords:z.array(text(100)).min(1).max(8), questions:z.array(text(150)).min(1).max(2),
  refs:z.array(z.number().int()).min(1).max(6),
  replaces:text(100).nullable(), conflictsWith:text(100).nullable()
});
const summary=z.string().trim().max(60).regex(/^[^\r\n]*$/);
const tag=text(36).regex(/^[^\r\n]+$/);
const entrySchema=z.object({name:tag,aliases:z.array(tag).max(4),refs:z.array(z.number().int()).min(1).max(6)});
const tagsSchema=z.array(entrySchema).min(1).max(13);
// Preserve old backups verbatim. Flatten only when reading them, without
// inventing evidence for names that were stored without message positions.
const legacyTags=z.object({
  primary:z.array(entrySchema).min(1).max(3),
  secondary:z.array(tag).max(6),activities:z.array(tag).max(4)
});
const output=z.object({summary,tags:tagsSchema.nullish(),items:z.array(item)}).strict();
const tagKey=s=>s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g," ");

export function sessionTags(tags) {
  if(!tags || Array.isArray(tags)) return tags;
  const seen=new Set(tags.primary.flatMap(t=>[t.name,...t.aliases]).map(tagKey));
  const result=[...tags.primary];
  for(const name of [...tags.secondary,...tags.activities]) {
    const key=tagKey(name);
    if(seen.has(key)) continue;
    seen.add(key);
    result.push({name,aliases:[],refs:[]});
  }
  return result;
}

// Derive a project vocabulary from existing records. Don't pass prior session
// titles, snippets, or labels from unrelated workspaces into the model.
export function tagVocabulary(records,row) {
  if(!row.project) return [];
  const names=new Map();
  for(const [id,r] of Object.entries(records||{})) {
    if(id===row.id || r.project!==row.project || !r.tags) continue;
    for(const {name,aliases} of sessionTags(r.tags)) {
      const key=tagKey(name);
      if(!names.has(key)) names.set(key,{name,aliases:new Set(),count:0});
      const entry=names.get(key);
      entry.count++;
      for(const alias of aliases) entry.aliases.add(alias);
    }
  }
  return [...names.values()].sort((a,b)=>b.count-a.count).slice(0,32)
    .map(({name,aliases})=>({name,aliases:[...aliases].slice(0,4)}));
}

function canonicalTags(tags,input,visible) {
  const names=new Map(),merged=new Map();
  for(const {name,aliases} of [...(input.knownTopics||[]),...(input.previousTags||[])]) {
    for(const alias of [name,...aliases]) {
      const key=tagKey(alias);
      if(names.has(key) && names.get(key)!==name) names.set(key,null);
      else names.set(key,name);
    }
  }
  for(const entry of tags) {
    if(entry.refs.some(n=>!visible.has(n))) throw Error("标签引用无效，进度未更新。");
    const name=names.get(tagKey(entry.name))||entry.name;
    const key=tagKey(name);
    const result=merged.get(key)||{name,aliases:[],refs:[]};
    for(const alias of [entry.name,...entry.aliases]) {
      if(tagKey(alias)!==key && !result.aliases.some(a=>tagKey(a)===tagKey(alias)) && result.aliases.length<4)
        result.aliases.push(alias);
    }
    result.refs=[...new Set([...result.refs,...entry.refs])].slice(0,6);
    merged.set(key,result);
  }
  return [...merged.values()];
}

const storedItem=item.extend({id:text(100),confirmed:z.boolean(),at:z.string().optional()});
export const recordSchema=z.object({
  tags:z.union([legacyTags,z.array(entrySchema.extend({refs:z.array(z.number().int()).max(6)})).min(1).max(13)]).optional(),extractedAt:z.string().optional(),activityAt:z.string().optional(),
  project:z.string(),length:z.number().int().positive(),digest:z.string(),summary,
  items:z.array(storedItem),history:z.array(storedItem).optional()
});

export function validPrefix(row, saved) {
  return saved && saved.project===row.project && saved.length<=row.messages.length &&
    transcriptDigest({messages:row.messages.slice(0,saved.length)})===saved.digest;
}

export function prepareDistillation(row,saved,recent=false,now=Date.now()) {
  const prior=validPrefix(row,saved)?saved:null;
  const start=prior?.length||0;
  if(start===row.messages.length) return null;
  const last=Date.parse(row.messages.findLast(m=>m.at)?.at||row.at);
  if(recent && !(last>=now-30*86400000)) return null;
  const messages=[];
  let size=0;
  for(let i=start;i<row.messages.length;i++) {
    const m=row.messages[i];
    if(messages.length && size+m.text.length>48000) break;
    messages.push({position:m.position??i+1,role:m.role,text:m.text,at:m.at});
    size+=m.text.length;
  }
  const length=start+messages.length;
  const digest=transcriptDigest({messages:row.messages.slice(0,length)});
  return {length,digest,prior,remaining:row.messages.length-length,
    input:{source:row.source,sessionId:row.id,project:row.project,mode:prior?"incremental":"full",
      previousSummary:prior?.summary,previousTags:sessionTags(prior?.tags),prior:prior?.items,messages}};
}

// Only transform copies crossing the model boundary. Source text, evidence
// positions, cursors and transcript digests must continue to match the original.
function maskText(value) {
  const hidden="【已掩码】";
  return value
    .replace(/(?:-----)?BEGIN [^\r\n-]*PRIVATE KEY(?:-----)?[\s\S]*?(?:END [^\r\n-]*PRIVATE KEY(?:-----)?|$)/gi,hidden)
    .replace(/\b(?:sk-|ghp_|github_pat_)[\w-]{12,}/gi,hidden)
    .replace(/\bBearer\s+[\w.+\/~=-]+/gi,hidden)
    .replace(/(?:["']?(?:password|secret|token|api[_ -]?key|密码|密钥)["']?)\s*[:=：]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s，。；,;]+)/gi,hidden);
}

export function maskedCopy(value) {
  const json=JSON.stringify(value,(_,v)=>typeof v==="string"?maskText(v):v);
  if(sensitive.test(json)) throw Error("仍有无法安全掩码的敏感信息，进度未更新。");
  return JSON.parse(json);
}

// Keep the start and conclusion visible. Never shorten references or IDs.
function shorten(value,limit) {
  if(typeof value!=="string") return value;
  const trimmed=value.trim();
  if(trimmed.length<=limit&&!/[\r\n]/.test(trimmed)) return trimmed;
  const text=trimmed.replace(/\s+/gu," ");
  if(text.length<=limit) return text;
  const end=Math.floor(limit/3);
  const left=text.slice(0,limit-end-1).replace(/[\uD800-\uDBFF]$/,"");
  const right=text.slice(-end).replace(/^[\uDC00-\uDFFF]/,"");
  return left+"…"+right;
}

function normalizeResult(value) {
  const result=maskedCopy(value);
  if(!result || typeof result!=="object" || Array.isArray(result)) return result;
  if(typeof result.summary==="string") result.summary=shorten(result.summary,60);
  if(Array.isArray(result.tags)) for(const t of result.tags) {
    if(!t || typeof t!=="object" || Array.isArray(t)) continue;
    t.name=shorten(t.name,36);
    t.aliases??=[];
    if(Array.isArray(t.aliases)) t.aliases=t.aliases.map(a=>shorten(a,36));
  }
  if(Array.isArray(result.items)) for(const i of result.items) {
    if(!i || typeof i!=="object" || Array.isArray(i)) continue;
    i.replaces??=null;
    i.conflictsWith??=null;
    i.title=shorten(i.title,70);
    i.detail=shorten(i.detail,400);
    if(i.action!=null) i.action=shorten(i.action,36)||null;
    if(Array.isArray(i.keywords)) i.keywords=i.keywords.map(k=>shorten(k,100));
    if(Array.isArray(i.questions)) i.questions=i.questions.map(q=>shorten(q,150));
  }
  return result;
}

function validationMessage(issue,result) {
  const names={summary:"会话总结",items:"记忆列表",tags:"标签列表",name:"名称",aliases:"别名",
    kind:"类别",title:"标题",detail:"正文",action:"动作",basis:"依据类型",keywords:"关键词",
    questions:"检索问题",refs:"来源消息编号",replaces:"替换关系",conflictsWith:"冲突关系"};
  const [list,index,field,part]=issue.path;
  const where=typeof index==="number"?"第 "+(index+1)+" 条"+(list==="tags"?"标签":"记忆")+"的":"";
  const name=names[field??list]??"返回结构";
  const value=issue.path.reduce((v,key)=>v?.[key],result);
  const reason=value==null?"缺失":issue.code==="too_small"?"为空或数量不足":
    issue.code==="too_big"?"超过上限 "+issue.maximum:"格式不符合要求";
  return where+name+(typeof part==="number"?"第 "+(part+1)+" 项":"")+reason+"，本批进度未更新。";
}

export async function distill(runtime,selection,row,batch,signal) {
  const skill=await readFile(new URL("./skills/dsh-extract-memory/SKILL.md",import.meta.url),"utf8");
  const {input,prior,length,digest}=batch;
  const positions=new Set(input.messages.map(m=>m.position));
  const old=row.messages.slice(0,length-input.messages.length).map((m,i)=>({...m,position:m.position??i+1}));
  const cited=new Set(prior?.items.flatMap(i=>i.refs));
  for(const t of input.previousTags||[]) for(const n of t.refs) cited.add(n);
  const safeInput=maskedCopy(input);
  const run=async context=>{
    const response=await ask(runtime,selection,skill,{...safeInput,context:maskedCopy(context)},signal);
    try {return JSON.parse(response);} catch {throw Error("提炼结果不是有效 JSON，进度未更新。");}
  };
  let context=old.filter((m,i)=>i>=old.length-4||cited.has(m.position));
  let result=await run(context);
  if(result?.error==="need_context" && old.length>context.length) {
    context=old;
    result=await run(context);
  }
  if(result?.error==="need_context") throw Error("模型仍无法从现有上下文判断指代，本批进度未更新。");
  const normalized=normalizeResult(result);
  const parsed=output.safeParse(normalized);
  if(!parsed.success) throw Error(validationMessage(parsed.error.issues[0],normalized));
  if(sensitive.test(JSON.stringify(parsed.data))) throw Error("压缩后仍检测到敏感信息，本批进度未更新。");
  const dates=messageDates(row,length);
  const visible=new Set([...positions,...context.map(m=>m.position)]);
  const items=new Map(prior?.items.map(i=>[i.id,i]));
  const history=[...(prior?.history||[])];
  for(const entry of parsed.data.items) {
    const {refs,replaces,conflictsWith}=entry;
    if(!refs.some(p=>positions.has(p)) || refs.some(p=>!visible.has(p)) || new Set(refs).size!==refs.length ||
      replaces && (conflictsWith || items.get(replaces)?.confirmed!==false) ||
      conflictsWith && !items.has(conflictsWith)) throw Error("记忆引用无效，进度未更新。");
    if(replaces) {history.push(items.get(replaces));items.delete(replaces);}
    const id=randomUUID();
    items.set(id,{...entry,id,confirmed:false,at:dates.itemTime(entry)});
  }
  if(parsed.data.items.length && !parsed.data.summary) throw Error("缺少会话总结。");
  const tags=parsed.data.tags?canonicalTags(parsed.data.tags,safeInput,visible):undefined;
  if(parsed.data.summary && !tags) throw Error("已有会话总结，但缺少标签，本批进度未更新。");
  if(tags && !parsed.data.summary) throw Error("已有标签，但缺少会话总结，本批进度未更新。");
  return {project:row.project,length,digest,history,tags:tags||prior?.tags,extractedAt:new Date().toISOString(),activityAt:dates.activity,
    summary:parsed.data.summary||prior?.summary||"",items:[...items.values()]};
}

function messageDates(row,length) {
  const messages=row.messages.slice(0,length);
  const dates=new Map(messages.map((m,i)=>[m.position??i+1,m.at]));
  return {
    activity:messages.findLast(m=>m.at)?.at||row.at,
    itemTime:item=>item.refs.map(p=>dates.get(p)).filter(Boolean)
      .sort((a,b)=>Date.parse(b)-Date.parse(a))[0]||row.at
  };
}

// Verify that stored evidence still belongs to a live session. Never return
// transcript text or superseded items as part of the dashboard snapshot.
export async function distillationRows(rows,saved,read,cached,signal,readLimit=Infinity) {
  // Only bound slow transcript reads on the first paint. Never expose a saved
  // summary until its prefix or indexed digest has been verified.
  function defer(view) {
    if(readLimit>0) {readLimit--;return false;}
    view.status="checking";
    return true;
  }
  const result=rows.map(({id,source,project,title,at})=>({
    sessionId:id,source,project,title,at,status:"pending",items:[]
  }));
  let next=0;
  async function worker() {
    while(next<rows.length) {
      signal.throwIfAborted();
      const index=next++;
      const row=rows[index], view=result[index], record=saved?.[row.id];
      if(!record || record.project!==row.project) {
        if(row.source==="dsh" && !defer(view)) {
          try {
            const doc=await read(row);
            if(!doc.messages.length) view.status="empty";
            else view.title=doc.messages.find(m=>m.role==="user")?.text.slice(0,100)||row.title;
          } catch {signal.throwIfAborted();view.status="unavailable";}
        }
        continue;
      }
      try {
        let dates, count=record.length;
        const indexed=row.local && record.activityAt && cached(row)?.digest===record.digest;
        if(!indexed) {
          if(defer(view)) continue;
          const doc=await read(row);
          if(doc.id!==row.id || !validPrefix(doc,record)) continue;
          count=doc.messages.length;
          dates=messageDates(doc,record.length);
        }
        Object.assign(view,{
          status:count>record.length?"partial":"done",count,summary:record.summary,tags:sessionTags(record.tags),
          at:dates?.activity||record.activityAt,extractedAt:record.extractedAt,
          items:record.items.map(i=>({...i,at:dates?.itemTime(i)||i.at})),turns:[]
        });
      } catch {
        signal.throwIfAborted();
        view.status="unavailable";
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(3,rows.length)},worker));
  return result;
}
