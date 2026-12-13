// One preview contract for cross-session analysis. The client selects positions;
// only the host constructs messages, binds their versions and chooses the model.
import { z } from "zod";
import { ask, digestOf, transcriptDigest } from "./insights.js";

const modes = {
  topic: "按实际研究对象而非字面重复归并主题，说明不同 Agent 提出的方案、选择依据、尝试结果及待核实处。区分无关对象。",
  cases: "按日期核对同一问题的失败、修复、重开和取消。只用同一工作区同一对象的用户反馈判断解决，列出支撑变化的前后出处，缺失则标记待核实。",
  review: "仅总结所给期间内的进展、经验、失败、改变和下一步。按成果而非消息数归组，标明助手自述、用户验收和证据不足。不要把助手建议变成用户任务。",
  profile: "从用户原话归纳工作习惯、长期偏好、纠正和适用边界。区分一次性指令与重复行为，不推断私人身份或敏感属性。新旧指令相反时并列证据。",
  workflow: "把本次操作改写为下次可复用的流程。明确用户目标和范围，按顺序将有依据的动作逐项输出，kind 必须为步骤，标题用动词开头，detail 写下次如何操作及检查，不要写成过去的工作汇报。可以从助手报告的操作提炼步骤，但这不代表用户验收。不要固化某次的版本号、提交数或测试数。保留用户限定的边界，不把未执行的部署等操作写入步骤，不猜测命令。若只有进度信息而无可复用动作，请仅列待核实项。",
  experience: "提炼可迁移的经验、偏好、做法和失败教训。交代场景、原因、尝试、可验证结果和适用条件，跳过闲聊和临时指令。",
  conflicts: "对照已选规则，找重复、范围差异、相反要求和可能过期的做法。每项至少引用两条卡片，说明合并或保留的理由，不替用户决定。",
  recommend: "结合当前会话，在提供的记忆中选出真正相关的内容。每项都要引用会话及对应卡片，写出适用条件和可能不适用的地方。"
};
const instruction = "仅输出 JSON 对象 {\"items\":[{\"kind\":\"经验\",\"title\":\"标题\",\"detail\":\"归纳\",\"refs\":[1,2]}]}。最多8项，每项标题不超过70字，正文不超过400字，refs 引用1至6个原始编号。kind 限于经验、偏好、步骤、进展、已验证、失败、待核实、冲突、建议。按会话编号和工作区编号区分来源。助手自述只能算进展或建议。只有用户明确肯定才能标已验证。不要把提问当作结论。没有证据则返回空数组。";
const item = z.object({
  kind:z.enum(["经验","偏好","步骤","进展","已验证","失败","待核实","冲突","建议"]),
  title:z.string().trim().min(1).max(70), detail:z.string().trim().min(1).max(400),
  refs:z.array(z.number().int().positive()).min(1).max(6),
});
export const synthesisSchema = z.object({
  key:z.string().length(64), at:z.string(), items:z.array(item).max(8),
  origins:z.array(z.object({digest:z.string().length(64),sessionId:z.string().optional(),
    position:z.number().int().nonnegative().optional(),project:z.string().optional(),cardId:z.string().optional()})).max(48).optional()
});
const inputSchema = z.object({
  mode:z.enum(Object.keys(modes)),
  refs:z.array(z.object({sessionId:z.string().min(1).max(4096), position:z.number().int().nonnegative()})).max(36).default([]),
  cards:z.array(z.string().min(1).max(4096)).max(12).default([]),
});
function numberFor(map,key) {
  if (!map.has(key)) map.set(key,map.size+1);
  return map.get(key);
}
const clipped = text => text.length <= 720 ? text : text.slice(0,420)+" … "+text.slice(-295);
export async function prepareSynthesis(input, data, selection, read, signal) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw Error("请重新选择分析材料。");
  const {mode,refs,cards} = parsed.data;
  if (!selection?.provider || !selection.model) throw Error("请先配置 DSH 默认模型，或继续使用本地整理。");
  if (mode === "conflicts" ? refs.length || cards.length<2 :
      mode === "recommend" ? !refs.length || !cards.length : !refs.length || cards.length)
    throw Error("所选材料不符合分析类型。");
  const sessions = new Map(), projects = new Map(), ids = new Map(), seen = new Set();
  const evidence = [], origins = [];
  for (const {sessionId,position} of refs) {
    signal.throwIfAborted();
    const key=JSON.stringify([sessionId,position]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!sessions.has(sessionId)) {
      const row = await read(sessionId);
      if (!row || row.id !== sessionId) throw Error("会话已不可用，请刷新。");
      sessions.set(sessionId,{row,digest:transcriptDigest(row)});
    }
    const {row,digest}=sessions.get(sessionId);
    const m=row.messages.find((m,i)=>(m.position ?? i+1)===position);
    if (!m || !m.text.trim() || (mode==="profile" && m.role!=="user")) throw Error("原文或发言角色不匹配，请重新选择。");
    evidence.push({id:evidence.length+1,session:numberFor(ids,sessionId),workspace:numberFor(projects,row.project||sessionId),
      source:row.source,role:m.role,at:m.at||row.at,text:clipped(m.text)});
    origins.push({sessionId,position,digest,project:row.project});
  }
  const workspace = new Set();
  for (const id of new Set(cards)) {
    const card=data.memory?.cards.find(c=>c.id===id);
    if (!card?.scope || data.memory.draft?.proposals.some(p=>p.replace===id))
      throw Error("仅允许使用有效的全局或项目记忆，不能发送私有、待替换或归档记录。");
    if (card.scope!=="*") workspace.add(card.scope);
    if (workspace.size>1 || (mode==="recommend" && card.scope!=="*" &&
        (projects.size!==1 || !projects.has(card.scope)))) throw Error("不能跨工作区混用项目记忆。");
    evidence.push({id:evidence.length+1,role:"memory",scope:card.scope==="*"?"global":"project",
      at:card.at,text:card.title+"\n"+card.detail});
    origins.push({cardId:id,digest:digestOf(card)});
  }
  if (mode==="conflicts" && evidence.length<2) throw Error("请至少选择两条不同的记忆。");
  const payload={mode,evidence};
  const key=digestOf([instruction,modes[mode],payload,origins,selection.provider,selection.model]);
  const saved=data.syntheses?.find(s=>s.key===key);
  return {key,model:selection.model,provider:selection.provider,payload,origins,
    cached:saved ? validateItems(saved.items,payload) : undefined,at:saved?.at};
}

