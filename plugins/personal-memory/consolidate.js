import {makeCard,suggestion} from "./preferences.js";
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {z} from "zod";
import {maskedCopy} from "./distill.js";
import {ask} from "./insights.js";

const name=z.string().trim().min(1).max(36).nullable();
const label=z.object({action:name,topic:name}).strict();
export const groupsSchema=z.record(z.string(),label);
const size=48;
export const keyFor=(row,item)=>createHash("sha256").update(JSON.stringify(
  [row.sessionId,item.id,item.kind,item.title,item.detail,item.action,item.refs,item.basis]
)).digest("hex");

// Session IDs already include the agent namespace.
export function pruneGroups(data,sessionId,replacement) {

  const groups={...data.groups};
  const keys=items=>items.map(item=>keyFor({sessionId},item));
  const keep=new Set(keys(replacement?.items||[]));
  for(const key of keys(data.distilled?.[sessionId]?.items||[])) {
    if(!keep.has(key)) delete groups[key];
  }
  const next={groups};
  const removed=new Set(keys(data.distilled?.[sessionId]?.items||[]).filter(k=>!keep.has(k)));
  for(const name of ["review","preferenceReview","preferences"]) {
    const review=data[name];
    if(review) next[name]={done:review.done.filter(k=>!removed.has(k)),findings:review.findings.filter(f=>!f.refs.some(k=>removed.has(k)))};
  }
  return next;
}

const finding=z.object({
  kind:z.enum(["项目演进","反复出现的问题","个人偏好","成果沉淀"]),
  title:z.string().trim().min(2).max(48),
  text:z.string().trim().min(12).max(300)
}).strict();
const hash=z.string().regex(/^[a-f0-9]{64}$/);
export const reviewSchema=z.object({done:z.array(hash),findings:z.array(
  finding.extend({refs:z.array(hash).min(2).max(8)})
)});

export function groupPlan(rows,review={done:[],findings:[]},prepare=true,force=false) {
  const done=new Set(review.done),all=new Map();
  for(const row of rows) for(const item of row.items) {
    if(!row.summary||!item.refs?.length||item.conflictsWith||!["用户陈述","用户验证"].includes(item.basis)) continue;
    const key=keyFor(row,item);
    all.set(key,{key,row,item,at:item.at||row.at||""});
  }
  const entries=[...all.values()].sort((a,b)=>String(a.at).localeCompare(String(b.at))||a.key.localeCompare(b.key));
  const pending=entries.filter(e=>force||!done.has(e.key));
  const findings=review.findings.filter(f=>f.kind==="个人偏好"&&f.refs.every(k=>all.has(k))).map(f=>({
    ...f,refs:f.refs.map(k=>{
      const {row,item,at}=all.get(k);
      return {sessionId:row.sessionId,title:row.title,project:row.project,positions:item.refs,position:item.refs[0],at,detail:item.detail,basis:item.basis};
    })
  }));
  const sessions=new Set(entries.map(e=>e.row.sessionId)).size;
  const batches=[];
  if(prepare&&pending.length) {
    for(let i=0;i<pending.length;i+=size) {
      const fresh=pending.slice(i,i+size);
      // Bound input length by recency. Only the Skill judges relevance.
      const others=entries.filter(e=>!fresh.includes(e)).reverse();
      const context=others.slice(0,24);
      if(sessions>=2&&fresh.concat(context).every(e=>e.row.sessionId===fresh[0].row.sessionId))
        context[0]=others.find(e=>e.row.sessionId!==fresh[0].row.sessionId);
      batches.push({fresh,context});
    }
  }
  const cited=new Set(review.findings.filter(f=>f.kind==="个人偏好"&&f.refs.every(k=>all.has(k))).flatMap(f=>f.refs));
  const requests=entries.filter(e=>e.item.kind==="偏好"&&!cited.has(e.key)).reverse().map(({row,item,at})=>({
    sessionId:row.sessionId,title:row.title,project:row.project,position:item.refs[0],at,detail:item.detail,label:item.title,basis:item.basis
  }));
  return {pending,batches,findings,requests,sessions,review};
}

export async function runGroups(plan,runtime,model,signal,save) {
  const skill=await readFile(new URL("./skills/dsh-consolidate-memory/SKILL.md",import.meta.url),"utf8");
  let review=plan.review;
  const skipped=new Map();
  const summary=counts=>[...counts].map(([reason,n])=>reason+" "+n+" 条").join("、");
  for(const [index,{fresh,context}] of plan.batches.entries()) {
    const batch="第 "+(index+1)+" 批";
    signal.throwIfAborted();
    const entries=fresh.concat(context),sessions=new Map(),projects=new Map();
    function number(map,key) {
      if(!map.has(key)) map.set(key,map.size+1);
      return map.get(key);
    }
    const items=entries.map(({row,item,at},n)=>({
      n,focus:n<fresh.length,session:number(sessions,row.sessionId),
      project:row.project?number(projects,row.project):null,date:String(at).slice(0,10),
      kind:item.kind,basis:item.basis,title:item.title,detail:item.detail
    }));
    const prior=review.findings.filter(f=>f.status!=="已替代").slice(-80);
    const payload=maskedCopy({items,prior:prior.map(({title,text,scope,when,status,except},id)=>({id,title,text,scope,when,status,except}))});
    let raw;
    try {
      raw=await ask(runtime,model,skill,payload,AbortSignal.any([signal,AbortSignal.timeout(120000)]));
    } catch {
      signal.throwIfAborted();
      throw Error("归纳模型调用失败，本批未保存。");
    }
    const findings=[...review.findings];
    let output;
    try {output=JSON.parse(raw);}
    catch {throw Error(batch+"回复不是有效 JSON，本批未保存。");}
    if(!Array.isArray(output?.findings)) throw Error(batch+"回复缺少 findings 数组，本批未保存。");
    const rejected=new Map();
    function reject(reason) {
      rejected.set(reason,(rejected.get(reason)||0)+1);
      skipped.set(reason,(skipped.get(reason)||0)+1);
    }
    let valid=0;
    for(const candidate of output.findings) {
      if(["项目演进","反复出现的问题","成果沉淀"].includes(candidate?.kind)) {reject("非个人偏好");continue;}
      const parsed=suggestion.safeParse(candidate);
      if(!parsed.success) {reject("字段格式异常");continue;}
      const f=parsed.data;
      if(f.refs.some(n=>n<0||n>=entries.length)) {reject("引用编号越界");continue;}
      const refs=[...new Set(f.refs)].map(n=>entries[n]).sort((a,b)=>String(a.at).localeCompare(String(b.at)));
      if(!refs.some(e=>fresh.includes(e))) {reject("只引用参考记忆");continue;}
      let record;
      try {record=makeCard(f,refs,prior);}
      catch(error) {reject(error.message);continue;}
      try {
        if(JSON.stringify(maskedCopy(f))!==JSON.stringify(f)) throw Error();
      } catch {reject("包含敏感内容");continue;}
      if(valid>=30) {reject("超出数量限制");continue;}
      valid++;
      const keys=refs.map(e=>e.key);
      if(!findings.some(old=>old.title===f.title&&old.refs.length===keys.length&&old.refs.every(k=>keys.includes(k))))
        findings.push(record);
    }
    if(!valid&&rejected.size) throw Error(batch+"无合格发现（"+summary(rejected)+"），本批未保存。");
    signal.throwIfAborted();
    review={done:[...new Set(review.done.concat(fresh.map(e=>e.key)))],findings};
    await save(review);
  }
  return {added:review.findings.length-plan.review.findings.length,skipped:summary(skipped)};
}
