import test from "node:test";
import assert from "node:assert/strict";
import { emptyState, TaskService } from "../src/core.js";
import { taskSessionTools } from "../src/session-tools.js";

async function setup() {
  let state = emptyState();
  const service = new TaskService(() => state, next => { state = next; });
  let sequence = 0;
  const command = (op, args) => service.mutate({
    op, args, revision: state.revision, requestId: "test-" + ++sequence,
  });
  const [search, create, status] = taskSessionTools(service).map(tool => input => tool.execute(input, {}));
  const { result: projectId } = await command("project.create", { name: "DSH" });
  return { service, command, projectId, search, create, status };
}

test("session can create and find tasks, then update the same records the panel uses", async () => {
  const { service, search, create, status } = await setup();
  const { tasks: [task] } = await create({
    project: "DSH", title: "修复 Windows 浏览器", description: "打开文件时复现", dueDate: "2026-12-11",
  });
  const { tasks: [child] } = await create({ parentId: task.id, title: "检查文件关联" });
  assert.equal(child.parentId, task.id);
  assert.equal(service.snapshot().tasks[0].description, "打开文件时复现");
  assert.equal((await search({ query: "WINDOWS", status: "open" })).tasks[0].id, task.id);
  await status({ id: task.id, status: "doing" });
  assert.equal(service.snapshot().tasks[0].status, "doing");
  await status({ id: task.id, status: "done" });
  assert.ok(service.snapshot().tasks[0].completedAt);
  assert.equal((await search({ query: "Windows", status: "open" })).tasks.length, 0);
});

test("session mutations reject unknown, archived and malformed targets", async () => {
  const { service, command, projectId, search, create, status } = await setup();
  await assert.rejects(create({ title: "无项目" }), /确认.*项目/);
  await assert.rejects(create({ title: "无效日期", project: "DSH", dueDate: "2026-02-30" }), /截止日期无效/);
  const { tasks: [task] } = await create({ title: "待办", project: "DSH" });
  await assert.rejects(status({ id: task.id, status: "invalid" }), /状态|status/);
  await command("project.update", { id: projectId, archived: true });
  const before = service.snapshot();
  assert.equal((await search({})).tasks.length, 0);
  await assert.rejects(status({ id: task.id, status: "doing" }), /归档/);
  assert.deepEqual(service.snapshot(), before);
});