function validateItems(items,{mode,evidence}) {
  for (const row of items) {
    const cited=row.refs.map(id=>evidence[id-1]);
    if (cited.some(e=>!e) || new Set(row.refs).size!==row.refs.length) throw Error("归纳含无效引用，未保存。");
    const users=cited.filter(e=>e.role==="user");
    if (row.kind==="已验证" && !users.some(e=>/通过|成功|解决了|可以了|正常了|works now|passed/i.test(e.text) &&
      !/[?？]|未通过|不通过|没有|没通过|如果|失败|还没|未成功|不成功|没解决|未解决|not |是否/i.test(e.text)))
      throw Error("缺少明确用户验收依据，未保存。");
    if ((row.kind==="偏好" && !users.length) || (mode==="conflicts" && cited.length<2) ||
        (mode==="recommend" && (!cited.some(e=>e.role==="memory") || !cited.some(e=>e.session))))
      throw Error("缺少该结论需要的来源，未保存。");
    if (mode==="cases" && new Set(cited.map(e=>e.workspace)).size>1) throw Error("问题状态不能混用不同工作区的证据。");
  }
  return items;
}

export async function synthesize(runtime,selection,preview,signal) {
  const text=await ask(runtime,selection,modes[preview.payload.mode]+instruction,preview.payload,signal);
  let items;
  try { items=z.array(item).max(8).parse(JSON.parse(text).items); }
  catch { throw Error("模型返回格式异常，未保存，请重新尝试。"); }
  return validateItems(items,preview.payload);
}
