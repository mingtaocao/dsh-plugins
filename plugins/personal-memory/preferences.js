import {readFile} from "node:fs/promises";
import {ask} from "./insights.js";
import {maskedCopy,validPrefix} from "./distill.js";
import {z} from "zod";
import {randomUUID} from "node:crypto";

const line=max=>z.string().trim().min(1).max(max).regex(/^[^\r\n\u0000]+$/);
export const fields=z.object({
  title:line(60),text:line(300),
  category:z.enum(["沟通习惯","工作习惯","技术偏好","审美偏好","交付标准","行为边界"]),
  scope:z.enum(["全局","场景","项目"]),duration:z.enum(["长期","阶段性","临时"]),
  when:line(160),except:line(160)
});
const status=z.enum(["待确认","已确认","已停用","已替代"]);
const auditResult=z.object({version:z.number().optional(),reason:line(180),verdict:z.enum(["保留","限定范围","仅本次","证据不足"]),at:z.string()});
const snapshot=fields.extend({status,at:z.string(),audit:auditResult.optional()});
export const card=snapshot.extend({
  id:z.string(),kind:z.literal("个人偏好"),refs:z.array(z.string().length(64)).min(1).max(8),
  signal:z.enum(["明确声明","用户纠正","重复行为"]),related:z.string().optional(),
  history:z.array(snapshot),revision:z.number().int()
});
export const preferencesSchema=z.object({done:z.array(z.string().length(64)),findings:z.array(card)});
export const suggestion=fields.extend({
  signal:card.shape.signal,
  related:z.number().int().nonnegative().nullable().optional(),
  refs:z.array(z.union([z.number().int(),z.string().regex(/^(0|[1-9]\d*)$/).transform(Number)])).min(1).max(8)
});

export function makeCard(f,refs,prior,now=new Date().toISOString()) {
  const sessions=new Set(refs.map(e=>e.row.sessionId));
  const projects=new Set(refs.map(e=>e.row.project));
  if(f.signal==="重复行为"&&sessions.size<2) throw Error("仅引用同一会话");
  if(f.scope==="项目"&&(projects.size!==1||!refs[0].row.project)) throw Error("项目依据不明确");
  if(f.scope==="全局"&&f.signal!=="明确声明"&&new Set([...projects].filter(Boolean)).size<2)
    throw Error("全局依据不足");
  if(f.related!=null&&!prior[f.related]) throw Error("旧偏好编号无效");
  return card.parse({...f,kind:"个人偏好",refs:refs.map(e=>e.key),related:prior[f.related]?.id,
    id:randomUUID(),revision:0,history:[],at:now,status:"待确认"});
}

function revise(old,patch) {
  return card.parse({...old,...patch,at:patch.audit?.at||new Date().toISOString(),revision:old.revision+1,
    history:[...old.history,snapshot.parse(old)].slice(-30)});
}

export function changePreference(store,visible,input) {
  const old=store?.findings.find(f=>f.id===input.id);
  const view=visible.find(f=>f.id===input.id);
  if(!old||!view||old.revision!==input.revision) throw Error("依据或版本已变化，请刷新后重试。");
  const projects=new Set(view.refs.map(r=>r.project));
  const action=input.action;
  if(action==="删除") return {...store,findings:store.findings.filter(f=>f.id!==old.id).map(f=>f.related===old.id?{...f,related:undefined}:f)};
  let patch;
  if(action==="编辑") {
    const parsed=fields.safeParse(input.fields);
    if(!parsed.success) throw Error("请检查分类、范围及各项内容，所有字段均须填写。");
    patch={...parsed.data,status:"待确认",audit:undefined};
  } else if(action==="确认") {
    if(old.status!=="待确认") throw Error("仅能确认待确认偏好。");
    patch={status:"已确认"};
  }
  else if(action==="停用") patch={status:"已停用"};
  else if(action==="恢复") patch={status:"待确认"};
  else throw Error("未知的偏好操作。");
  const updated=revise(old,patch);
  if(updated.scope==="项目"&&(projects.size!==1||!view.refs[0].project))
    throw Error("项目偏好必须有来自同一明确项目的依据。");
  const other=store.findings.find(f=>f.id===old.related);
  if(action==="确认"&&old.audit?.verdict==="证据不足") throw Error("请先编辑并核实这条偏好。");
  if(action==="确认"&&(other?.status==="已确认"||input.replaceRevision!==undefined)&&
    (other?.status!=="已确认"||input.replaceRevision!==other.revision))
    throw Error("请核对要替代的已确认偏好。");
  return {...store,findings:store.findings.map(f=>f.id===old.id?updated:
    action==="确认"&&f.id===old.related&&f.status==="已确认"?revise(f,{status:"已替代"}):f)};
}

// Validate a complete batch before returning any state for persistence.
export function confirmPreferences(store,visible,inputs) {
  const ids=new Set(inputs.map(i=>i.id));
  if(!inputs.length||ids.size!==inputs.length) throw Error("请检查批量确认条目。");
  const cards=new Map(store.findings.map(f=>[f.id,f]));
  const replaced=new Set();
  for(const input of inputs) {
    const f=cards.get(input.id);
    if(!f||f.status!=="待确认") throw Error("待确认偏好已变化，请刷新后重试。");
    if(f.related&&ids.has(f.related)) throw Error("存在相互关联的偏好，请分别确认。");
    if(cards.get(f.related)?.status==="已确认") {
      if(replaced.has(f.related)) throw Error("多条偏好试图替代同一规则，请分别确认。");
      replaced.add(f.related);
    }
  }
  return inputs.reduce((next,input)=>changePreference(next,visible,{...input,action:"确认"}),store);
}

