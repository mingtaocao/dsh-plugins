import { validPrefix, sessionTags } from "./distill.js";
// Read-only evidence selection. Scores choose what to inspect, never what is true.
import { digestOf, transcriptDigest } from "./insights.js";
import { possibleHit } from "./read-index.js";
import { sensitive } from "./relations.js";

const norm = s => s.normalize("NFKC").toLowerCase().trim();
const same = s => norm(s).replace(/[\s?？。]/gu,"");
const usable = text => text?.trim() && !sensitive.test(text) &&
  !/^\s*<(?:send_user_message_question_reply|task-notification|environment_context|system-reminder)\b/.test(text);
const key = r => JSON.stringify([r.sessionId,r.position,r.cardId,r.space]);
const dateOrder = (a,b) => (b.at || "").localeCompare(a.at || "");
const byRank = (a,b) => b.score-a.score || dateOrder(a,b);

export function localTerms(query) {
  const parts = norm(query).match(/[a-z0-9][a-z0-9._+#/-]*|\p{Script=Han}+/gu) || [];
  const tokens = parts.flatMap(p=>p.length>2 && /^\p{Script=Han}/u.test(p) ?
    [...p.slice(1)].map((c,i)=>p[i]+c) : [p]);
  return [[...new Set([norm(query),...tokens])].slice(0,32)];
}

function cards(data, project) {
  const out=[];
  function collect(group,space) {
    for (const c of group?.cards || []) {
      const scope=space || c.scope;
      if (!scope || (scope!=="*" && project && scope!==project) ||
          group.draft?.proposals.some(p=>p.replace===c.id)) continue;
      const text=c.title+"\n"+c.detail;
      if (usable(text)) out.push({cardId:c.id,space,project:scope,at:c.at,title:c.title,text,
        source:space?"项目回顾":"已确认记忆",role:"memory",digest:digestOf(c)});
    }
  }
  collect(data.memory,"");
  for (const [path,group] of Object.entries(data.recaps || {})) if (path && path!=="*") collect(group,path);
  return out;
}

function grade(text,groups) {
  const lower=norm(text);
  let score=0, anchor=0, longest=0;
  const hits=[];
  for (const [i,group] of groups.entries()) {
    let n=0;
    for (const token of group) {
      const at=lower.indexOf(token);
      if (at<0) continue;
      n+=Math.min(12,token.length);
      if (token.length>longest) { longest=token.length; anchor=at; }
    }
    if (n) { hits.push(i); score+=10+n; }
  }
  return {score,hits,anchor};
}

function message(row,i,digest,anchor=0) {
  const m=row.messages[i];
  const start=Math.max(0,Math.min(anchor-180,m.text.length-800));
  return {sessionId:row.id,project:row.project,title:row.title,source:row.source,role:m.role,
    position:m.position??i+1,at:m.at||row.at,digest,text:m.text.slice(start,start+800),clipped:m.text.length>800};
}

// Never let a cache supply a quotation. It can only nominate a source to re-read.
function hints(data,project,groups) {
  const map=new Map();
  function hint(id,position,digest) {
    if (!map.has(id)) map.set(id,[]);
    map.get(id).push({position,digest});
  }
  for (const a of data.analyses || []) {
    for (const f of [...a.facts,...(a.relations||[])]) {
      const text=f.text || [f.entity,f.property,f.value,...f.aliases,...f.keys,...(f.questions||[])].join(" ");
      if (grade(text,groups).score) hint(a.id,f.position,a.digest);
    }
    if (grade([a.title,a.summary,...a.topics].join(" "),groups).score) hint(a.id,null,a.digest);
  }
  for (const batch of data.syntheses||[]) {
    if (!batch.origins) continue;
    for (const item of batch.items) {
      if (!grade(item.title+" "+item.detail,groups).score) continue;
      for (const id of item.refs) {
        const r=batch.origins[id-1];
        if (r?.sessionId && (!project || project===r.project)) hint(r.sessionId,r.position,r.digest);
      }
    }
  }
  return map;
}

export async function retrieve(env,scope,groups,signal,previous=[],follow=[]) {
  const {data,rows}=await env.snapshot(scope,signal);
  const wide=scope.wide===true;
  const terms=groups.map(g=>[...new Set(g.map(norm).filter(Boolean))]);
  const known=hints(data,scope.project,terms);
  const omitted=new Set(previous.map(key));
  const duplicateKey=r=>JSON.stringify([r.project,r.role,same(r.text)]);
  const duplicates=new Set(previous.map(duplicateKey));
  const memory=cards(data,scope.project);
  const exact=memory.filter(c=>!c.space && same(c.title)===same(scope.query));
  const pool=[],pairs=[];
  const stats={total:rows.length,opened:0,failed:0,filtered:0,unread:0};
  const add=(ref,rank)=>{
    if (rank.score && !omitted.has(key(ref)) && !duplicates.has(duplicateKey(ref))) pool.push({...rank,ref,at:ref.at});
  };
  for (const c of memory) add(c,grade(c.text,terms));
  const ranked=[];
  for (const [index,row] of rows.entries()) {
    if (index && index%100===0) await new Promise(done=>setImmediate(done));
    signal.throwIfAborted();
    const cache=env.cached(row);
    const around=follow.some(r=>r.sessionId===row.id);
    const targets=known.get(row.id)||[];
    const summary=[row.title,row.project,cache?.outline?.title,...(cache?.outline?.events||[]).map(e=>e.text)].join(" ");
    const rank=grade(summary,terms);
    rank.score+=grade(row.title,terms).score;
    let possible=0;
    if (cache?.bits) {
      const bits=Buffer.from(cache.bits,"base64");
      for (const group of terms) if (group.some(t=>possibleHit(row,cache,t,bits))) possible++;
      if (!possible && !around && !targets.length && !rank.score) { stats.filtered++; continue; }
    }
    ranked.push({row,at:row.at,targets,score:(around?10000:0)+(targets.length?1000:0)+rank.score+possible*8-
      (previous.some(p=>p.sessionId===row.id) && !around ? 100 : 0)});
  }
  ranked.sort(byRank);
  const limit=wide?24:8;
  stats.unread=Math.max(0,ranked.length-limit);
  const reports=[];
  for (const {row,targets} of ranked.slice(0,limit)) {
    signal.throwIfAborted();
    let doc;
    try { doc=await env.read(row,signal); }
    catch { signal.throwIfAborted(); stats.failed++; continue; }
    if (doc.project!==row.project || doc.id!==row.id) { stats.failed++; continue; }
    stats.opened++;
    const digest=transcriptDigest(doc);
    const positions=new Set(targets.filter(t=>t.digest===digest).map(t=>t.position));
    const centers=new Set(follow.filter(r=>r.sessionId===row.id).map(r=>r.position));
    const messages=doc.messages;
    const eligible=m=>usable(m?.text) && !(m.role==="user" && same(scope.query).length>=4 &&
      same(m.text).startsWith(same(scope.query)) && /[?？]|什么|怎么|如何|哪|多少/.test(scope.query));
    const hits=[];
    for (const [i,m] of messages.entries()) {
      const pos=m.position??i+1;
      if (centers.has(pos)) {
        for (const delta of [-2,-1,1,2,3]) if (eligible(messages[i+delta]))
          add(message(doc,i+delta,digest),{score:45-Math.abs(delta),hits:[]});
      }
      if (!eligible(m)) continue;
      const rank=grade(m.text,terms);
      // A long retrospective quoting the question is a weak lead. Prefer the
      // original exchange and evidence close to the matching terms.
      if (positions.has(pos)) rank.score+=30;
      if (rank.score && m.role==="assistant" && same(scope.query).length>=5 &&
          same(m.text).includes(same(scope.query))) rank.score*=0.35;
      if (m.text.length>800) rank.score*=0.85;
      if (rank.score) hits.push({...rank,i,at:m.at||doc.at});
    }
    if (!hits.length && (positions.has(null) || grade(row.title,terms).score)) {
      const last=messages.findLastIndex(eligible);
      if (last>=0) hits.push({i:last,score:2,hits:[]});
    }
    if (wide && hits.length) {
      // Prefer concrete descriptions over short requests. These scores only
      // select excerpts. Attribution and completion remain model judgements.
      const titleScore=grade(row.title,terms).score;
      let best;
      for (const hit of hits) {
        const m=messages[hit.i];
        const ref=message(doc,hit.i,digest,hit.anchor);
        const text=ref.text;
        const score=hit.score+Math.min(12,titleScore)+
          (m.role==="assistant"?8:0)+
          (/已(?:经)?(?:完成|实现|开发|发布|提交|推送|新增|更新|添加|交付)|提交[：:]|commit |已.{1,12}推送/i.test(text)?14:0)+
          (/[a-z0-9]+-[a-z0-9-]+|[a-f0-9]{7,40}/i.test(text)?7:0)+
          (/[、|]/.test(text)?6:0)-
          (/^(?:我先|我会|准备|计划|建议)/.test(text)?10:0);
        if (!best || score>best.score || (score===best.score && ref.position>best.ref.position))
          best={score,ref,at:ref.at,hits:hit.hits};
      }
      // A term incidental to an assistant response is weaker than a topic
      // explicitly raised by the user. Keep it available for manual review.
      best.direct=!!titleScore && row.title.length<=80 && !/^\s*[<#]/.test(row.title);
      best.score+=best.direct?8:0;
      reports.push(best);
    }
    // Keep the strongest request and its first reply together. Event sequence
    // numbers can have gaps (tool events), so pair by transcript order.
    const byIndex=new Map(hits.map(h=>[h.i,h]));
    let bestPair;
    for (const hit of hits) {
      const i=hit.i;
      if (messages[i].role!=="user" || messages[i+1]?.role!=="assistant" || !eligible(messages[i+1])) continue;
      const reply=byIndex.get(i+1);
      const score=hit.score+(reply?.score||0)+grade(row.title,terms).score;
      if (!bestPair || score>bestPair.score) bestPair={score,i,at:hit.at,request:{ref:message(doc,i,digest,hit.anchor)},
        reply:{ref:message(doc,i+1,digest,reply?.anchor)}};
    }
    if (bestPair) {
      pairs.push(bestPair);
      // A short follow-up can accept or reject the suggestion without
      // repeating any search term. Keep it eligible within the same budget.
      const feedback=bestPair.i+2;
      if (messages[feedback]?.role==="user" && eligible(messages[feedback]))
        add(message(doc,feedback,digest,byIndex.get(feedback)?.anchor),{score:bestPair.score*0.55,hits:[]});
    }
    const latest=hits.slice().sort(dateOrder)[0];
    const earliest=hits[0];
    for (const hit of hits.sort(byRank).slice(0,8).concat(latest?[latest,earliest]:[])) {
      const {i,anchor}=hit;
      add(message(doc,i,digest,anchor),{...hit,score:hit.score+(hit===latest||hit===earliest?3:0)});
      for (const j of [i-1,i+1]) if (eligible(messages[j])) {
        add(message(doc,j,digest),{score:hit.score*0.55,hits:[]});
      }
    }
  }
  // Reserve space for distinct subqueries and sessions before expanding context.
  pool.sort(byRank);
  const refs=[],seen=new Set();
  function take(item) {
    if (!item || refs.length>=12) return;
    const r=item.ref;
    if (omitted.has(key(r)) || duplicates.has(duplicateKey(r))) return;
    omitted.add(key(r)); duplicates.add(duplicateKey(r)); seen.add(r.sessionId);
    refs.push(r);
  }
  if (wide) {
    reports.sort(byRank);
    for(const report of reports) take(report);
    for(const item of pool) take(item);
    const suggested=refs.flatMap((ref,i)=>reports.some(r=>r.ref===ref && r.direct)?[i+1]:[]);
    return {refs,stats,exact,suggested:suggested.slice(0,8)};
  }
  for (const [i] of terms.entries()) take(pool.find(p=>p.hits.includes(i)));
  const paired=new Set();
  for (const p of pairs.sort(byRank)) {
    if (paired.size>=2) break;
    if (paired.has(p.request.ref.sessionId)) continue;
    paired.add(p.request.ref.sessionId);
    take(p.request); take(p.reply);
  }
  for (const p of pool) if (refs.length<8 && !seen.has(p.ref.sessionId)) take(p);
  for (const p of pool) {
    if (refs.filter(r=>r.sessionId===p.ref.sessionId).length<2) take(p);
  }
  for (const p of pool) take(p);
  return {refs,stats,exact};
}

export async function verify(env,scope,refs,signal) {
  const {data,rows}=await env.snapshot(scope,signal);
  const memory=cards(data,scope.project);
  const docs=new Map();
  const fail=()=>{throw Error("引用内容或可见范围已变化，请重新查证。");};
  for (const r of refs) {
    signal.throwIfAborted();
    if (r.cardId) {
      if (!memory.some(c=>key(c)===key(r) && c.digest===r.digest)) fail();
      continue;
    }
    if (!docs.has(r.sessionId)) {
      const row=rows.find(s=>s.id===r.sessionId && s.project===r.project);
      if (!row) fail();
      const doc=await env.read(row,signal);
      if (doc.project!==r.project || doc.id!==row.id) fail();
      docs.set(r.sessionId,transcriptDigest(doc));
    }
    if (docs.get(r.sessionId)!==r.digest) fail();
  }
}

// Only validated session summaries may augment the original messages.
const itemText=i=>[i.title,i.detail,i.action,...i.keywords,...i.questions].join(" ");
export async function suggestContexts(env,scope,signal) {
  // Keep the literal phrase strongest. Also match words separated by
  // punctuation, mixed scripts, or the separators in a package name.
  const topic=scope.query.replace(/做了|有哪些|哪些|什么|多少|做过|几个|我的|怎么|如何|哪里|上次|之前/g," ").trim();
  const literal=norm(topic.length>=2?topic:scope.query);
  const [parts]=localTerms(literal);
  if(!parts.length) return scope.timeline?{events:[],tokens:[],failed:0,unread:0}:{matches:[],tokens:[],failed:0};
  const words=[...new Set(literal.match(/[a-z0-9+#]+|\p{Script=Han}+|[\p{L}\p{N}]+/gu)||[])].slice(0,16);
  const tokens=[...new Set([literal,...words,...parts])].slice(0,48);
  const timeline=scope.timeline===true;
  const terms=[tokens];
  const {rows,data}=await env.snapshot(scope,signal,true);
  const candidates=[];
  for(const row of rows) {
    signal.throwIfAborted();
    if(scope.project && row.project!==scope.project) continue;
    const cache=env.cached(row);
    const bits=cache?.bits && Buffer.from(cache.bits,"base64");
    const title=grade(row.title,terms).score;
    const saved=data?.distilled?.[row.id];
    const memoryText=saved?.summary && saved.project===row.project ?
      [saved.summary,...(sessionTags(saved.tags)?.flatMap(t=>[t.name,...t.aliases])||[]),
        ...saved.items.map(itemText)].join(" ") : "";
    const memoryScore=grade(memoryText,terms).score;
    const score=title+grade(cache?.outline?.title||"",terms).score+memoryScore;
    if(!score && bits && !tokens.some(t=>possibleHit(row,cache,t,bits))) continue;
    const possiblePhrase=bits && (possibleHit(row,cache,literal,bits) || (words.length && words.every(w=>possibleHit(row,cache,w,bits))));
    candidates.push({row,saved,memoryText,memoryScore,score:score+(possiblePhrase?30:0),at:row.at});
  }
  const matches=[];
  let failed=0;
  const shortlist=candidates.sort(byRank).slice(0,timeline?36:12);
  const unread=candidates.length-shortlist.length;
  let clipped=false;

  async function inspect({row,score,saved,memoryText,memoryScore}) {
    signal.throwIfAborted();
    let doc;
    try {doc=await env.read(row,signal);}
    catch {signal.throwIfAborted();failed++;return;}
    if(row.id!==doc.id || row.project!==doc.project) {failed++;return;}
    signal.throwIfAborted();
    const messages=doc.messages;
    // Score the exchange as a unit. Search words can be in different
    // messages, e.g. a product in the request and an error in the reply.
    const hits=[];
    for(let i=0;i<messages.length;i++){
      if(!usable(messages[i].text)) continue;
      const first=i;
      if(messages[i].role==="user" && messages[i+1]?.role==="assistant" && usable(messages[i+1].text)) i++;
      const pair=messages.slice(first,i+1);
      const ranks=pair.map(m=>grade(m.text,terms));
      if(!ranks.some(r=>r.score)) continue;
      const normalized=pair.map(m=>norm(m.text));
      const covered=words.filter(w=>normalized.some(t=>t.includes(w))).length;
      const phrase=normalized.some(t=>t.includes(literal));
      const exact=phrase || (words.length>0 && covered===words.length);
      const center=ranks.length===2 && ranks[1].score>=ranks[0].score?1:0;
      const weight=(phrase?25:0)+covered*15+ranks[center].score+(ranks[1-center]?.score||0)*0.7;
      hits.push({first,center,weight,exact,ranks});
    }
    const memo=validPrefix(doc,saved) && saved.summary ? saved : null;
    const exactText=text=>norm(text).includes(literal) || (words.length && words.every(w=>norm(text).includes(w)));
    const memoryExact=memo && exactText(memoryText);
    const strength=memo ? memoryScore : 0;
    if(!hits.length && !strength) return;
    if(memo) {
      const ranked=memo.items.map(item=>{
        const body=itemText(item);
        return {item,rank:grade(body,terms).score+(exactText(body)?1000:0)};
      }).sort((a,b)=>b.rank-a.rank);
      const raw=hits.sort((a,b)=>Number(b.exact)-Number(a.exact)||b.weight-a.weight)[0];
      const rawOnly=raw && (raw.exact?!memoryExact:!strength);
      const turns=[];
      let position=ranked[0]?.item.refs[0]??messages[0]?.position??1;
      if(rawOnly) {
        const i=raw.first+raw.center;
        position=messages[i].position??i+1;
        const {role,text}=messages[i];
        const start=Math.max(0,raw.ranks[raw.center].anchor-35);
        turns.push({role,text:(start?"…":"")+text.slice(start,start+125)+(text.length>start+125?"…":"")});
      }
      matches.push({sessionId:row.id,project:row.project||"",source:row.source,position,turns,more:[],
        title:row.title,at:row.at,count:messages.length,summary:memo.summary,tags:sessionTags(memo.tags),
        items:ranked.map(({item})=>item),
        exact:!!(memoryExact||raw?.exact),score:Math.max(raw?.weight||0,strength)+(memoryExact?60:0)+score*0.35});
      return;
    }
    hits.sort((a,b)=>Number(b.exact)-Number(a.exact)||b.weight-a.weight||b.first-a.first);
    const leadHit=hits[0];
    if(timeline) {
      // Preserve early evidence as well as the latest mentions in long chats.
      const eligible=hits.filter(h=>h.exact===leadHit.exact).sort((a,b)=>a.first-b.first);
      if(eligible.length>16) clipped=true;
      hits.length=0;
      hits.push(...(eligible.length>16?[...eligible.slice(0,8),...eligible.slice(-8)]:eligible));
    }
    const excerpts=[];
    const seen=new Set();
    for(const hit of hits) {
      if((!timeline && excerpts.length===5) || hit.exact!==leadHit.exact) break;
      const turns=hit.ranks.map((rank,j)=>{
        const {role,text}=messages[hit.first+j];
        const length=j===hit.center?200:125;
        const start=Math.max(0,Math.min(rank.anchor-50,text.length-length));
        return {role,text:(start?"…":"")+text.slice(start,start+length).trim()+(start+length<text.length?"…":"")};
      });
      const key=JSON.stringify(turns);
      if(!timeline && seen.has(key)) continue;
      seen.add(key);
      const at=hit.first+hit.center;
      const m=messages[at];
      excerpts.push({position:m.position??at+1,at:m.at||row.at,estimated:!m.at,turns});
    }
    const [lead,...more]=excerpts;
    matches.push({sessionId:row.id,project:row.project||"",source:row.source,...lead,more,
      title:usable(row.title)&&!row.title.startsWith("<")?row.title:lead.turns[0].text.slice(0,44),
      exact:leadHit.exact,score:leadHit.weight+score*0.35});
  }
  // Bound concurrent filesystem and host requests. A superseded query
  // must not schedule further reads even when a host read ignores abort.
  async function worker() {
    while(shortlist.length) await inspect(shortlist.shift());
  }
  await Promise.all(Array.from({length:Math.min(3,shortlist.length)},worker));
  signal.throwIfAborted();
  matches.sort((a,b)=>byRank(a,b)||a.sessionId.localeCompare(b.sessionId));
  const full=matches.filter(m=>m.exact);
  const selected=full.length?full:matches;
  const highlight=full.length && words.length?words:tokens;
  if(timeline) {
    const events=selected.flatMap(row=>{
      if(row.summary) return [row];
      const {sessionId,project,source,title,more,position,at,estimated,turns}=row;
      return [{position,at,estimated,turns},...more].map(hit=>({sessionId,project,source,title,...hit}));});
    const time=event=>Number.isFinite(Date.parse(event.at))?Date.parse(event.at):Infinity;
    events.sort((a,b)=>time(a)-time(b)||a.sessionId.localeCompare(b.sessionId)||a.position-b.position);
    return {events,tokens:highlight,partial:!full.length,failed,clipped,unread};
  }
  return {matches:selected.slice(0,6),tokens:highlight,failed,partial:!full.length};
}
