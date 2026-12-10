/** DSH agent tools backed by the same TaskService as the task panel. */
import { randomUUID } from "node:crypto";
import { z } from "zod";

const status = z.enum(["todo", "doing", "done"]);
const text = z.string();
const taskFields = z.strictObject({
  id: text,
  title: text,
  project: text,
  status,
  parentId: text.optional(),
  dueDate: text.optional(),
  important: z.boolean(),
  urgent: z.boolean(),
});
const resultSchema = z.strictObject({
  tasks: z.array(taskFields),
  projects: z.array(text).optional(),
  more: z.boolean().optional(),
  message: text.optional(),
});

function jsonSchema(schema) {
  const { $schema, ...definition } = z.toJSONSchema(schema);
  return definition;
}

function tool(name, description, args, run) {
  return {
    name,
    description,
    parameters: jsonSchema(args),
    output: {
      schema: jsonSchema(resultSchema),
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
    },
    async execute(input, { signal }) {
      signal?.throwIfAborted();
      const parsed = args.safeParse(input);
      if (!parsed.success) throw Error("任务工具参数无效：" + parsed.error.issues.map(issue => issue.path.join(".")).join("、"));
      return run(parsed.data, signal);
    },
  };
}

function activeProjects(state) {
  return new Map(state.projects.filter(project => !project.archivedAt).map(project => [project.id, project]));
}

function taskSummary(task, projects) {
  const parent = task.parentId ? { parentId: task.parentId } : {};
  return {
    id: task.id,
    title: task.title,
    project: projects.get(task.projectId).name,
    status: task.status,
    ...parent,
    ...(task.dueDate ? { dueDate: task.dueDate } : {}),
    important: task.important,
    urgent: task.urgent,
  };
}

const key = value => value.trim().toLowerCase();

export function taskSessionTools(service) {
  const mutate = (revision, op, args, signal) =>
    service.mutate({ requestId: randomUUID(), revision, op, args }, signal);

  return [
    tool("task_manager_search",
      "查询任务管理插件中的未归档项目和任务。可按项目名、标题关键词和状态筛选。回复今天先做什么时，可用截止日期、重要性和紧急程度排序。修改任务前先查询；有多个合理候选时让用户选择，切勿猜测任务 ID。",
      z.strictObject({
        project: text.optional().describe("项目全名，可省略"),
        query: text.optional().describe("任务标题关键词，可省略"),
        status: z.enum(["todo", "doing", "done", "open"]).optional().describe("open 表示待办或进行中；省略表示全部状态"),
      }),
      ({ project, query, status: filter }) => {
        const state = service.snapshot();
        const projects = activeProjects(state);
        const terms = key(query ?? "");
        const tasks = state.tasks.filter(task => {
          const owner = projects.get(task.projectId);
          return owner && (!project || key(owner.name) === key(project)) &&
            (!filter || (filter === "open" ? task.status !== "done" : task.status === filter)) &&
            key(task.title).includes(terms);
        });
        tasks.sort((a, b) =>
          Number(key(b.title) === terms) - Number(key(a.title) === terms) ||
          Number(a.status === "done") - Number(b.status === "done") ||
          (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") ||
          Number(b.important && b.urgent) - Number(a.important && a.urgent));
        return {
          projects: [...projects.values()].slice(0, 50).map(project => project.name),
          more: tasks.length > 30 || projects.size > 50,
          tasks: tasks.slice(0, 30).map(task => taskSummary(task, projects)),
        };
      }),
    tool("task_manager_create",
      "用户明确要求记录待办时，在任务管理插件新建一条待办或子任务。使用明确的项目全名；没有项目且没有父任务时先问用户。只保存与任务相关的简短背景。",
      z.strictObject({
        title: text,
        project: text.optional().describe("顶层任务需要项目全名。子任务可沿用父任务项目"),
        parentId: text.optional().describe("可选。由 task_manager_search 返回的顶层任务 ID"),
        description: text.optional(),
        dueDate: text.optional().describe("具体截止日期，YYYY-MM-DD"),
      }),
      async ({ title, project, parentId, description, dueDate }, signal) => {
        const state = service.snapshot();
        const projects = activeProjects(state);
        const parent = parentId === undefined ? null : state.tasks.find(task => task.id === parentId);
        if (parentId !== undefined && (!parent || parent.parentId !== null)) throw Error("请选择有效的顶层任务");
        if (project === undefined && !parent) throw Error("请先确认新任务所属的项目");
        const owner = parent ? projects.get(parent.projectId) :
          [...projects.values()].find(item => key(item.name) === key(project));
        if (!owner || (project !== undefined && key(project) !== key(owner.name)))
          throw Error("指定项目不可用，或与父任务所属项目不一致");
        const result = await mutate(state.revision, "task.create",
          { projectId: owner.id, parentId, title, description, dueDate }, signal);
        return { tasks: [taskSummary(result.state.tasks.find(task => task.id === result.result), projects)] };
      }),
    tool("task_manager_set_status",
      "按任务 ID 设置一条任务的状态。todo=待办，doing=进行中，done=完成。使用查询结果中的 ID；用户指代不明确或有多个候选时先询问。",
      z.strictObject({ id: text, status }),
      async ({ id, status: nextStatus }, signal) => {
        const state = service.snapshot();
        const projects = activeProjects(state);
        const current = state.tasks.find(task => task.id === id && projects.has(task.projectId));
        if (!current) throw Error("该任务不存在或所属项目已归档，请重新查询");
        if (current.status === nextStatus)
          return { tasks: [taskSummary(current, projects)], message: "任务已经是这个状态" };
        const { state: updated } = await mutate(state.revision, "task.update", { id, status: nextStatus }, signal);
        return { tasks: [taskSummary(updated.tasks.find(task => task.id === id), projects)] };
      }),
  ];
}