export function guide(visible,project,format) {
  const selected=visible.filter(f=>f.status==="已确认"&&f.duration!=="临时"&&
    (f.scope!=="项目"||project&&f.refs.every(r=>r.project===project)));
  if(!selected.length) throw Error("当前范围暂无可导出的已确认偏好。");
  const name=format==="CLAUDE.md"?format:format==="AGENTS.md"?format:"USER.md";
  const lines=["# 个人协作偏好","","当前明确要求优先。仅在适用条件成立时使用以下偏好。"];
  for(const scope of ["全局","场景","项目"]) {
    const group=selected.filter(f=>f.scope===scope);
    if(!group.length) continue;
    lines.push("","## "+scope+(scope==="项目"?" · "+project.split(/[\\/]/).pop():""));
    for(const f of group) lines.push("","- "+f.title+"（"+f.category+" · "+f.duration+"）",
      "  - 适用条件　"+f.when,"  - 执行方式　"+f.text,"  - 例外　"+f.except);
  }
  return {name,count:selected.length,text:lines.join("\n")+"\n"};
}

// Version 1 audited a quote without the opening task. Revisit untouched v1 drafts once.
const needsAudit=f=>f.status==="待确认"&&(!f.revision||f.revision===1&&f.audit&&!f.audit.version);
export async function auditPlan(visible,rows,records,read,signal) {
  const source=new Map(rows.map(row=>[row.id,row])),docs=new Map();
  const batch=[];
  for(const f of visible.filter(needsAudit).slice(0,20)) {
    const quotes=[],tasks=[];
    for(const ref of f.refs) {
      signal.throwIfAborted();
      if(!docs.has(ref.sessionId)) {
        const doc=await read(source.get(ref.sessionId));
        if(!validPrefix(doc,records[ref.sessionId])) throw Error("会话已更新，请刷新后复核。");
        docs.set(ref.sessionId,doc.messages);
      }
      const msgs=docs.get(ref.sessionId);
      const start=msgs.find(m=>m.role==="user"&&m.text?.trim())?.text.trim().slice(0,240);
      if(start&&!tasks.includes(start)) tasks.push(start);
      for(const position of ref.positions) {
        const i=msgs.findIndex((m,i)=>(m.position??i+1)===position);
        if(i<0) continue;
        const user=msgs.slice(0,i+1).reverse().find(m=>m.role==="user"&&m.text?.trim());
        if(!user) continue;
        const quote=user.text.trim().slice(0,480);
        if(!quotes.includes(quote)) quotes.push(quote);
      }
    }
    const {title,text,scope,when,except,duration}=f;
    batch.push({id:f.id,candidate:{n:batch.length,title,text,scope,when,except,duration,
      tasks:tasks.slice(0,3),sessions:new Set(f.refs.map(r=>r.sessionId)).size,hasProject:!!f.refs[0].project&&f.refs.every(r=>r.project===f.refs[0].project),quotes:quotes.slice(0,6)}});
  }
  return {ids:batch.map(b=>b.id),items:maskedCopy(batch.map(b=>b.candidate))};
}

const check=z.object({n:z.number().int(),verdict:auditResult.shape.verdict,
  reason:line(180),scope:fields.shape.scope,duration:fields.shape.duration,
  title:fields.shape.title,text:fields.shape.text,when:fields.shape.when,except:fields.shape.except});
export async function auditPreferences(store,plan,runtime,model,signal) {
  const prompt=await readFile(new URL("./skills/dsh-consolidate-memory/audit.md",import.meta.url),"utf8");
  let output;
  try {
    const raw=await ask(runtime,model,prompt,{items:plan.items},AbortSignal.any([signal,AbortSignal.timeout(120000)]));
    output=JSON.parse(raw).checks;
    if(!Array.isArray(output)) throw Error();
  } catch {throw Error("原话复核失败，未更改偏好。");}
  const changes=new Map();
  for(const raw of output) {
    const parsed=check.safeParse(raw);
    if(!parsed.success) continue;
    const {n,reason,verdict,...patch}=parsed.data;
    const src=plan.items[n],id=plan.ids[n];
    if(!src||changes.has(id)||(!src.hasProject&&patch.scope==="项目")) continue;
    if(src.scope==="项目") patch.scope="项目";
    if(src.scope==="场景"&&patch.scope==="全局") patch.scope="场景";
    if(src.duration==="临时"||verdict==="仅本次") patch.duration="临时";
    if(src.duration==="阶段性"&&patch.duration==="长期") patch.duration="阶段性";
    try {if(JSON.stringify(maskedCopy(parsed.data))!==JSON.stringify(parsed.data)) continue;}
    catch {continue;}
    const audit={version:2,reason,verdict,at:new Date().toISOString()};
    if(!src.quotes.length||verdict==="证据不足") changes.set(id,{audit:{...audit,verdict:"证据不足",reason:src.quotes.length?reason:"未找到用户原话"}});
    else changes.set(id,verdict==="保留"?{audit}:{...patch,audit});
  }
  if(!changes.size) throw Error("没有可校验的复核结果，请重试。");
  return {...store,findings:store.findings.map(f=>changes.has(f.id)&&needsAudit(f)?revise(f,changes.get(f.id)):f)};
}
