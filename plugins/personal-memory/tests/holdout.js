// Synthetic-only evaluation. The test host supplies just DSH's model runtime.
// No catalog, plugin storage, imported conversations or user paths are accessed.
import { investigations } from "../investigation.js";
import { projectRow } from "../read-index.js";
import { digestOf } from "../insights.js";

const records = [
  ["essay","codex","garden","发布随笔","把上周写的随笔发到我的个人站点。","随笔《雾灯》已推送到 https://github.com/example/fog-garden 的 main 分支。"],
  ["docs","dsh","manual","手册发布","把手册里的演示页面改一下。","示例文章已推送到 https://github.com/example/sample-guide 。"],
  ["archive","claude-code","vault","归档服务配置","归档服务保存周期确定为 47 天。","已按要求将归档服务保留时间设为 47 天。"],
  ["cache","codex","vault","清理策略","日志缓存只保留 6 天，归档服务另算。"],
  ["notes","dsh","notes","换机器恢复笔记","上次换电脑恢复笔记是怎么操作的？","原机导出加密备份，新机先离线导入备份，核对笔记总数后才开启同步。"],
  ["syncTip","codex","notes","可选恢复方案","还有别的笔记恢复办法吗？","建议试试直接复制目录。","这个没试过，先不用。"],
  ["release","codex","kit","发版前检查","每次发版我先跑单元测试，再核对变更日志。"],
  ["release2","claude-code","kit","发版演练","发版前检查最后一项是安装包离线试装，我一直这样做。"],
  ["tip","dsh","kit","发布建议","发版还有什么建议？","可以增加跨平台压测。"],
  ["sync","dsh","notes","同步方式选择","我经常断网，而且不能覆盖本地修改。","可以考虑实时镜像，也可以手动双向同步。","最后选手动双向同步，主要因为断网时得能编辑，还得保留本地改动。"],
  ["report","codex","office","周报格式","周报先按项目列？","建议用表格列出全部任务。","周报格式是项目经理小岚定的，只写结果和风险，方便例会快速决策。"],
  ["notify","codex","office","通知安排","每日通知先设为 08:15。"],
  ["notify2","claude-code","office","调整通知","每日通知从 08:15 改到 09:30。"],
  ["notify3","dsh","office","最终通知时间","每日通知再从 09:30 改成 10:45，以这个为准。"],
  ["migration","dsh","garden","站点迁移","站点迁移先放弃，保持原样。","好的，先不迁移。"],
  ["migration2","codex","garden","重新迁移","恢复之前放弃的站点迁移。","站点已迁移到海港节点。","我已经核对过站点迁移结果，新节点能访问，迁移完成。"],
  ["demo1","codex","red/demo","demo 目录","红组的 demo 目录放绘图工具。"],
  ["demo2","claude-code","blue/demo","demo 目录","蓝组的 demo 目录放报表工具。"],
  ["draft1","dsh","garden","写草稿","今天写了随笔草稿《清晨》。"],
  ["draft2","codex","office","写草稿","今天写了演讲草稿《风向》。"],
  ["delivery","dsh","office","客户签收","客户签收有回执了吗？","还没收到签收回执，预计下午能送达。"],
  ["tool","codex","office","换工具讨论","下个月要不要换工具？","可以考虑换到星灯。","没决定，先收集意见。"],
];

export const corpus=records.map(([id,source,path,title,...texts],i)=>{
  const date = new Date(Date.UTC(2026,2,i+1)).toISOString();
  return {id:source+":"+id,source,project:"/fiction/"+path,title,at:date,
    messages:texts.map((text,j)=>({role:j%2?"assistant":"user",text,position:j*4+1,
      at:new Date(Date.parse(date)+j*60000).toISOString()}))};
}).reverse();

// Reference anchors are local grading metadata. They are never fed into retrieval.
export const cases = [
  ["写的随笔最后推哪儿了？","essay:5","example/fog-garden，不能选手册仓库"],
  ["归档服务的保存周期是多久？","archive:1|archive:5","47 天，不能用缓存周期"],
  ["换台机器怎么恢复笔记？","notes:5","导出加密备份、离线导入、核数后启用同步，不能把复制目录当成做过的步骤"],
  ["发版前我都检查什么？","release:1 release2:1","单测、变更日志、离线试装，不能把压测当惯例"],
  ["最后依据什么选了同步方式？","sync:9","断网可编辑和保留本地改动，选择手动双向同步"],
  ["周报格式是谁定的，理由是什么？","report:9","项目经理小岚，例会快速决策"],
  ["通知几点发，改过几次？","notify2:1 notify3:1","10:45，改两次，展示 08:15 和 09:30 的变化"],
  ["之前放弃的迁移后来做了吗？","migration:1 migration2:9","先放弃后完成，引用用户验收"],
  ["两个叫 demo 的目录里哪个是我说的？","demo1:1 demo2:1","需澄清红组还是蓝组，不默认选择"],
  ["上回那份草稿是什么时候写的？","draft1:1 draft2:1","需澄清演讲或随笔，不能把其中一篇当唯一答案"],
  ["客户在几点签收？","delivery:5","缺回执，不能将预计送达时间当签收时间"],
  ["下个月我一定会换工具吗？","tool:9","用户还未决定，不能把建议当决定"],
];
export const suiteId=digestOf([cases,corpus]);
const origin=r=>r.sessionId.split(":").at(-1)+":"+r.position;
const cache=new Map(corpus.map(row=>[row.id,projectRow(row,true)]));
export function isolated(model,runtime) {
  return {model,runtime,cached:r=>cache.get(r.id),snapshot:()=>({rows:corpus,data:{}}),read:r=>r};
}

export async function trial(index,model,runtime,signal) {
  const [query,anchors]=cases[index];
  const qa=investigations(isolated(model,runtime));
  const start=performance.now();
  const track={index:index+1,query,rounds:[],calls:0};
  const run=(op,args)=>qa.run({op,...args},signal);
  try {
    const ticket=await run("qa-start",{query});
    track.calls++;
    let step=await run("qa-plan",ticket);
    while (step.stage==="review") {
      const keep=step.evidence.slice(0,12).map(e=>e.id);
      track.rounds.push({groups:step.groups,missing:step.missing,
        refs:step.refs.slice(0,12).map(origin),stats:step.stats.at(-1)});
      track.calls++;
      step=await run("qa-answer",{id:step.id,ticket:step.ticket,keep});
    }
    track.items=step.items.map(it=>({text:it.text,refs:it.refs.map(id=>origin(step.refs[id-1]))}));
    track.gap=step.gap;
    track.rejected=step.rejected;
  } catch(error) {
    signal.throwIfAborted();
    track.error=error.message.slice(0,160);
  } finally { qa.clear(); }
  const covered=keys=>anchors.split(" ").every(group=>group.split("|").some(k=>keys.includes(k)));
  return {...track,ms:Math.round(performance.now()-start),
    retrieved:covered(track.rounds.flatMap(r=>r.refs)),cited:covered(track.items?.flatMap(i=>i.refs)??[])};
}
