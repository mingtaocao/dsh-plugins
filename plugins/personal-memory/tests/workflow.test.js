import { openIndex, timelineIndex } from "../read-index.js";
import { transcriptDigest } from "../insights.js";
import { mkdtemp, mkdir, writeFile, appendFile, rename, rm, symlink } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { defaultRoots, localCatalog } from "../local.js";
import { install } from "../index.js";
import { relatedCards } from "../recap.js";

const item = (title, scope = "") => ({ category: "rule", title, detail: "测试规则", scope });
const card = id => ({ ...item(id), id, at: "2026-01-01", evidence: [] });

async function fixture(seed = {}, model, local = localCatalog([]), store) {
  let endpoint, data, writes=0;
  const tools = {};
  await install({
    storageDomain: { open({ global: { schema, initial } }) {
      data = schema.parse({ ...initial, ...seed });
      return { global: { get: () => data, set: value => { data = schema.parse(value); writes++; } } };
    } },
    connection: { fetch: { register: config => { endpoint = config.fetch; } } },
    effect: run => run(),
    get: key => model?.[key],
    inject: ([service], run) => {
      if (service === "sessionQuery" && model?.sessionQuery) run({ sessionQuery: model.sessionQuery, effect() {} });
      if (service === "tools") run({ tools: { register: def => { tools[def.name] = def; } } });
    },
  }, local, store);
  async function call(op, args = {}) {
    const response = await endpoint(new Request("http://localhost/", {
      method: "POST", body: JSON.stringify({ op, ...args }),
    }));
    const result = await response.json();
    if (!result.ok) throw Error(result.error);
    return result.value;
  }
  return { writes:()=>writes, snapshot:()=>structuredClone(data), call, tools, recall: cwd => tools.personal_memory_recall.execute({ query: "测试" },
    { agent: { session: { header: { cwd } } } }) };
}

test("recall is independent of import permission and limited to exact cwd plus global", async () => {
  const { call, recall } = await fixture({ includeImports: true, memory: { cards: [card("旧")], seen: {} } });
  for (const scope of ["*", "/work", "/work/other"]) await call("memory-create", { item: item(scope, scope) });
  assert.equal((await recall("/work")).enabled, false);
  await call("memory-permission", { enabled: true });
  const rows = (await recall("/work")).items;
  assert.deepEqual(rows.map(row => row.scope), ["/work", "*"]);
  assert.ok(!("evidence" in rows[0]));
  assert.deepEqual((await recall("/other")).items.map(row => row.scope), ["*"]);
});

test("message creation, groups, rollback and backup round trip", async () => {
  const session = { id: "codex:1", title: "例", source: "codex", project: "", at: "",
    messages: [{ role: "user", text: "原话", at: "" }] };
  const { call } = await fixture({ sessions: [session], allowRecall: true, includeImports: true });
  const args = { item: item("规则"), ref: { sessionId: session.id, position: 1 } };
  const { cards: [created] } = await call("memory-create", args);
  assert.equal(created.evidence[0].excerpt, "原话");
  await assert.rejects(call("memory-create", args), /相同记忆/);
  const id = created.id;
  await call("memory-bundle", { bundle: { name: "组合", ids: [id] } });
  const edited = await call("memory-edit", { item: { ...item("修订"), id } });
  const reverted = await call("memory-rollback", { id, savedAt: edited.history[0].savedAt });
  assert.equal(reverted.cards[0].title, "规则");
  const file = await call("backup");
  const preview = await call("restore-preview", { file });
  assert.deepEqual((await call("memory-remove", { id })).bundles, []);
  await assert.rejects(call("restore", { file, revision: preview.revision }), /变化/);
  await call("restore", { file, revision: (await call("restore-preview", { file })).revision });
  const after = await call("memory-get");
  assert.equal(after.allowRecall, false);
  assert.equal(after.bundles[0].ids[0], id);
  assert.equal((await call("backup")).data.includeImports, false);
  file.data.sessions = [];
  await assert.rejects(call("restore-preview", { file }), /损坏/);
});

test("rank older rules without revealing private or unrelated workspace records", () => {
  const cards = Array.from({ length: 40 }, (_, i) => ({ ...card("条目" + i), scope: "*" }));
  cards.push({ ...card("开发规范"), scope: "/a" }, card("开发规范"), { ...card("规范"), scope: "/b" });
  const refs = new Map([["m1", { excerpt: "开发规范" }]]);
  assert.deepEqual(relatedCards(cards, refs, new Set(["/a"])).map(c => c.scope), ["/a"]);
  assert.deepEqual(relatedCards(cards, refs, new Set(["/a", "/b"])), []);
});

test("deferred reviews survive reload and only close the batch on final decision", async () => {
  const { call } = await fixture({ memory: { cards: [], seen: {}, draft: { id: "draft", proposals: [card("a"), card("b")],
    seen: { message: "digest" }, scanned: 1, remaining: 0, unreadable: 0, model: "mock" } } });
  const review = { id: "draft", items: [card("a")], later: [{ ...card("b"), detail: "已修订" }] };
  await call("memory-save", { review });
  const { draft, cards } = await call("memory-get");
  assert.equal(cards.length, 1);
  assert.equal(draft.proposals[0].detail, "已修订");
  assert.deepEqual((await call("backup")).data.memory.seen, {});
  await assert.rejects(call("memory-save", { review }), /变化/);
  await call("memory-save", { review: { id: draft.id, items: [] } });
  assert.equal((await call("backup")).data.memory.seen.message, "digest");
});

test("summary and extraction have distinct previews, validated before model calls", async () => {
  const id = "codex:sample";
  const messages = [{ role: "user", text: "请记住使用中文", at: "" }, { role: "assistant", text: "好的", at: "" }];
  const calls = [];
  const model = {
    agentDefaultModel: { currentSelection: () => ({ provider: "test", model: "mock" }) },
    llm: { prepareCall: async () => ({
      async *stream({ messages, tools }) {
        calls.push(JSON.parse(messages[1].content[0].text));
        const output = { items: [{ category: "rule", title: "语言", detail: "使用中文", evidence: ["m1"] }] };
        yield { type: "text-delta", text: tools.length ? JSON.stringify(output) : JSON.stringify({
          summary: "中文偏好", topics: ["语言"], facts: [{kind:"偏好", text:"中文", position:1},
            {kind:"已验证", text:"不能信任助手自述", position:2}, {kind:"问题", text:"越界", position:99}] }) };
        yield { type: "finish", reason: { kind: "stop" } };
      },
    }) },
  };
  const { call } = await fixture({ sessions: [{ id, title: "测试", at: "", source: "codex", project: "", messages }] }, model);
  const preview = await call("summary-preview", { id });
  assert.equal(preview.messages.length, 2);
  await assert.rejects(call("summary-generate", { id, previewId: "invalid" }), /预览/);
  const sessionIds = [id];
  const { previewId } = await call("memory-preview", { sessionIds });
  await assert.rejects(call("memory-generate", { sessionIds, previewId }), /确认/);
  assert.equal(calls.length, 0);
  const result = await call("summary-generate", { id, previewId: preview.previewId });
  assert.equal(result.summary, "中文偏好");
  assert.equal(result.facts.length, 1);
  await call("summary-generate", { id, previewId: preview.previewId });
  assert.equal(calls.length, 1);
  assert.deepEqual((await call("open", {id})).overview.analysis, result);
  const { draft } = await call("memory-generate", { sessionIds, previewId, includeExternal: true });
  assert.equal(draft.proposals[0].title, "语言");
  assert.deepEqual(calls[1].messages.map(m => m.role), ["user"]);
});

test("same-scope conflict needs explicit replacement and keeps the old version", async () => {
  const old = { ...card("old"), scope: "*", title: "格式" };
  const proposal = { ...card("new"), title: "格式", detail: "改用 Markdown" };
  const { call } = await fixture({ memory: { cards: [old], seen: {}, draft: { id: "d", proposals: [proposal],
    seen: {}, scanned: 1, remaining: 0, unreadable: 0, model: "mock" } } });
  const review = { id: "d", items: [{ ...proposal, scope: "*" }] };
  await assert.rejects(call("memory-save", { review }), /同名/);
  review.items[0].target = old.id;
  const after = await call("memory-save", { review });
  assert.equal(after.cards.length, 1);
  assert.equal(after.cards[0].id, old.id);
  assert.equal(after.cards[0].detail, proposal.detail);
  assert.equal(after.history[0].card.detail, old.detail);
});

test("resolve host directories on Windows and macOS including configured homes", () => {
  const win = defaultRoots("C:\\Users\\小明", {}, path.win32);
  assert.equal(win[0].dir, "C:\\Users\\小明\\.claude\\projects");
  assert.equal(win[1].dir, "C:\\Users\\小明\\.codex\\sessions");
  const mac = defaultRoots("/Users/test", {}, path.posix);
  assert.equal(mac[0].dir, "/Users/test/.claude/projects");
  assert.equal(mac[2].dir, "/Users/test/.codex/archived_sessions");
  const custom = defaultRoots("/Users/test", { CLAUDE_CONFIG_DIR: "/Volumes/a", CODEX_HOME: "/Volumes/b" }, path.posix);
  assert.equal(custom[0].dir, "/Volumes/a/projects");
  assert.equal(custom[1].dir, "/Volumes/b/sessions");
});

async function sandbox(t) {
  const home = await mkdtemp(path.join(tmpdir(), "memory-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return defaultRoots(home, {});
}
const line = (sessionId, content) => JSON.stringify({
  type: "user", sessionId, cwd: "C:\\work", timestamp: "2026-01-01", message: { content },
}) + "\r\n";

test("Claude logs are live, deduplicated, searchable and never become imported data", async t => {
  const roots = await sandbox(t);
  const dir = path.join(roots[0].dir, "C--work");
  const file = path.join(dir, "conversation.jsonl");
  await mkdir(path.join(dir, "subagents"), { recursive: true });
  await writeFile(file, line("sample", "本机测试") + "{incomplete}\n");
  await writeFile(path.join(dir, "subagents", "foo.jsonl"), line("hidden", "子代理"));
  await writeFile(path.join(dir, "agent-other.jsonl"), line("hidden", "其他"));
  const { call, tools } = await fixture({ includeImports: true }, undefined, localCatalog(roots));
  const list = await call("list");
  assert.equal(list.overall, 1);
  assert.equal(list.localDirectories[0].partial, 1);
  assert.equal(list.localDirectories[1].state, "missing");
  const [row] = list.rows;
  assert.equal(row.local, true);
  assert.equal(row.project, "C:\\work");
  const id = row.id;
  assert.equal((await call("search", { query: "本机测试" })).total, 1);
  const result = await tools.personal_memory_search.execute({ query: "本机测试" },
    { agent: { session: { header: { cwd: "C:\\work" } } } });
  assert.equal(result.hits.length, 0);
  await call("save", { id, note: "收藏" });
  assert.equal((await call("list", { saved: true })).total, 1);
  assert.equal((await call("backup")).data.sessions.length, 0);
  await appendFile(file, line("sample", "记住这个要求"));
  await call("rescan");
  assert.equal((await call("open", { id })).rows.length, 2);
  assert.equal((await call("memory-candidates", { sessionId: id })).rows[0].pending, 2);
  const preview = await call("memory-preview", { sessionIds: [id] });
  assert.equal(preview.external, true);
  assert.equal(preview.scanned, 2);
  await call("import", { source: "claude-code", raw: line("sample", "旧副本") });
  assert.equal((await call("list")).total, 1);
  assert.equal((await call("open", { id })).title, "本机测试");
  await rename(file, file + ".old");
  await call("rescan");
  assert.equal((await call("open", { id })).title, "旧副本");
});

test("Codex nested and archived sessions are discovered, child threads are excluded", async t => {
  const roots = await sandbox(t);
  for (const [index, root] of roots.entries()) {
    if (!index) continue;
    const dir = path.join(root.dir, "2026", "09", "06");
    await mkdir(dir, { recursive: true });
    for (const child of [true, false]) {
      const id = index + "-" + child;
      await writeFile(path.join(dir, "rollout-" + id + ".jsonl"), [
        { type: "session_meta", payload: { id, cwd: "/Users/a/demo", source: child ? { subagent: {} } : "cli" } },
        { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "测试" }] } },
      ].map(row => JSON.stringify(row)).join("\n"));
    }
  }
  const { rows } = await localCatalog(roots).list();
  assert.deepEqual(rows.map(row => row.id), ["codex:1-false", "codex:2-false"]);
});

test("symlinks inside a log tree do not expand the scanned roots", { skip: process.platform === "win32" }, async t => {
  const roots = await sandbox(t);
  const dir = roots[0].dir;
  await mkdir(dir, { recursive: true });
  const outside = path.join(dir, "..", "outside.jsonl");
  await writeFile(outside, line("elsewhere", "other"));
  await symlink(outside, path.join(dir, "link.jsonl"));
  assert.equal((await localCatalog(roots).list()).rows.length, 0);
});

test("project timeline joins agents only for the selected path", async () => {
  const sessions = ["codex", "claude-code", "chatgpt"].map((source, i) => ({
    id: source + ":example", source, title: "测试", at: "2026-12-0" + (i + 1),
    project: i === 2 ? "/b/demo" : "/a/demo", messages: [{role:"user",text:"下一步做什么",at:""}],
  }));
  const { call } = await fixture({ sessions });
  const value = await call("discover", { project: "/a/demo" });
  assert.deepEqual(value.sessions.map(row => row.source), ["claude-code","codex"]);
  assert.equal(value.items[0].refs.length,2);
});

test("automatic analysis is off by default, pinned to a provider/model, scoped and disabled by restore", async () => {
  const sessions = ["codex", "claude-code"].map(source => ({
    id: source + ":sample", title:"讨论", source, project: "", at: "", messages:[{role:"user", text: source, at:""}],
  }));
  const calls = [];
  let model = "test";
  const { call } = await fixture({ sessions }, {
    agentDefaultModel: {currentSelection: () => ({ provider: "mock", model })},
    llm: { prepareCall: async () => ({ async *stream({messages}) {
      calls.push(JSON.parse(messages[1].content[0].text));
      yield {type:"text-delta",text:JSON.stringify({summary:"测试",topics:[],facts:[]})};
      yield {type:"finish"};
    } }) },
  });
  assert.equal((await call("auto-step")).processed,0);
  await assert.rejects(call("auto-settings",{sources:["codex"],provider:"unknown",model}),/重新授权/);
  await call("auto-settings",{sources:["claude-code"],provider:"mock",model});
  model = "other";
  assert.equal((await call("auto-status")).paused,true);
  assert.equal((await call("auto-step")).processed,0);
  model = "test";
  assert.equal((await call("auto-step")).processed,1);
  assert.equal((await call("auto-step")).processed,0);
  assert.deepEqual(calls.map(messages=>messages[0].text),["claude-code"]);
  const file = await call("backup");
  const {revision} = await call("restore-preview",{file});
  await call("restore",{file,revision});
  assert.deepEqual((await call("auto-status")).sources,[]);
  assert.equal((await call("auto-status")).cached,1);
  assert.equal((await call("clear-analyses")).cached,0);
  assert.equal((await call("list")).overall,2);
});

test("40 sessions: first paint precedes reads, duplicate requests share 30 jobs, only changes reread", async () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({
    id: "codex:" + i, source: "codex", title: "记录" + i, at: "", project: "/demo", local: true,
  }));
  let reads = 0, version = 1;
  const messages = [{ role: "user", text: "下一步发布", at: "" }];
  const local = {
    list: async () => ({ rows }), stamp: id => id === "codex:0" ? version : 1,
    read: async id => {
      reads++;
      return { ...rows.find(r => r.id === id), messages: id === "codex:0" && version === 2 ?
        [{ ...messages[0], text: "下一步回滚" }] : messages };
    },
  };
  const analyses = [{ id: "codex:0", digest: transcriptDigest({ messages }), summary: "先发布",
    facts: [], topics: [], seen: {}, remaining: 0, at: "", model: "test" }];
  const { call } = await fixture({ analyses }, undefined, local);
  const first = await call("discover", { fast: true });
  assert.equal(first.pending, 30);
  assert.equal(first.sessions.length, 30);
  assert.equal(first.sessions[0].title, "记录0");
  assert.equal(reads, 0);
  const [a,b] = await Promise.all([call("discover"), call("discover", { project: "/demo" })]);
  const { brief, ...shared } = b;
  assert.deepEqual(a, shared);
  assert.equal(brief.sources.codex, 40);
  assert.equal(a.sessions[0].summary, "先发布");
  assert.equal(reads, 30);
  assert.deepEqual(await call("discover", { project: "/demo", fast: true }), b);
  assert.equal(reads, 30);
  version++;
  const changed = await call("discover");
  assert.equal(reads, 31);
  assert.equal(changed.sessions[0].summary, undefined);
  assert.equal(changed.sessions[0].facts[0].text, "下一步回滚");
  rows.shift();
  assert.equal((await call("discover")).sessions[0].id, "codex:1");
});

test("SQLite survives restart, filters search and discards changed or removed log data", async t => {
  const roots = await sandbox(t);
  const home = path.dirname(roots[0].dir);
  await mkdir(roots[0].dir, { recursive: true });
  const file = path.join(roots[0].dir, "a.jsonl");
  await writeFile(file, line("one", "开始") + line("one", "下一步发布"));
  let store = await openIndex(home);
  assert.ok(store.status().path);
  const first = await localCatalog(roots, store).list();
  assert.equal(first.rows.length, 1);
  store.close();
  store = await openIndex(home);
  t.after(() => store.close());
  let writes = 0, reads = 0;
  const local = localCatalog(roots, { ...store, set(...args) { writes++; store.set(...args); } });
  const read = local.read;
  local.read = (...args) => { reads++; return read(...args); };
  const { call } = await fixture({}, undefined, local, store);
  assert.equal((await call("discover")).items[0].text, "下一步发布");
  assert.equal(writes, 0);
  assert.equal((await call("search", { query: "从未出现" })).total, 0);
  assert.equal(reads, 0);
  for (const query of ["发布", "发", "开始", "开始 发布"]) assert.equal((await call("search", { query })).total, 1);
  assert.equal(reads, 4);
  await appendFile(file, line("one", "下一步撤销"));
  await call("rescan");
  assert.equal((await call("discover")).items[0].text, "下一步撤销");
  assert.equal(reads, 4);
  await call("index-rebuild");
  assert.equal((await call("discover")).items[0].text, "下一步撤销");
  await rename(file, file + ".old");
  await call("rescan");
  assert.equal((await call("discover")).total, 0);
  assert.equal(store.status().entries, 0);
});

test("knowledge-only restore validates checksum and revision, keeps imported sources and resets recall", async () => {
  const session = { id: "codex:1", title: "例", source: "codex", project: "", at: "",
    messages: [{ role: "user", text: "不应备份", at: "" }] };
  const { call } = await fixture({ sessions: [session], includeImports: true, allowRecall: true,
    saved: { "codex:1": { note: "备注" } }, memory: { cards: [card("测试")], seen: {} } });
  const file = await call("backup", { knowledge: true });
  assert.equal(file.format, "dsh-personal-knowledge/1");
  assert.deepEqual(Object.keys(file.data).sort(), ["memory", "saved"]);
  assert.ok(!JSON.stringify(file).includes("不应备份"));
  await assert.rejects(call("restore-preview", { file: { ...file, checksum: "" } }), /损坏/);
  const preview = await call("restore-preview", { file });
  assert.equal(preview.partial, true);
  await call("save", { id: session.id, note: null });
  await assert.rejects(call("restore", { file, revision: preview.revision }), /重新预览/);
  const { revision } = await call("restore-preview", { file });
  await call("restore", { file, revision });
  const { data } = await call("backup");
  assert.deepEqual(data.sessions, [session]);
  assert.equal(data.saved[session.id].note, "备注");
  assert.equal(data.allowRecall, false);
  assert.equal(data.includeImports, true);
});

test("DSH refresh keeps prior facts visible, stops polling on failure and retries on demand", async () => {
  const store = await openIndex("");
  const row = { source: "dsh", id: "dsh:1", at: "", title: "标题", project: "/demo" };
  let text = "下一步发布";
  const timeline = timelineIndex(store, {}, async () => {
    if (!text) throw Error("offline");
    return { ...row, messages: [{ role: "user", text, at: "" }] };
  });
  await timeline.lookup(row).pending;
  assert.equal(timeline.lookup(row).pending, null);
  text = "";
  timeline.retry();
  const updating = timeline.lookup(row);
  assert.equal(updating.session.facts[0].text, "下一步发布");
  await updating.pending;
  assert.equal(timeline.lookup(row).failed, true);
  assert.equal(timeline.lookup(row).pending, null);
  text = "下一步重试";
  timeline.retry();
  await timeline.lookup(row).pending;
  assert.equal(timeline.lookup(row).session.facts[0].text, text);
  assert.equal(timeline.status().failed, 0);
  timeline.clear();
  assert.equal(timeline.status().entries, 0);
  timeline.close();
});

test("an unusable SQLite path falls back to memory without overwriting the file", async t => {
  const roots = await sandbox(t);
  const home = path.dirname(roots[0].dir);
  const dir = path.join(home, "personal-memory");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "index-v1.sqlite"), "other data");
  const store = await openIndex(home);
  assert.equal(store.status().path, null);
  store.set("test", { value: 1 });
  assert.equal(store.get("test").value, 1);
  store.close();
});

test("cold dashboard and discovery return before local parsing, full search joins the scan", async t => {
  const roots = await sandbox(t);
  await mkdir(roots[0].dir, { recursive: true });
  await writeFile(path.join(roots[0].dir, "chat.jsonl"), line("one", "下一步上线"));
  const store = await openIndex("");
  const local = localCatalog(roots, store);
  const sessions = [{ id: "chatgpt:1", source: "chatgpt", title: "导入", project: "/demo", at: "", messages: [] }];
  const { call } = await fixture({ sessions }, undefined, local, store);
  const [dashboard, discovery] = await Promise.all([
    call("list", { fast: true, dashboard: true }), call("discover", { fast: true }),
  ]);
  assert.equal(dashboard.scan.active, true);
  assert.equal(dashboard.overall, 1);
  assert.equal(discovery.scanning, true);
  assert.equal(discovery.sessions[0].title, "导入");
  assert.equal((await call("search", { query: "上线" })).total, 1);
  const ready = await call("list", { fast: true, dashboard: true });
  assert.equal(ready.overall, 2);
  assert.deepEqual(ready.scan, { active: false, checked: 1, parsed: 1, failed: 0 });
  assert.equal((await call("discover")).items[0].text, "下一步上线");
  const rebuild = await call("index-rebuild");
  assert.equal(rebuild.scan.active, true);
  assert.equal((await call("list")).overall, 2);
  await local.close();
});

test("interrupted scan resumes from committed SQLite files, without pruning unseen logs", async t => {
  const roots = await sandbox(t);
  const home = path.dirname(roots[0].dir);
  await mkdir(roots[0].dir, { recursive: true });
  for (let i = 0; i < 6; i++)
    await writeFile(path.join(roots[0].dir, i + ".jsonl"), line(String(i), "下一步发布" + i));
  const first = await openIndex(home);
  first.set("file:missing", { stamp: "previous scan" });
  const checkpoint = Promise.withResolvers();
  let count = 0;
  const local = localCatalog(roots, { ...first, set(key, value) {
    first.set(key, value);
    if (key.startsWith("file:") && ++count === 3) checkpoint.resolve();
  } });
  assert.equal((await local.list(false, true)).scan.active, true);
  await checkpoint.promise;
  const partial = await local.list(false, true);
  assert.equal(partial.rows.length, 3);
  assert.equal(partial.scan.active, true);
  await local.close();
  assert.equal(first.get("file:missing").stamp, "previous scan");
  first.close();
  const second = await openIndex(home);
  t.after(() => second.close());
  const restarted = localCatalog(roots, second);
  const ready = await restarted.list();
  assert.equal(ready.rows.length, 6);
  assert.equal(ready.scan.parsed, 3);
  assert.equal(ready.scan.checked, 6);
  assert.equal(second.get("file:missing"), null);
  await appendFile(path.join(roots[0].dir, "0.jsonl"), line("0", "发布完成"));
  await rename(path.join(roots[0].dir, "1.jsonl"), path.join(roots[0].dir, "1.old"));
  const preview = await restarted.list(true, true);
  assert.equal(preview.scan.active, true);
  assert.equal(preview.rows.length, 6);
  const updated = await restarted.list();
  assert.equal(updated.rows.length, 5);
  assert.equal(updated.scan.parsed, 1);
  assert.equal(updated.rows.find(r => r.id === "claude-code:0").messages, 2);
  assert.ok(updated.revision > preview.revision);
  await restarted.close();
});

test("project overview indexes all dates, keeps AI text out of aggregate, refreshes changed signals", async () => {
  const store = await openIndex("");
  const project = "/a/demo";
  const sessions = ["决定采用蓝色", "测试通过", "如何处理冲突？", "下一步发布", "怎么调试？"].map((text, i) => ({
    id: "chatgpt:" + i, source: "chatgpt", project: i === 4 ? "/b/demo" : project,
    at: "2026-01-0" + (i + 1), title: text, messages: [{ role: "user", text, at: "" }],
  }));
  const analyses = [{ id: sessions[0].id, digest: transcriptDigest(sessions[0]), summary: "模型摘要",
    facts: [{ kind: "进展", text: "私有分析", position: 1 }], topics: [], seen: {}, remaining: 0, at: "", model: "test" }];
  const { call } = await fixture({ sessions, analyses }, undefined, localCatalog([]), store);
  const first = await call("discover", { project });
  assert.equal(first.brief.days, 4);
  assert.deepEqual(first.brief.sources, { chatgpt: 4 });
  assert.equal(first.brief.groups.progress.length, 2);
  assert.equal(first.brief.groups.decision.length, 0);
  const keys = store.keys().filter(k => k.startsWith("project:"));
  assert.equal(keys.length, 1);
  const cache = store.get(keys[0]);
  assert.ok(!JSON.stringify(cache).includes("私有分析"));
  assert.deepEqual(await call("discover", { project }), first);
  assert.equal(store.get(keys[0]), cache);
  await call("clear-analyses");
  const updated = await call("discover", { project });
  assert.notEqual(store.get(keys[0]).version, cache.version);
  assert.equal(updated.brief.groups.decision.length, 1);
  assert.equal(updated.brief.groups.progress.length, 1);
  assert.equal(updated.brief.groups.question.length, 1);
  assert.equal(updated.brief.groups.followup.length, 1);
  await call("remove", { id: "chatgpt:3" });
  const last = await call("discover", { project });
  assert.equal(last.brief.days, 3);
  assert.equal(last.brief.groups.followup.length, 0);
});

test("project memory layers exclude private, same leaf and other workspaces", async () => {
  const cards = ["/a/demo", "/b/demo", "demo", "*", ""].map(scope => ({ ...card(scope || "私有"), scope }));
  const { call } = await fixture({ memory: { cards, seen: {} } });
  const { layers } = await call("recap-get", { project: "/a/demo" });
  assert.deepEqual(layers.workspace.map(c => c.scope), ["/a/demo"]);
  assert.deepEqual(layers.global.map(c => c.scope), ["*"]);
  assert.deepEqual((await call("recap-get", { project: "*" })).layers.workspace, []);
});

test("track a verified message, prevent duplicates, complete, restore and reopen", async () => {
  const project = "/one";
  const sessions = [{ id: "codex:task", source: "codex", title: "测试", project, at: "",
    messages: [{ role: "user", text: "如何部署？", position: 9, at: "" }] }];
  const { call } = await fixture({ sessions });
  const ref = { sessionId: sessions[0].id, position: 9, excerpt: "伪造" };
  const input = { project, ref, detail: "验证部署" };
  await assert.rejects(call("recap-track", { ...input, project: "/two" }), /不属于/);
  await assert.rejects(call("recap-track", { ...input, ref: { ...ref, position: 1 } }), /不可用/);
  const { cards: [task] } = await call("recap-track", input);
  assert.equal(task.evidence[0].excerpt, "如何部署？");
  assert.equal(task.category, "followup");
  await assert.rejects(call("recap-track", input), /已记录/);
  const complete = { project, id: task.id, done: true };
  const done = await call("recap-complete", complete);
  assert.ok(done.cards[0].completedAt);
  await assert.rejects(call("recap-complete", complete), /已变化/);
  const file = await call("backup", { knowledge: true });
  await call("recap-remove", { project, id: task.id });
  const { revision } = await call("restore-preview", { file });
  await call("restore", { file, revision });
  assert.deepEqual((await call("recap-get", { project })).cards, done.cards);
  assert.ok(done.revision);
  await assert.rejects(call("recap-complete", { ...complete, done: false, revision: "stale" }), /变化/);
  const reopened = await call("recap-complete", { ...complete, done: false, revision: done.revision });
  assert.deepEqual(reopened.cards, [task]);
});

test("reviews can be deferred or confirmed without changing history, stale review and edit fail", async () => {
  const original = { ...card("old"), scope: "*", at: "2001-01-01" };
  const { call } = await fixture({ memory: { cards: [original], seen: {} } });
  const { reviews: [due] } = await call("attention");
  assert.equal(due.id, original.id);
  const before = Date.now();
  await call("memory-review", { ...due, action: "later" });
  const later = await call("memory-get");
  assert.equal(later.history.length, 0);
  assert.equal(later.reviews.old.needsReview, false);
  const reminder = Date.parse(later.cards[0].remindAt);
  assert.ok(reminder >= before + 7 * 86400000 && reminder <= Date.now() + 7 * 86400000);
  assert.equal((await call("attention")).reviews.length, 0);
  await assert.rejects(call("memory-review", { ...due, action: "archive" }), /已变化/);
  await assert.rejects(call("memory-edit", { item: { ...due, title: "过时" } }), /已变化/);
  await call("memory-review", { id: original.id, revision: later.reviews.old.revision, action: "confirm" });
  const checked = await call("memory-get");
  assert.equal(checked.history.length, 0);
  assert.equal(checked.cards[0].remindAt, undefined);
  assert.equal(Date.parse(checked.reviews.old.due) - Date.parse(checked.cards[0].reviewedAt), 90 * 86400000);
  await call("memory-edit", { item: { ...original, title: "已修改", revision: checked.reviews.old.revision } });
  const edited = await call("memory-get");
  assert.equal(edited.history.length, 1);
  assert.equal(edited.history[0].card.title, original.title);
});

test("archive removes active recall and bundle membership, survives both backups, restores exact scope", async () => {
  const original = { ...card("rule"), scope: "/demo", at: "2001-01-01" };
  const { call, recall } = await fixture({ allowRecall: true, memory: {
    cards: [original], seen: {}, bundles: [{ name: "工作", ids: ["rule"] }] } });
  assert.equal((await recall("/demo")).items.length, 1);
  const { reviews: [due] } = await call("attention");
  await call("memory-review", { ...due, action: "archive" });
  assert.deepEqual((await recall("/demo")).items, []);
  assert.deepEqual((await call("recap-get", { project: "/demo" })).layers.workspace, []);
  assert.deepEqual((await call("attention")).reviews, []);
  const saved = await call("memory-get");
  assert.deepEqual(saved.bundles, []);
  assert.deepEqual(saved.history, []);
  assert.equal(saved.archived[0].id, original.id);
  for (const knowledge of [false, true]) {
    const file = await call("backup", { knowledge });
    const preview = await call("restore-preview", { file });
    assert.equal(preview.archived, 1);
    await call("restore", { file, revision: preview.revision });
    assert.deepEqual((await call("memory-get")).archived, saved.archived);
  }
  await call("memory-review", { id: original.id, revision: saved.archiveRevisions.rule, action: "restore" });
  const restored = await call("memory-get");
  assert.equal(restored.cards[0].scope, original.scope);
  assert.deepEqual(restored.archived, []);
  assert.equal(restored.allowRecall, false);
  await call("memory-permission", { enabled: true });
  assert.equal((await recall("/demo")).items.length, 1);
  assert.equal((await recall("/other")).items.length, 0);
});

test("archived rules survive draft approval and cannot overwrite a new same-scope rule", async () => {
  const original = { ...card("prior"), scope: "*", archivedAt: new Date().toISOString() };
  const draft = { id: "draft", proposals: [card("another")], seen: {}, model: "test", scanned: 1,
    remaining: 0, unreadable: 0 };
  const { call } = await fixture({ memory: { cards: [], archived: [original], seen: {}, draft } });
  await call("memory-save", { review: { id: "draft", items: [{ id: "another", title: original.title,
    detail: "新内容", scope: "*" }] } });
  const state = await call("memory-get");
  assert.deepEqual(state.archived, [original]);
  await assert.rejects(call("memory-review", { action: "restore", id: "prior",
    revision: state.archiveRevisions.prior }), /同名/);
  assert.deepEqual((await call("memory-get")).archived, [original]);
});

test("compare active memories locally, flag opposite rules and never merge across scopes", async () => {
  const rule = (id, scope, detail) => ({ ...card(id), scope, detail });
  const cards = [
    rule("输出", "*", "默认使用中文回复"), rule("语言", "*", "默认使用中文回复"),
    rule("工作语言", "/a/demo", "禁止使用中文回复"), rule("项目", "/b/demo", "禁止使用中文回复"),
    rule("隐私", "", "默认使用中文回复"),
  ];
  const { call } = await fixture({ memory: { cards, seen: {} } });
  const { pairs } = await call("memory-compare");
  assert.equal(pairs.length, 5);
  assert.equal(pairs.filter(p => p.kind === "可能冲突").length, 4);
  assert.equal(pairs[0].kind, "可能冲突");
  assert.deepEqual(pairs.at(-1).ids, ["输出", "语言"]);
  assert.ok(!pairs.some(p => p.ids.includes("隐私")));
  await assert.rejects(call("memory-merge", { ...pairs[0], title: "修改", detail: "改动" }), /同一范围/);
  assert.equal((await call("memory-get")).cards.length, 5);
});

test("merging combines evidence, redirects bundle IDs, retains history and survives restore", async () => {
  const evidence = i => ({ sessionId: "codex:" + i, title: "会话", position: 1, at: "", excerpt: "原文" + i });
  const cards = ["左", "右"].map((id, i) => ({
    ...card(id), scope: "/demo", evidence: [0, 1 + 2 * i, 2 + 2 * i].map(evidence),
  }));
  const { call } = await fixture({ memory: { cards, seen: {}, bundles: [
    { name: "集合", ids: ["右", "左"] }, { name: "工作", ids: ["右"] },
  ] } });
  const { pairs: [pair] } = await call("memory-compare");
  const input = { ...pair, title: "新规则", detail: "合并内容", scope: "*" };
  const result = await call("memory-merge", input);
  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0].scope, "/demo");
  assert.equal(result.cards[0].detail, input.detail);
  assert.deepEqual(result.cards[0].evidence, [0, 1, 2, 3, 4].map(evidence));
  assert.deepEqual(result.history.map(h => h.card), cards);
  assert.deepEqual(result.bundles.map(b => b.ids), [["左"], ["左"]]);
  await assert.rejects(call("memory-merge", input), /已变化/);
  const file = await call("backup", { knowledge: true });
  const { revision } = await call("restore-preview", { file });
  await call("restore", { file, revision });
  const restored = await call("memory-get");
  assert.deepEqual(restored.cards, result.cards);
  assert.deepEqual(restored.history, result.history);
});

test("memory merge rejects stale cards, draft locks and conflicting evidence", async () => {
  const cards = [card("一个"), card("另一个")];
  const draft = { id: "draft", proposals: [], seen: {}, model: "test", scanned: 1, remaining: 0, unreadable: 0 };
  const { call } = await fixture({ memory: { cards, seen: {}, draft } });
  const { pairs: [pair] } = await call("memory-compare");
  const input = { ...pair, title: "新规则", detail: "合并内容" };
  await assert.rejects(call("memory-merge", input), /草稿/);
  await call("memory-discard", { id: "draft" });
  await call("memory-edit", { item: { ...cards[0], detail: "内容已变" } });
  await assert.rejects(call("memory-merge", input), /已变化/);
  const other = await fixture({ memory: { seen: {}, cards: cards.map(c => ({ ...c, evidence: [
    { sessionId: "codex:1", title: "原文", at: "", position: 1, excerpt: c.title },
  ] })) } });
  const next = await other.call("memory-compare");
  await assert.rejects(other.call("memory-merge", { ...input, ...next.pairs[0] }), /不同版本/);
});

test("repeated approaches and preferences retain distinct original sources and reject changed evidence", async () => {
  const sessions = ["codex", "claude-code"].map((source, i) => ({
    source, id: source + ":work", at: "", title: "工作", project: "/demo",
    messages: [(i ? "以后都" : "默认") + "用中文回复", (i ? "修复方法" : "解决方案") + "：清空缓存",
      "默认用中文回复", i ? "默认使用C++" : "默认使用C"].map(text => ({ role: "user", text, at: "" })),
  }));
  const { call } = await fixture({ sessions });
  const { items } = await call("discover");
  const patterns = items.filter(i => i.pattern);
  assert.equal(patterns.length, 2);
  const pref = patterns.find(i => i.pattern === "反复表达的偏好");
  const solution = patterns.find(i => i.pattern === "重复提到的做法");
  assert.equal(pref.refs.length, 2);
  assert.deepEqual(solution.refs.map(r => r.source), ["codex", "claude-code"]);
  assert.ok(solution.refs.every(r => r.digest));
  const input = { item: item("清空缓存"), refs: solution.refs.map(ref => ({ ...ref, excerpt: "伪造" })) };
  await assert.rejects(call("memory-create", { ...input, refs: [input.refs[0], { ...input.refs[1], digest: "stale" }] }), /已变化/);
  assert.equal((await call("memory-get")).cards.length, 0);
  const { cards: [saved] } = await call("memory-create", input);
  assert.deepEqual(saved.evidence.map(e => e.excerpt), sessions.map(s => s.messages[1].text));
});

test("all similar pairs are reachable after page one without duplicates", async () => {
  const cards = Array.from({ length: 9 }, (_, i) => card("相同内容" + i));
  const { call } = await fixture({ memory: { cards, seen: {} } });
  const first = await call("memory-compare");
  const second = await call("memory-compare", { offset: 30 });
  assert.equal(first.total, 36);
  assert.equal(first.pairs.length, 30);
  assert.equal(second.pairs.length, 6);
  assert.equal(new Set([...first.pairs, ...second.pairs].map(p => p.revision)).size, 36);
});

test("profile fills asynchronously, reuses indexed user facts and leaves storage unchanged", async () => {
  const at = new Date().toISOString();
  const rows = ["codex", "claude-code"].map(source => ({ id: source + ":p", local: true, source, at, project: "/demo", title: source }));
  let reads = 0;
  const local = {
    list: async () => ({ rows }), stamp: () => "v1",
    read: async id => {
      reads++;
      return { ...rows.find(r => r.id === id), messages: [
        { role: "assistant", text: "Java Docker", at },
        { role: "user", text: "默认使用 Python", at, position: 11 },
        { role: "user", text: "如何配置 Python？", at, position: 19 },
      ] };
    },
  };
  const { call } = await fixture({}, undefined, local);
  const backup = await call("backup");
  const query = { span: 7, offset: 0 };
  const first = await call("profile", query);
  assert.equal(first.current.count, 2);
  assert.equal(first.pending, 2);
  assert.equal(reads, 0);
  await call("discover");
  const result = await call("profile", query);
  assert.equal(result.pending, 0);
  assert.deepEqual(result.tech.map(r => r.name), ["Python"]);
  assert.equal(result.tech[0].refs[0].position, 11);
  assert.equal(result.habits[0].sources, 2);
  assert.equal(result.questions[0].refs[0].position, 19);
  assert.equal(reads, 2);
  assert.deepEqual(await call("backup"), backup);
  await assert.rejects(call("profile", { span: -5, offset: 0 }), /周期/);
});

test("favorites and notes survive independent edits, old records and knowledge restores", async () => {
  const id = "codex:notes";
  const session = { id, source: "codex", title: "例", project: "", at: "", messages: [{ role: "user", text: "测试", at: "" }] };
  const { call } = await fixture({ sessions: [session], saved: { [id]: { note: "旧笔记" } } });
  assert.deepEqual((await call("list")).saved, [id]);
  assert.deepEqual(await call("save", { id, favorite: false }), { note: "旧笔记", favorite: false });
  assert.equal((await call("list", { saved: true })).total, 0);
  assert.equal((await call("list", { noted: true })).total, 1);
  const edit = (original, note) => call("save", { id, original, note, noteOnly: true });
  await edit("旧笔记", "新笔记");
  await assert.rejects(edit("旧笔记", "过期"), /其他窗口/);
  const file = await call("backup", { knowledge: true });
  assert.deepEqual(await call("save", { id, favorite: true }), { note: "新笔记" });
  assert.deepEqual(await edit("新笔记", ""), { note: "" });
  const { revision } = await call("restore-preview", { file });
  await call("restore", { file, revision });
  assert.deepEqual((await call("open", { id })).saved, { note: "新笔记", favorite: false });
  assert.equal(await edit("新笔记", ""), null);
  await edit("", "纯笔记");
  assert.deepEqual((await call("list")).saved, []);
  assert.deepEqual((await call("list")).noted, [id]);
  await assert.rejects(edit("纯笔记", "a".repeat(2001)));
});

test("personal matches are on demand, use user turns and respect project scope without enabling recall", async () => {
  const session = { id: "codex:1", title: "你好", source: "codex", project: "/a", at: "",
    messages: [{ role: "user", text: "为什么？我希望每次更新 DSH 插件都有记录。", at: "" },
      { role: "assistant", text: "以后都采用 XYZ 发布流程。", at: "" }] };
  const cards = [card("DSH 插件更新方法"), { ...card("DSH 插件测试"), scope: "/b" }, card("XYZ 发布流程")];
  const { call, recall } = await fixture({ sessions: [session], memory: { cards, seen: {} } });
  const { sessions: [row] } = await call("discover");
  assert.equal(row.takeaways.length, 1);
  assert.equal(row.takeaways[0].text, "我希望每次更新 DSH 插件都有记录。");
  assert.equal(row.takeawayDigest, transcriptDigest(session));
  assert.deepEqual((await call("personal-matches", { id: session.id })).map(m => m.card.id), [cards[0].id]);
  assert.deepEqual((await call("session-overview", { id: session.id })).related, []);
  assert.equal((await recall("/a")).enabled, false);
});

test("desk builds from imports, preserves saved aliases and ignored signals across knowledge restore", async () => {
  const sessions=[{ id:"codex:a",source:"codex",title:"你好",project:"/x",at:"2026-06-01",
    messages:[{role:"user",text:"我习惯使用 Obsidian 整理笔记",at:"2026-06-01"}] }];
  const {call}=await fixture({sessions});
  let result;
  for(let i=0;i<30;i++){
    result=await call("desk");
    if(!result.stats.pending) break;
    await new Promise(resolve=>setImmediate(resolve));
  }
  assert.equal(result.stats.used,1);
  assert.match(result.titles["codex:a"],/Obsidian/);
  await call("dismiss",{key:result.candidates[0].key});
  await call("topic",{key:"黑曜石,Obsidian"});
  const file=await call("backup",{knowledge:true});
  await call("dismiss",{reset:true});
  assert.equal((await call("desk")).candidates.length,1);
  const {revision}=await call("restore-preview",{file});
  await call("restore",{file,revision});
  const after=await call("desk",{keyword:"黑曜石,Obsidian"});
  assert.equal(after.candidates.length,0);
  assert.equal(after.topics[0].count,1);
  assert.deepEqual(after.savedTopics,["黑曜石,Obsidian"]);
  assert.equal((await call("backup")).data.sessions.length,1);
  await assert.rejects(call("dismiss",{key:"x"}),/无效/);
});

test("question previews never invoke a model; scoped answers require current evidence and verified citations", async () => {
  let requests=0;
  const sessions=["/a","/b"].map((project,i)=>({id:"codex:"+i,title:"插件更新",source:"codex",project,at:"",
    messages:[{role:"user",text:"更新 DSH 插件",at:""},{role:"assistant",text:"已更新 DSH 插件",at:""}]}));
  const {call,recall}=await fixture({sessions},{
    agentDefaultModel:{currentSelection:()=>({provider:"mock",model:"qa"})},
    llm:{prepareCall:async()=>({async *stream({messages}) {
      requests++;
      assert.equal(JSON.parse(messages[1].content[0].text).sources.length,2);
      yield {type:"text-delta",text:'{"items":[{"text":"助手报告更新","refs":[1]}]}'};
      yield {type:"finish"};
    }})}
  });
  const args={project:"/a",query:"DSH 插件更新"};
  const preview=await call("question",args);
  assert.equal(preview.count,1);
  assert.equal(preview.refs[0].project,"/a");
  assert.equal(requests,0);
  await assert.rejects(call("answer",{...args,previewId:"wrong"}),/重新提问/);
  assert.equal(requests,0);
  const result=await call("answer",{...args,previewId:preview.previewId});
  assert.deepEqual(result[0].refs,[1]);
  assert.equal(requests,1);
  assert.equal((await recall("/a")).enabled,false);
  await call("remove",{id:"codex:0"});
  await assert.rejects(call("answer",{...args,previewId:preview.previewId}),/重新提问/);
});

const synthesisSessions = ["codex","claude-code"].map((source,i)=>({
  id:source+":one",source,title:"原始标题",project:"/private/path",at:"2026-12-01",
  messages:[{role:"user",text:i?"我习惯先测试再提交":"提交代码前请运行测试",at:"",position:10},
    {role:"assistant",text:"已提交",at:"",position:20}],
}));
const synthesisRefs=synthesisSessions.map(row=>({sessionId:row.id,position:10}));
function fakeSynthesis(output) {
  const calls=[];
  let model="sample";
  return {calls,change:()=>{model="another";},
    agentDefaultModel:{currentSelection:()=>({provider:"fake",model})},
    llm:{prepareCall:async()=>({async *stream({messages}){
      const payload=JSON.parse(messages[1].content[0].text);
      calls.push(payload);
      const result=await output(payload);
      yield {type:"text-delta",text:JSON.stringify(result)};
      yield {type:"finish"};
    }})}};
}
const finding=(kind="做法",refs=[1,2])=>({items:[{kind,title:"先测试",detail:"先运行测试，再提交。",refs}]});
for (const mode of ["topic","cases","profile","experience","review","workflow"]) {
  test("synthesis "+mode+" rechecks the preview, reuses cache and saves only on review",async()=>{
    const model=fakeSynthesis(()=>finding("经验"));
    const {call}=await fixture({sessions:synthesisSessions},model);
    const input={mode,refs:synthesisRefs};
    const preview=await call("synthesis-preview",input);
    assert.equal(model.calls.length,0);
    assert.equal(preview.payload.evidence.length,2);
    assert.doesNotMatch(JSON.stringify(preview.payload),/private|原始标题|已提交|:one/);
    await assert.rejects(call("synthesis-generate",{...input,previewId:"old"}),/重新预览/);
    await assert.rejects(call("synthesis-generate",{...input,refs:synthesisRefs.slice(1),previewId:preview.key}),/重新预览/);
    assert.equal(model.calls.length,0);
    const result=await call("synthesis-generate",{...input,previewId:preview.key});
    assert.deepEqual(model.calls,[preview.payload]);
    assert.deepEqual((await call("synthesis-preview",input)).cached,result.items);
    await call("synthesis-generate",{...input,previewId:preview.key});
    assert.equal(model.calls.length,1);
    assert.equal((await call("memory-get")).cards.length,0);
    const created=await call("memory-create",{item:item("先测试"),refs:preview.origins});
    assert.equal(created.cards[0].evidence.length,2);
    assert.equal(created.cards[0].scope,"");
    assert.equal((await call("auto-status")).synthesized,1);
    await call("clear-analyses");
    assert.equal((await call("auto-status")).synthesized,0);
    assert.equal((await call("memory-get")).cards.length,1);
  });
}
test("model changes and missing records invalidate a preview",async()=>{
  const model=fakeSynthesis(()=>finding("经验"));
  const {call}=await fixture({sessions:synthesisSessions},model);
  const input={mode:"topic",refs:synthesisRefs};
  const {key}=await call("synthesis-preview",input);
  model.change();
  await assert.rejects(call("synthesis-generate",{...input,previewId:key}),/重新预览/);
  await call("remove",{id:synthesisSessions[0].id});
  await assert.rejects(call("synthesis-preview",input),/不可用/);
  assert.equal(model.calls.length,0);
});
for(const [label,result] of [["bad index",finding("经验",[3])],["repeated reference",finding("经验",[1,1])],
  ["assistant success",finding("已验证",[1])],["assistant preference",finding("偏好",[1])],["unstructured",{}]]) {
  test("reject "+label+" without polluting cache",async()=>{
    const model=fakeSynthesis(()=>result);
    const {call}=await fixture({sessions:synthesisSessions},model);
    const input={mode:"topic",refs:synthesisRefs.map(r=>({...r,position:20}))};
    const {key}=await call("synthesis-preview",input);
    await assert.rejects(call("synthesis-generate",{...input,previewId:key}),/未保存/);
    assert.equal((await call("auto-status")).synthesized,0);
    await assert.rejects(call("synthesis-preview",{...input,mode:"profile"}),/角色/);
  });
}
test("cross-session conflicts and recommendations exclude private and unrelated cards",async()=>{
  const model=fakeSynthesis(()=>finding("建议"));
  const cards=[card("private"),{...card("project"),scope:"/private/path"},{...card("other"),scope:"/other"},{...card("global"),scope:"*"}];
  const {call}=await fixture({sessions:synthesisSessions,memory:{cards,seen:{}}},model);
  const input={mode:"conflicts",cards:["project","global"]};
  await assert.rejects(call("synthesis-preview",{...input,cards:["private","global"]}),/私有/);
  await assert.rejects(call("synthesis-preview",{...input,cards:["project","other"]}),/工作区/);
  const recommend={mode:"recommend",refs:synthesisRefs.slice(0,1),cards:["project"]};
  await assert.rejects(call("synthesis-preview",{...recommend,cards:["other"]}),/工作区/);
  for(const args of [input,recommend]) {
    const preview=await call("synthesis-preview",args);
    assert.doesNotMatch(JSON.stringify(preview.payload),/private|other/);
    await call("synthesis-generate",{...args,previewId:preview.key});
  }
  assert.equal(model.calls.length,2);
});
test("single-session AI title, role checked facts and topics reach derived views",async()=>{
  const model=fakeSynthesis(()=>({title:"代码提交规范",summary:"先跑测试",topics:["开发流程"],
    facts:[{kind:"目标",text:"提交代码",position:10},{kind:"已验证",text:"已通过",position:10}]}));
  const {call}=await fixture({sessions:synthesisSessions},model);
  const id=synthesisSessions[0].id;
  const {previewId}=await call("summary-preview",{id});
  const summary=await call("summary-generate",{id,previewId});
  assert.equal(summary.facts.length,1);
  await call("discover");
  const desk=await call("desk");
  assert.equal(desk.titles[id],"代码提交规范");
  assert.equal(desk.topics.find(t=>t.name==="开发流程").count,1);
  assert.equal(desk.recent.find(r=>r.id===id).ai,"先跑测试");
});
test("concurrent syntheses share no extra calls and clearing invalidates in-flight results",async()=>{
  const ready=Promise.withResolvers(), finish=Promise.withResolvers();
  const model=fakeSynthesis(async()=>{ ready.resolve(); await finish.promise; return finding("经验"); });
  const {call}=await fixture({sessions:synthesisSessions},model);
  const input={mode:"topic",refs:synthesisRefs};
  const {key}=await call("synthesis-preview",input);
  const run=()=>call("synthesis-generate",{...input,previewId:key});
  const work=run();
  await ready.promise;
  await assert.rejects(run(),/正在归纳/);
  await call("clear-analyses");
  finish.resolve();
  await assert.rejects(work);
  assert.equal((await call("auto-status")).synthesized,0);
  assert.equal(model.calls.length,1);
});

test("workflow evidence includes adjacent clarifications but never crosses hidden turns",async()=>{
  const rows=synthesisSessions.map((s,i)=>({...s,messages:[
    {role:"user",text:"更新 DSH 插件",at:""},
    {role:"user",text:i?"API_KEY=example":"重点看下说明文件",at:""},
    {role:"assistant",text:"已更新",at:""},
  ]}));
  const {call}=await fixture({sessions:rows});
  await call("discover");
  const desk=await call("desk");
  assert.equal(desk.seeds.length,2);
  const group=desk.routines[0];
  const one=group.rows.find(r=>r.sessionId===rows[0].id);
  assert.equal(one.reply.position,3);
  assert.equal(one.context[0].position,2);
  assert.equal(group.rows.find(r=>r.sessionId===rows[1].id).reply,undefined);
});

test("a change during analysis prevents the result from entering the local cache",async()=>{
  const model=fakeSynthesis(()=>{ model.change(); return finding("经验"); });
  const {call}=await fixture({sessions:synthesisSessions},model);
  const input={mode:"topic",refs:synthesisRefs};
  const {key}=await call("synthesis-preview",input);
  await assert.rejects(call("synthesis-generate",{...input,previewId:key}),/结果未保存/);
  assert.equal((await call("auto-status")).synthesized,0);
});

test("no configured provider leaves all local analysis available",async()=>{
  const {call}=await fixture({sessions:synthesisSessions});
  await assert.rejects(call("synthesis-preview",{mode:"topic",refs:synthesisRefs}),/配置 DSH/);
  assert.equal((await call("question",{query:"测试"})).count,2);
  await call("discover");
  assert.equal((await call("desk")).stats.used,2);
});

test("a clarified plugin name keeps the same turn while an unrelated action does not",async()=>{
  const rows=synthesisSessions.map((s,i)=>({...s,messages:[
    {role:"user",text:"更新 DSH 插件",at:""},
    {role:"user",text:i?"改为安装 Docker":"是更新仓库代码，主要看个人记忆的插件",at:""},
    {role:"assistant",text:"已完成",at:""},
  ]}));
  const {call}=await fixture({sessions:rows});
  await call("discover");
  const desk=await call("desk");
  const group=desk.routines.find(g=>g.name==="更新 · dsh插件");
  const one=group.rows.find(r=>r.sessionId===rows[0].id);
  assert.deepEqual([one.position,one.context[0].position,one.reply.position],[1,2,3]);
  assert.equal(group.rows.find(r=>r.sessionId===rows[1].id).reply,undefined);
});

test("summary relations answer scoped questions offline, reject invented values and clear with cache",async()=>{
  const id="codex:test";
  const sessions=[{id,source:"codex",title:"例行维护",project:"/a",at:"2026-11-01",
    messages:[{role:"user",text:"资料保留三个月",at:"",position:10}]}];
  const entry={entity:"备份系统",aliases:["冷存储"],property:"留存周期",keys:["保存时间"],state:"current",value:"三个月",position:10};
  const model=fakeSynthesis(()=>({summary:"保留策略",topics:[],facts:[],
    relations:[entry,{...entry,position:2},{...entry,value:"一年"},{entity:42}]}));
  const {call}=await fixture({sessions},model);
  const {previewId}=await call("summary-preview",{id});
  const result=await call("summary-generate",{id,previewId});
  assert.deepEqual(result.relations,[entry]);
  const query="冷存储的保存时间是多少";
  assert.equal((await call("question",{query,project:"/b"})).answers,undefined);
  const answer=await call("question",{query});
  assert.equal(answer.answers[0].value,"三个月");
  assert.equal(answer.refs[0].position,10);
  assert.equal(model.calls.length,1);
  await call("clear-analyses");
  assert.equal((await call("question",{query})).answers,undefined);
});

// End-to-end through the same request/response boundary as the desktop panel.
const trialRows=[
  {id:"codex:session",source:"codex",project:"/docs",title:"写作",at:"2026-11-02",messages:[
    {role:"user",position:1,text:"把文章发到博客",at:"2026-11-01"},
    {role:"assistant",position:9,text:"文章已发到站点，分支 main",at:"2026-11-01"},
    {role:"user",position:11,text:"单独排除的文章材料",at:"2026-11-01"},
    {role:"assistant",position:13,text:"密码=sample",at:"2026-11-01"},
    {role:"user",position:14,text:"构建成功",at:"2026-11-01"},
    {role:"assistant",position:25,text:"远端仓库 https://github.com/example/notes",at:"2026-11-02"}]},
  {id:"claude-code:other",source:"claude-code",project:"/other",title:"干扰",at:"2026-11-03",
    messages:[{role:"assistant",text:"文章在另一个工作区 https://github.com/other/docs",at:"2026-11-03"}]},
];
const question={query:"这些内容最后送到哪里去了？",project:"/docs"};
const nextQA=value=>({id:value.id,ticket:value.ticket});
const answerQA=(value,keep=value.evidence.map(e=>e.id))=>({...nextQA(value),keep});
const articlePlan={groups:[["文章","博客"]]};
const quoteQA=({evidence})=>({items:[{text:"助手报告已经发到站点。",refs:[evidence.find(e=>e.text.includes("站点")).id]}]});

test("QA without summaries sends only the question, follows missing evidence once, and omits removed messages",async()=>{
  const model=fakeSynthesis(({query,evidence})=>{
    if (!evidence) return articlePlan;
    assert.equal(query,question.query);
    const remote=evidence.find(e=>e.text.includes("https://github.com/example/notes"));
    return remote ? {items:[{text:"仓库 https://github.com/example/notes",refs:[remote.id]}]} :
      {missing:"需要远端地址",groups:[["远端","仓库"]],around:[evidence[0].id]};
  });
  const {call}=await fixture({sessions:trialRows},model);
  const local=await call("qa-local",question);
  assert.equal(local.refs.length,0);
  const preview=await call("qa-start",question);
  assert.equal(model.calls.length,0);
  const first=await call("qa-plan",nextQA(preview));
  assert.deepEqual(model.calls,[{query:question.query}]);
  assert.equal(first.stats[0].total,1);
  assert.ok(first.evidence.some(e=>e.text.includes("单独排除")));
  const keep=first.evidence.filter(e=>!e.text.includes("单独排除")).map(e=>e.id);
  const more=await call("qa-answer",answerQA(first,keep));
  assert.equal(more.missing,"需要远端地址");
  assert.equal(more.prior,keep.length);
  assert.doesNotMatch(JSON.stringify(more),/单独排除|密码|other\/docs/);
  const done=await call("qa-answer",answerQA(more));
  assert.equal(done.calls,3);
  assert.equal(done.refs[done.items[0].refs[0]-1].position,25);
  assert.doesNotMatch(JSON.stringify(model.calls),/单独排除|密码|other\/docs|\/docs|codex:session/);
  await assert.rejects(call("qa-answer",answerQA(more)),/失效/);
  assert.equal(model.calls.length,3);
});

test("QA local memory survives clearing model caches and excludes private and unrelated cards",async()=>{
  const {call}=await fixture({sessions:trialRows});
  for (const scope of ["","/docs","/other"]) await call("memory-create",{item:{...item("我的文章仓库",scope),detail:scope||"仅自己"}});
  await call("clear-analyses");
  const result=await call("qa-local",{query:"我的文章仓库",project:"/docs"});
  assert.equal(result.count,1);
  assert.equal(result.exact[0].project,"/docs");
  assert.doesNotMatch(JSON.stringify(result),/仅自己|other/);
  await assert.rejects(call("qa-start",question),/未配置/);
});

test("QA ignores question echoes and finds changes far beyond the adjacent reply",async()=>{
  const messages=Array.from({length:60},(_,i)=>({role:"user",text:"其他内容",at:"2026-01-02",position:i*3}));
  messages[0]={role:"assistant",text:"归档服务已恢复",at:"2026-01-01",position:0};
  messages[57]={role:"user",text:"归档服务又出错了",at:"2026-01-03",position:171};
  messages[58]={role:"user",text:"归档服务怎么样？",at:"2026-01-04",position:174};
  const {call}=await fixture({sessions:[{...trialRows[0],messages}]});
  const {refs}=await call("qa-local",{query:"归档服务怎么样？"});
  assert.ok(refs.some(e=>e.position===0));
  assert.ok(refs.some(e=>e.position===171));
  assert.ok(!refs.some(e=>e.position===174));
});
for (const [label,output,pattern] of [
  ["unknown citation",{items:[{text:"推送",refs:[88]}]},/未提供/],
  ["invented URL",{items:[{text:"https://github.com/invented/path",refs:[1]}]},/精确值/],
  ["invented command",{items:[{text:"执行 `git pull`",refs:[1]}]},/精确值/],
  ["unsupported user approval",{items:[{text:"用户已确认",refs:[1]}]},/用户确认/],
  ["invalid tool request",{command:"not allowed"},/格式异常/],
]) test("QA rejects "+label,async()=>{
  const model=fakeSynthesis(p=>p.evidence?output:articlePlan);
  const {call}=await fixture({sessions:trialRows},model);
  const preview=await call("qa-plan",nextQA(await call("qa-start",question)));
  const assistant=preview.evidence.find(e=>e.role==="assistant");
  if (output.items && label!=="unknown citation") output.items[0].refs=[assistant.id];
  await assert.rejects(call("qa-answer",answerQA(preview,[assistant.id])),pattern);
});
test("QA tickets bind the provider, preserve user exclusions and expire after cancellation",async()=>{
  const model=fakeSynthesis(()=>articlePlan);
  const {call}=await fixture({sessions:trialRows},model);
  const start=await call("qa-start",question);
  await call("qa-cancel",{id:start.id});
  await assert.rejects(call("qa-plan",nextQA(start)),/失效/);
  const other=await call("qa-start",question);
  model.change();
  await assert.rejects(call("qa-plan",nextQA(other)),/模型已变化/);
  assert.equal(model.calls.length,0);
  const preview=await call("qa-plan",nextQA(await call("qa-start",question)));
  await call("remove",{id:trialRows[0].id});
  await assert.rejects(call("qa-answer",answerQA(preview)),/已变化/);
  assert.equal(model.calls.length,1);
});
test("QA only plans once when there is no evidence or ambiguity",async()=>{
  for(const out of [{clarify:"哪个项目？"},{groups:[["unfindable"]]}]) {
    const model=fakeSynthesis(()=>out);
    const {call}=await fixture({sessions:trialRows},model);
    const value=await call("qa-plan",nextQA(await call("qa-start",question)));
    assert.equal(value.stage,"done");
    assert.ok(value.gap);
    assert.equal(model.calls.length,1);
  }
});
test("QA rechecks evidence after answering and rejects concurrent sends",async()=>{
  const entered=Promise.withResolvers(),finish=Promise.withResolvers();
  const model=fakeSynthesis(async p=>{
    if (!p.evidence) return articlePlan;
    entered.resolve(); await finish.promise; return quoteQA(p);
  });
  const {call}=await fixture({sessions:trialRows},model);
  const preview=await call("qa-plan",nextQA(await call("qa-start",question)));
  const running=call("qa-answer",answerQA(preview));
  await entered.promise;
  await assert.rejects(call("qa-answer",answerQA(preview)),/正在处理/);
  await call("remove",{id:trialRows[0].id});
  finish.resolve();
  await assert.rejects(running,/已变化/);
  assert.equal(model.calls.length,2);
});

test("QA pairs initial request with its real reply despite unrelated newer reports",async()=>{
  const messages=[
    {role:"user",text:"发布这篇文章",position:8,at:"2026-11-01"},
    {role:"assistant",text:"已上传到 example/posts",position:143,at:"2026-11-01"},
    ...Array.from({length:18},(_,n)=>({role:"assistant",text:"文章发布到了哪个仓库 记录"+n,position:200+n,at:"2026-11-02"})),
  ];
  const {call}=await fixture({sessions:[{...trialRows[0],messages}]});
  const result=await call("qa-local",{query:"文章发布到了哪个仓库"});
  assert.ok(result.refs.some(r=>r.position===143));
  assert.ok(result.refs.some(r=>r.position===8));
  assert.ok(result.refs.length<=12);
});

test("QA can skip planning and keeps valid conclusions when other claims fail",async()=>{
  const model=fakeSynthesis(p=>({items:[...quoteQA(p).items,
    {text:"错误地多报了 991 条记录",refs:[p.evidence[0].id]},
    {text:"伪造来源",refs:[999]}]}));
  const {call}=await fixture({sessions:trialRows},model);
  const start=await call("qa-start",{query:"文章",project:"/docs",fromLocal:true});
  assert.equal(start.stage,"review");
  assert.equal(model.calls.length,0);
  const value=await call("qa-answer",answerQA(start));
  assert.equal(value.items.length,1);
  assert.equal(value.rejected.length,2);
  assert.equal(value.calls,1);
  assert.doesNotMatch(JSON.stringify(value),/991|伪造来源/);
});
test("QA project recap and memory cards remain scoped and replacements are not sent",async()=>{
  const ready={...card("ready"),title:"归档周期",scope:"/docs"};
  const pending={...ready,id:"pending",detail:"替换前"};
  const memory={cards:[pending,ready],seen:{},draft:{id:"draft",scanned:1,remaining:0,unreadable:0,
    proposals:[{...ready,id:"replacement",replace:"pending"}],seen:{},model:"mock"}};
  const recap=label=>({cards:[{...card("project"),category:"decision",title:"归档周期",detail:label}],seen:{}});
  const model=fakeSynthesis(()=>({groups:[["归档周期"]]}));
  const {call}=await fixture({memory,recaps:{"/docs":recap("项目决定"),"/other":recap("不同项目")}},model);
  const value=await call("qa-plan",nextQA(await call("qa-start",question)));
  assert.equal(value.evidence.length,2);
  assert.match(JSON.stringify(value.evidence),/项目决定/);
  assert.doesNotMatch(JSON.stringify(value.evidence),/替换前|不同项目|\/docs/);
});
test("QA resolves a newly synthesized topic to original evidence, never to the model's paraphrase",async()=>{
  const model=fakeSynthesis(p=>p.mode?{items:[{kind:"经验",title:"冷归档",detail:"模拟归纳",refs:[1]}]}:{groups:[["冷归档"]]});
  const {call}=await fixture({sessions:trialRows},model);
  const input={mode:"topic",refs:[{sessionId:trialRows[0].id,position:9}]};
  const preview=await call("synthesis-preview",input);
  await call("synthesis-generate",{...input,previewId:preview.key});
  const value=await call("qa-plan",nextQA(await call("qa-start",question)));
  assert.ok(value.refs.some(r=>r.position===9));
  assert.doesNotMatch(JSON.stringify(value.evidence),/模拟归纳/);
});
test("QA short-circuits repeated follow-up searches and rejects sending zero selected references",async()=>{
  const model=fakeSynthesis(p=>p.evidence?{missing:"未核实",...articlePlan}:articlePlan);
  const {call}=await fixture({sessions:trialRows},model);
  const start=async()=>call("qa-plan",nextQA(await call("qa-start",question)));
  const first=await start();
  await assert.rejects(call("qa-answer",answerQA(first,[])));
  assert.equal(model.calls.length,1);
  const value=await call("qa-answer",answerQA(await start()));
  assert.match(value.gap,/重复/);
  assert.equal(value.calls,2);
});

test("QA warm index with 1000 local sessions reads the older matching transcript only",async t=>{
  const {projectRow}=await import("../read-index.js");
  const store=await openIndex("");
  const rows=Array.from({length:1000},(_,i)=>({id:"codex:"+i,title:"计划",local:true,source:"codex",project:"/demo",at:""}));
  const transcript=row=>({...row,messages:[{role:"user",text:row===rows[997]?"retention-plan":"weekly-plan",at:""}]});
  for(const row of rows) store.set("local:"+row.id,{version:1,...projectRow(transcript(row),true)});
  let reads=0;
  const {call}=await fixture({},null,{list:async()=>({rows}),stamp:()=>1,read:async id=>{
    reads++;
    return transcript(rows.find(r=>r.id===id));
  }},store);
  const started=performance.now();
  const value=await call("qa-local",{query:"retention-plan"});
  t.diagnostic("1000 sessions, warm read "+Math.round(performance.now()-started)+" ms, "+reads+" transcript reads");
  assert.equal(reads,1);
  assert.equal(value.refs[0].sessionId,"codex:997");
  assert.equal(value.stats.filtered,999);
});

test("QA resolves a quote locally, ignores duplicates and never displays unverified gap claims",async()=>{
  const model=fakeSynthesis(({evidence})=>{
    if (!evidence) return {groups:[["远端"]]};
    const id=evidence.find(e=>e.text.includes("https://")).id;
    return {items:[{quote:id},{quote:id}],gap:"已于 21:30 完成。"};
  });
  const {call}=await fixture({sessions:trialRows},model);
  const preview=await call("qa-plan",nextQA(await call("qa-start",question)));
  const value=await call("qa-answer",answerQA(preview));
  assert.equal(value.items.length,1);
  assert.equal(value.items[0].quoted,true);
  assert.equal(value.items[0].text,trialRows[0].messages.at(-1).text);
  assert.doesNotMatch(value.gap,/21:30/);
  assert.equal(model.calls.length,2);
});

test("QA clarification offers a local preview with no automatic follow-up, cancellation stops it",async()=>{
  const model=fakeSynthesis(()=>({clarify:"你指什么范围？"}));
  const {call}=await fixture({sessions:trialRows},model);
  const preview=await call("qa-plan",nextQA(await call("qa-start",{query:"文章的结果",project:"/docs"})));
  assert.equal(preview.stage,"review");
  assert.equal(preview.clarify,"你指什么范围？");
  assert.equal(model.calls.length,1);
  assert.ok(preview.evidence.length);
  await call("qa-cancel",{id:preview.id});
  await assert.rejects(call("qa-answer",answerQA(preview)),/失效/);
  assert.equal(model.calls.length,1);
});

for(const [name,item,why] of [
  ["excluded quote",{quote:2},/未提供/],
  ["question quoted as fact",{quote:1},/提问/],
  ["recombined time",{text:"时间是 11:25",refs:[1]},/数字或时间/],
  ["truncated link",{text:"地址 https://example.org/team",refs:[1]},/链接/],
]) test("QA blocks "+name,async()=>{
  const row={...trialRows[0],messages:[
    {role:"user",position:1,at:"",text:"排期从 11:30 调到 10:25，详见 https://example.org/team-alpha 吗？"},
    {role:"assistant",position:5,at:"",text:"稍后核实。"}
  ]};
  const model=fakeSynthesis(p=>p.evidence?{items:[item]}:{groups:[["排期"]]});
  const {call}=await fixture({sessions:[row]},model);
  const preview=await call("qa-plan",nextQA(await call("qa-start",question)));
  assert.equal(preview.refs[0].position,1);
  await assert.rejects(call("qa-answer",answerQA(preview,[1])),why);
});

test("a follow-up uses only the selected session, only after reviewing the new question",async()=>{
  const model=fakeSynthesis(()=>({items:[{quote:1}]}));
  const {call}=await fixture({sessions:trialRows},model);
  const args={query:"最后结果呢？",lookup:"文章",fromLocal:true,sessionId:"codex:session"};
  const preview=await call("qa-start",args);
  assert.equal(preview.stage,"review");
  assert.equal(preview.query,args.query);
  assert.equal(model.calls.length,0);
  assert.ok(preview.refs.length>=2);
  assert.ok(preview.refs.every(r=>r.sessionId===args.sessionId));
  const result=await call("qa-answer",answerQA(preview,[1]));
  assert.equal(result.query,args.query);
  assert.equal(model.calls[0].query,args.query);
  assert.equal(model.calls[0].evidence.length,1);
  assert.doesNotMatch(JSON.stringify(model.calls),/另一个工作区|codex:session/);
  await assert.rejects(call("qa-start",{...args,project:"/other"}),/没有可供核对/);
  await assert.rejects(call("qa-start",{...args,sessionId:"unknown"}),/没有可供核对/);
});
test("a follow-up cannot expand beyond the selected conversation",async()=>{
  const model=fakeSynthesis(()=>({missing:"其他会话",groups:[["文章"]]}));
  const {call}=await fixture({sessions:trialRows},model);
  const preview=await call("qa-start",{query:"下一步",lookup:"文章",sessionId:"codex:session",fromLocal:true});
  await assert.rejects(call("qa-answer",answerQA(preview)),/格式异常/);
  assert.equal(model.calls.length,1);
});

test("the same explicit GitHub coordinate yields a clickable local source and a checked model answer",async()=>{
  const row={...trialRows[0],messages:[
    {role:"user",position:8,text:"发布这篇文章，推送到 github",at:""},
    {role:"assistant",position:143,text:"文章已发布并推送到 GitHub（`example/my-site` 的 `main`，提交 `9b15448`）。",at:""}]};
  const url="https://github.com/example/my-site";
  const model=fakeSynthesis(({evidence})=>({items:[{text:url,refs:[evidence.find(e=>e.role==="assistant").id]}]}));
  const {call}=await fixture({sessions:[row]},model);
  const args={query:"我的文章的 github 地址是什么"};
  const local=await call("qa-local",args);
  assert.deepEqual(local.links,[{url,sessionId:row.id,position:143}]);
  assert.equal(model.calls.length,0);
  const preview=await call("qa-start",{...args,sessionId:row.id,fromLocal:true});
  const result=await call("qa-answer",answerQA(preview));
  assert.equal(result.items[0].text,url);
  assert.equal(result.refs[result.items[0].refs[0]-1].position,143);
});

test("follow-up retrieves distant new evidence without including other sessions or auto-sending",async()=>{
  const messages=Array.from({length:32},(_,position)=>({position,role:"assistant",at:"",text:"旁支讨论"+position}));
  messages[1].text="已经发布文章";
  messages[26].text="失败原因是超时";
  const model=fakeSynthesis(()=>({items:[]}));
  const {call}=await fixture({sessions:[{...trialRows[0],messages},{...trialRows[1],messages:[{...messages[26],text:"失败原因是配置"}]}]},model);
  const origin=await call("qa-local",{query:"发布文章"});
  assert.ok(!origin.refs.some(r=>r.position===26));
  const step=await call("qa-start",{fromLocal:true,sessionId:trialRows[0].id,lookup:"发布文章",query:"失败原因是什么？"});
  assert.ok(step.refs.some(r=>r.position===26));
  assert.ok(step.refs.some(r=>r.position===1));
  assert.ok(step.refs.every(r=>r.sessionId===trialRows[0].id));
  assert.equal(model.calls.length,0);
});

test("bare paths, subpaths and unrelated hosts do not become GitHub addresses",async()=>{
  const {repositoryLinks}=await import("../relations.js");
  for(const text of ["修改 src/index.js","https://notgithub.com/example/demo","GitHub（foo/bar/baz）","https://example.com/github.com/foo/bar"])
    assert.deepEqual(repositoryLinks(text),[]);
});

test("broad answers surface delivery evidence across older sessions and skip question envelopes",async()=>{
  const sessions=Array.from({length:13},(_,i)=>({...trialRows[0],id:"codex:work"+i,title:"新插件"+i,
    at:"2026-10-"+(10+i),messages:[
      {position:1,role:"user",at:"",text:"插件怎么用"+i},
      {position:5,role:"assistant",at:"",text:i===0?"已提交绘图插件、笔记插件和导出插件。":"插件用法"+i},
      {position:9,role:"user",at:"",text:"<send_user_message_question_reply>做了哪些插件"+i}
    ]}));
  const model=fakeSynthesis(()=>({items:[]}));
  const {call}=await fixture({sessions},model);
  const preview=await call("qa-start",{query:"做了哪些插件",fromLocal:true,wide:true});
  assert.equal(preview.stats[0].opened,13);
  assert.equal(preview.refs.length,12);
  assert.equal(new Set(preview.refs.map(r=>r.sessionId)).size,12);
  assert.ok(preview.refs[0].text.includes("绘图"));
  assert.ok(!JSON.stringify(preview.evidence).includes("question_reply"));
  assert.equal(model.calls.length,0);
});

test("typeahead shows adjacent original turns across sessions, no model or saved cards",async()=>{
  const model=fakeSynthesis(()=>{throw Error("must stay local");});
  const sessions=trialRows.map((r,i)=>({...r,title:"插件",messages:[
    {position:8,role:"user",text:"开发插件"+i,at:""},
    {position:143,role:"assistant",text:"完成了插件"+i,at:""},
    {position:144,role:"user",text:"<send_user_message_question_reply>做了哪些插件",at:""}
  ]}));
  const {call}=await fixture({sessions},model);
  const query="做了哪些插件";
  const r=await call("qa-context",{query});
  assert.equal(r.matches.length,2);
  assert.ok(r.tokens.includes("插件"));
  for(const row of r.matches){
    assert.deepEqual(row.turns.map(m=>m.role),["user","assistant"]);
    assert.ok([8,143].includes(row.position));
    assert.doesNotMatch(JSON.stringify(row),/question_reply/);
  }
  assert.equal((await call("qa-context",{query,project:"/docs"})).matches.length,1);
  assert.equal((await call("qa-context",{query:"不存在的关键词xyzzy"})).matches.length,0);
  assert.equal(model.calls.length,0);
});
test("typeahead clips around the match and skips sensitive adjacent turns",async()=>{
  const row={...trialRows[0],messages:[
    {role:"user",text:"密码=sample",position:12,at:""},
    {role:"assistant",text:"前".repeat(550)+"导入记录"+"后".repeat(600),position:55,at:""}]};
  const {call}=await fixture({sessions:[row]});
  const value=await call("qa-context",{query:"导入记录"});
  assert.equal(value.matches[0].turns.length,1);
  assert.match(value.matches[0].turns[0].text,/导入记录/);
  assert.ok(value.matches[0].turns[0].text.length<=202);
  assert.doesNotMatch(JSON.stringify(value),/sample/);
  await assert.rejects(call("qa-context",{query:"   "}));
});
test("typeahead prefers the complete phrase to a partial word repeated in both turns",async()=>{
  const sessions=trialRows.map((row,i)=>({...row,title:i?"整理":"文件夹",messages:[
    {role:"user",text:i?"介绍一下":"打开文件夹",at:"",position:1},
    {role:"assistant",text:i?"文件对比可以逐行比较":"右键打开文件夹",at:"",position:5}
  ]}));
  const {call}=await fixture({sessions});
  const hits=await call("qa-context",{query:"文件对比"});
  assert.deepEqual(hits.tokens,["文件对比"]);
  assert.deepEqual(hits.matches.map(r=>r.sessionId),[sessions[1].id]);
  assert.equal((await call("qa-context",{query:"？"})).matches.length,0);
});

test("typeahead starts up to three reads, never queues more after cancellation",async()=>{
  const {suggestContexts}=await import("../evidence.js");
  const control=new AbortController();
  let reads=0;
  const gate=Promise.withResolvers();
  const ready=Promise.withResolvers();
  const env={snapshot:async(_scope,_signal,fast)=>{
    assert.equal(fast,true);
    return {rows:Array.from({length:18},(_,i)=>({...trialRows[0],id:"codex:"+i}))};
  },cached:()=>null,read:async row=>{
    if(++reads===3) ready.resolve();
    await gate.promise;
    return row;
  }};
  const pending=suggestContexts(env,{query:"文章"},control.signal);
  await ready.promise;
  assert.equal(reads,3);
  control.abort();
  gate.resolve();
  await assert.rejects(pending,{name:"AbortError"});
  assert.equal(reads,3);
});

test("context search combines keywords within one exchange and groups distinct matches",async()=>{
  const session={...trialRows[0],messages:[
    "插件进度如何","已经发布了","插件修复后呢","发布了新版","插件修复后呢","发布了新版",
    "另一个插件","还在讨论","问个问题","今天发布了文章"
  ].map((text,i)=>({role:i%2?"assistant":"user",position:5*i+1,text,at:""}))};
  const {call}=await fixture({sessions:[session,trialRows[1]]});
  for(const query of ["插件 发布","发布 插件"]){
    const {matches,tokens}=await call("qa-context",{query});
    assert.equal(matches.length,1);
    assert.equal(tokens.length,2);
    const [row]=matches;
    assert.equal(row.more.length,1);
    for(const match of [row,...row.more]){
      assert.match(match.turns[0].text,/插件/);
      assert.match(match.turns[1].text,/发布/);
      const doc=await call("open-context",{id:row.sessionId,position:match.position});
      assert.ok(doc.rows.some(r=>r.position===match.position && r.text===match.turns[1].text));
    }
  }
});
test("open-context spans page boundaries and sparse event positions without loading a dashboard",async()=>{
  const session={...trialRows[0],messages:Array.from({length:64},(_,i)=>({
    role:i%2?"assistant":"user",position:i*5+1,text:"对话记录"+i,at:""
  }))};
  const {call}=await fixture({sessions:[session]});
  for (const i of [0,29,30,63]){
    const doc=await call("open-context",{id:session.id,position:i*5+1});
    assert.deepEqual(doc.rows.map(m=>m.position),session.messages.slice(Math.max(0,i-2),i+3).map(m=>m.position));
    assert.equal(doc.overview,undefined);
  }
  assert.deepEqual((await call("open-context",{id:session.id,position:9})).rows,[]);
});
test("literal user message can be found and additional excerpts are capped",async()=>{
  const messages=Array.from({length:14},(_,i)=>({role:i%2?"assistant":"user",text:i%2?"收到"+i:"原始短句",at:"",position:i+1}));
  const {call}=await fixture({sessions:[{...trialRows[0],messages}]});
  const row=(await call("qa-context",{query:"原始短句"})).matches[0];
  assert.equal(row.more.length,4);
  assert.equal(row.turns[0].text,"原始短句");
});

test("search handles mixed-script fragments and different separators without mixing unrelated turns",async()=>{
  const row={...trialRows[0],messages:[
    {role:"user",text:"personal-memory 怎么更新",position:10,at:""},
    {role:"assistant",text:"重启插件后生效",position:18,at:""},
    {role:"user",text:"另一个插件",position:30,at:""}
  ]};
  const {call}=await fixture({sessions:[row]});
  for(const query of ["personal memory 插件","插件personal-memory","memory，插件"]){
    const result=await call("qa-context",{query});
    assert.equal(result.partial,false,query);
    assert.equal(result.matches[0].turns.length,2);
    assert.equal(result.matches[0].more.length,0);
  }
  assert.equal((await call("qa-context",{query:"personal unknown"})).partial,true);
});

test("search timeline is opt-in, ordered by actual message time across agents, and scoped by project",async()=>{
  const rows=trialRows.map((r,i)=>({...r,project:"/team/demo",messages:[
    {role:"user",text:"归档目录"+i,position:8,at:i?"2026-05-02T01:00:00+08:00":"2026-05-01T23:00:00Z"},
    {role:"assistant",text:"保留在本机",position:13,at:""}
  ]}));
  rows.push({...rows[1],id:"codex:another",source:"codex",project:"/other/demo",messages:[
    {role:"user",position:1,text:"归档目录另有安排",at:""},
    {role:"assistant",position:7,text:"密码=sample",at:""}
  ]});
  const model=fakeSynthesis(()=>{throw Error("no model");});
  const {call}=await fixture({sessions:rows},model);
  const query="归档目录";
  assert.equal((await call("qa-context",{query})).events,undefined);
  const timeline=await call("qa-context",{query,timeline:true});
  assert.deepEqual(timeline.events.map(e=>e.sessionId),[rows[1].id,rows[0].id,rows[2].id]);
  assert.equal(timeline.events[2].estimated,true);
  assert.doesNotMatch(JSON.stringify(timeline),/sample/);
  const scoped=await call("qa-context",{query,timeline:true,project:"/team/demo"});
  assert.deepEqual(scoped.events.map(e=>e.source),["claude-code","codex"]);
  assert.equal(model.calls.length,0);
});
test("timeline limits preserve early and recent events and disclose omitted history",async()=>{
  const row={...trialRows[0],messages:Array.from({length:30},(_,i)=>({
    role:"user",text:"部署修改"+i,position:i+1,at:new Date(Date.UTC(2026,0,i+1)).toISOString()
  }))};
  const {call}=await fixture({sessions:[row]});
  const result=await call("qa-context",{query:"部署",timeline:true});
  assert.equal(result.events.length,16);
  assert.equal(result.clipped,true);
  assert.equal(result.events[0].position,1);
  assert.equal(result.events.at(-1).position,30);
  assert.deepEqual((await call("qa-context",{query:"？",timeline:true})).events,[]);
});

const distilledExample=()=>({tags:[{name:"发布流程",aliases:["release"],refs:[10]},{name:"质量检查",aliases:[],refs:[10]},{name:"测试验证",aliases:[],refs:[10]}],summary:"确定质量门槛和交付流程。",items:[{
  kind:"决策",title:"验收规范",detail:"提交之前运行测试。",basis:"用户陈述",
  keywords:["流水线"],questions:["发布前怎么检查？"],refs:[10],replaces:null,conflictsWith:null
}]});

test("manual one-session extraction joins summary, items, questions and original hits without model calls during search",async()=>{
  const model=fakeSynthesis(distilledExample);
  const {call}=await fixture({sessions:synthesisSessions},model);
  const id=synthesisSessions[0].id;
  const plan=await call("distill-plan",{id});
  assert.deepEqual(plan.ids,[id]);
  assert.equal(model.calls.length,0);
  await assert.rejects(call("distill-step",{key:plan.key,id:synthesisSessions[1].id}));
  await call("distill-step",{key:plan.key,id});
  assert.equal(model.calls[0].sessionId,id);
  assert.equal(model.calls[0].mode,"full");
  for(const query of ["质量门槛","验收规范","流水线","发布前怎么检查"]) {
    const {matches}=await call("qa-context",{query});
    assert.equal(matches.length,1);
    assert.equal(matches[0].summary,distilledExample().summary);
    assert.equal(matches[0].count,2);
    assert.deepEqual(matches[0].items[0].refs,[10]);
    assert.deepEqual(matches[0].turns,[]);
  }
  const raw=await call("qa-context",{query:"已提交",timeline:true});
  assert.equal(raw.events.length,2);
  const event=raw.events.find(e=>e.sessionId===id);
  assert.equal(event.position,20);
  assert.equal(event.turns[0].text,"已提交");
  assert.equal(raw.events.filter(e=>e.summary).length,1);
  assert.equal(model.calls.length,1);
  assert.equal((await call("open",{id,position:10})).rows[0].position,10);
  await call("clear-analyses");
  assert.equal((await call("qa-context",{query:"质量门槛"})).matches.length,0);
});

test("first batch resumes older sessions across agents, records empty output and does not advance on invalid refs", async()=>{
  let bad=true;
  const model=fakeSynthesis(input=>{
    if(input.source==="codex") return {summary:"",items:[]};
    const result=distilledExample();
    if(bad) result.items[0].refs=[99];
    return result;
  });
  const {call}=await fixture({sessions:synthesisSessions.map(s=>({...s,at:"2000-01-01"}))},model);
  const first=await call("distill-plan");
  const [id,other]=first.ids;
  await call("distill-step",{key:first.key,id});
  await assert.rejects(call("distill-step",{key:first.key,id:other}),/引用/);
  const resume=await call("distill-plan");
  assert.equal(resume.recent,false);
  bad=false;
  assert.equal((await call("distill-step",{key:resume.key,id})).skipped,true);
  await call("distill-step",{key:resume.key,id:other});
  assert.equal((await call("distill-plan")).recent,true);
  assert.deepEqual(model.calls.map(m=>m.source),["codex","claude-code","claude-code"]);
});

test("incremental distillation uses last message time, verifies prefix and preserves sparse source positions",async()=>{
  const {prepareDistillation,distill,validPrefix}=await import("../distill.js");
  const row=structuredClone(synthesisSessions[0]);
  const now=Date.parse("2026-12-12");
  row.at="2020-01-01";
  assert.equal(prepareDistillation(row,null,true,now),null);
  const saved={project:row.project,length:2,digest:transcriptDigest(row),summary:"验收",
    items:[{...distilledExample().items[0],id:"old",confirmed:false}]};
  row.messages.push({position:48,role:"user",text:"改为先构建。",at:"2026-11-12"});
  const batch=prepareDistillation(row,saved,true,now);
  assert.deepEqual(batch.input.messages.map(m=>m.position),[48]);
  assert.equal(batch.input.previousSummary,"验收");
  const result=distilledExample();
  Object.assign(result.items[0],{refs:[10,48],detail:"先构建。",replaces:"old"});
  const model=fakeSynthesis(()=>result);
  const next=await distill(model.llm,{},row,batch,new AbortController().signal);
  assert.equal(next.items.length,1);
  assert.equal(next.items[0].detail,"先构建。");
  assert.equal(next.history[0].id,"old");
  assert.equal(prepareDistillation(row,next),null);
  assert.equal(prepareDistillation(row,saved,true,now+1),null);
  row.messages[0].text="被改写";
  assert.equal(validPrefix(row,next),false);
  assert.equal(prepareDistillation(row,next).input.mode,"full");
});

test("summary timeline groups multiple original occurrences and rejects stale source text",async()=>{
  const row=structuredClone(synthesisSessions[0]);
  row.messages.push({role:"user",text:"提交之后呢？",at:"",position:37});
  const entry={...distilledExample(),project:row.project,length:3,digest:transcriptDigest(row),
    items:[{...distilledExample().items[0],id:"one",confirmed:false}]};
  const {call}=await fixture({sessions:[row],distilled:{[row.id]:entry}});
  assert.equal((await call("qa-context",{query:"提交",timeline:true})).events.length,1);
  const stale=await fixture({sessions:[row],distilled:{[row.id]:{...entry,digest:"old"}}});
  assert.equal((await stale.call("qa-context",{query:"流水线"})).matches.length,0);
  assert.equal((await stale.call("qa-context",{query:"提交",timeline:true})).events.length,2);
});

test("distillation board reads verified summaries without model calls or leaking other messages",async()=>{
  const model=fakeSynthesis(()=>{throw Error("no model calls");});
  const a=structuredClone(synthesisSessions[0]);
  a.messages[0].at="2026-01-01";
  a.messages[1].at="2026-12-12";
  const saved={project:a.project,length:2,digest:transcriptDigest(a),summary:"提交前测试",
    items:[{...distilledExample().items[0],id:"a",confirmed:false}],extractedAt:"2026-12-13"};
  a.messages.push({role:"user",text:"最新的私有内容",at:"2026-12-13",position:35});
  const b=synthesisSessions[1];
  const {call}=await fixture({sessions:[a,b],distilled:{[a.id]:saved,[b.id]:{...saved,digest:"stale"}}},model);
  const {rows}=await call("distill-list");
  assert.equal(rows.length,2);
  assert.equal(rows[0].status,"partial");
  assert.equal(rows[0].at,"2026-12-12");
  assert.equal(rows[0].items[0].at,"2026-01-01");
  assert.equal(rows[0].extractedAt,"2026-12-13");
  assert.equal(rows[1].status,"pending");
  assert.equal(rows[1].summary,undefined);
  assert.doesNotMatch(JSON.stringify(rows),/最新的私有内容/);
  assert.equal(model.calls.length,0);
});

test("board tracks empty, fully distilled and unavailable sessions independently",async()=>{
  const {distillationRows}=await import("../distill.js");
  const [a,b]=synthesisSessions;
  const saved={project:a.project,length:2,digest:transcriptDigest(a),summary:"",items:[]};
  const result=await distillationRows([a,b],{[a.id]:saved,[b.id]:saved},async r=>{
    if(r===b) throw Error("unavailable");
    return r;
  },()=>null,new AbortController().signal);
  assert.deepEqual(result.map(r=>r.status),["done","unavailable"]);
  assert.equal(result[0].items.length,0);
});

test("topic vocabulary is scoped, canonicalizes aliases, and indexes flat session tags",async()=>{
  const model=fakeSynthesis(input=>{
    const result=distilledExample();
    if(input.source==="claude-code") {
      result.tags[0]={name:"Release",aliases:[],refs:[10]};
      result.tags.push({name:"博客写作",aliases:[],refs:[20]});
    }
    return result;
  });
  const {call}=await fixture({sessions:synthesisSessions},model);
  const {key,ids}=await call("distill-plan");
  for(const id of ids) await call("distill-step",{id,key});
  assert.deepEqual(model.calls[0].knownTopics,[]);
  assert.deepEqual(model.calls[1].knownTopics,[{name:"发布流程",aliases:["release"]},{name:"质量检查",aliases:[]},{name:"测试验证",aliases:[]}]);
  const {rows}=await call("distill-list");
  assert.deepEqual(rows[1].tags.map(t=>t.name),["发布流程","质量检查","测试验证","博客写作"]);
  for(const query of ["发布流程","release","质量检查","测试验证"]) {
    const result=await call("qa-context",{query});
    assert.equal(result.matches.length,2);
  }
  assert.equal((await call("qa-context",{query:"博客写作"})).matches.length,1);
  assert.equal(model.calls.length,2);
  const {tagVocabulary}=await import("../distill.js");
  assert.deepEqual(tagVocabulary({a:rows[0]},{project:"/unrelated"}),[]);
  assert.deepEqual(tagVocabulary({a:{...rows[0],project:""}},{project:""}),[]);
});

test("missing and fabricated tags do not commit a distillation cursor",async()=>{
  const model=fakeSynthesis(()=>{
    const result=distilledExample();
    if(model.calls.length===1) delete result.tags;
    else result.tags[0].refs=[999];
    return result;
  });
  const {call}=await fixture({sessions:[synthesisSessions[0]]},model);
  const {key,ids:[id]}=await call("distill-plan");
  await assert.rejects(call("distill-step",{key,id}),/标签/);
  await assert.rejects(call("distill-step",{key,id}),/引用/);
  assert.equal((await call("distill-list")).rows[0].status,"pending");
});

test("empty native sessions are separate from sessions awaiting extraction",async()=>{
  const {distillationRows}=await import("../distill.js");
  const row={id:"dsh:blank",source:"dsh",project:"",at:""};
  const [blank]=await distillationRows([row],{},async()=>({...row,messages:[]}),()=>null,new AbortController().signal);
  assert.equal(blank.status,"empty");
});

test("legacy labels flatten in search and management without model calls or fabricated references",async()=>{
  const row=synthesisSessions[0];
  const tags={primary:[{name:"发布流程",aliases:["release"],refs:[10]}],
    secondary:["RELEASE","质量检查"],activities:["质量检查","测试验证"]};
  const saved={tags,project:row.project,length:2,digest:transcriptDigest(row),summary:"提交前检查",items:[]};
  const model=fakeSynthesis(()=>{throw Error("unexpected model call");});
  const {call}=await fixture({sessions:[row],distilled:{[row.id]:saved}},model);
  const board=(await call("distill-list")).rows[0];
  assert.deepEqual(board.tags.map(t=>t.name),["发布流程","质量检查","测试验证"]);
  assert.deepEqual(board.tags.map(t=>t.refs),[[10],[],[]]);
  for(const query of ["release","质量检查","测试验证"]) {
    assert.deepEqual((await call("qa-context",{query})).matches[0].tags,board.tags);
  }
  const {key}=await call("distill-plan",{id:row.id});
  assert.equal((await call("distill-step",{key,id:row.id})).skipped,true);
  assert.equal(model.calls.length,0);
});

test("fast distillation board bounds reads for 300 native sessions and never reports unchecked evidence", async () => {
  let reads = 0;
  const headers = Array.from({ length: 300 }, (_, i) => ({
    header: { id: String(i), cwd: "/demo", createdAt: Date.UTC(2026, 11, 14) - i * 1000 }
  }));
  const sessionQuery = {
    listSessions: async () => headers,
    async readSession(id) {
      reads++;
      if (id === "299") throw Error("unavailable");
      return { session: { cwd: "/demo" }, events: id === "298" ? [] : [
        { type: "user/message", seq: 1, data: { content: "任务 " + id } }
      ] };
    }
  };
  const stale = { project: "/demo", length: 1, digest: "obsolete", summary: "旧摘要不可见", items: [] };
  const { call } = await fixture({ distilled: { "dsh:200": stale } }, { sessionQuery });
  const first = await call("distill-list", { fast: true });
  assert.equal(reads, 12);
  assert.equal(first.rows.length, 300);
  assert.equal(first.checking, 288);
  assert.equal(first.rows[0].title, "任务 0");
  assert.equal(first.rows[200].status, "checking");
  assert.doesNotMatch(JSON.stringify(first), /旧摘要不可见/);
  const full = await call("distill-list");
  assert.equal(full.checking, 0);
  assert.equal(full.rows[200].status, "pending");
  assert.equal(full.rows[298].status, "empty");
  assert.equal(full.rows[299].status, "unavailable");
  assert.doesNotMatch(JSON.stringify(full), /旧摘要不可见/);
});

test("fast distillation board uses local digests even beyond its read budget", async () => {
  const { distillationRows } = await import("../distill.js");
  const rows = Array.from({length: 300}, (_, i) => ({
    id: "codex:" + i, source: "codex", local: true, project: "/repo", at: "2026-12-14"
  }));
  const saved = Object.fromEntries(rows.map(row => [row.id, {
    project: row.project, digest: row.id, activityAt: row.at, summary: "核对过的内容", length: 1, items: []
  }]));
  let reads = 0;
  const result = await distillationRows(rows, saved, async () => { reads++; },
    row => ({ digest: row.id === "codex:99" ? "changed" : row.id }), new AbortController().signal, 0);
  assert.equal(reads, 0);
  assert.equal(result.filter(r => r.status === "done").length, 299);
  assert.equal(result[99].status, "checking");
  assert.equal(result[99].summary, undefined);
});

test("distillation masks both directions, preserves original evidence and bounds text without extra calls",async()=>{
  const row=structuredClone(synthesisSessions[0]);
  const secret="syntheticCredential9876";
  row.messages[0].text+=' password="two words '+secret+'"\nAuthorization: Bearer '+secret+
    '\n-----BEGIN OPENSSH PRIVATE KEY-----\n'+secret+'\n-----END OPENSSH PRIVATE KEY-----';
  const model=fakeSynthesis(()=>{
    const result=distilledExample();
    result.summary="开始\n"+"😀".repeat(90)+"未通过验收";
    result.tags[0].name="构建".repeat(40);
    delete result.tags[0].aliases;
    const item=result.items[0];
    delete item.replaces;
    delete item.conflictsWith;
    item.title="标题".repeat(45);
    item.detail="密钥："+secret+"，"+"说明".repeat(300)+"请复核";
    item.keywords=["ghp_"+secret];
    item.questions=["问".repeat(200)+"？"];
    return result;
  });
  const {call}=await fixture({sessions:[row]},model);
  const {key}=await call("distill-plan");
  await call("distill-step",{key,id:row.id});
  assert.equal(model.calls.length,1);
  assert.ok(!JSON.stringify(model.calls).includes(secret));
  const {data}=await call("backup");
  assert.deepEqual(data.sessions[0],row);
  const saved=data.distilled[row.id];
  assert.equal(saved.digest,transcriptDigest(row));
  assert.ok(!JSON.stringify(saved).includes(secret));
  assert.ok(saved.summary.length<=60 && saved.summary.isWellFormed());
  assert.match(saved.summary,/^开始 .*….*未通过验收$/u);
  assert.equal(saved.tags[0].name.length,36);
  assert.deepEqual(saved.tags[0].aliases,[]);
  const item=saved.items[0];
  assert.equal(item.detail.length,400);
  assert.match(item.detail,/已掩码.*….*请复核$/);
  assert.equal(item.title.length,70);
  assert.equal(item.questions[0].length,150);
  assert.equal(item.replaces,null);
  assert.equal(item.conflictsWith,null);
  assert.deepEqual(item.refs,[10]);
});

test("missing evidence, incomplete context and invalid types have distinct safe diagnostics and no cursor",async()=>{
  const row=synthesisSessions[0];
  const model=fakeSynthesis(()=>{
    const result=distilledExample();
    switch(model.calls.length){
      case 1: delete result.items[0].refs;break;
      case 2: delete result.tags[0].refs;break;
      case 3: result.items[0].basis="不应回显的内容";break;
      case 4: return {error:"need_context"};
      case 5: result.items[0].questions=[];break;
    }
    return result;
  });
  const {call}=await fixture({sessions:[row]},model);
  const {key}=await call("distill-plan");
  for(const reason of [/第 1 条记忆的来源消息编号缺失/,/第 1 条标签的来源消息编号缺失/,/依据类型格式/,/上下文/,/检索问题为空/]){
    await assert.rejects(call("distill-step",{key,id:row.id}),err=>reason.test(err.message)&&!err.message.includes("不应回显"));
    assert.equal((await call("distill-list")).rows[0].status,"pending");
  }
  assert.equal((await call("distill-step",{key,id:row.id})).done,true);
});

test("an empty incremental result retains prior items and masks the historical context",async()=>{
  const {prepareDistillation,distill}=await import("../distill.js");
  const row=structuredClone(synthesisSessions[0]);
  row.messages[0].text="token=syntheticContextSecret";
  const prior={...distilledExample(),project:row.project,length:row.messages.length,digest:transcriptDigest(row),
    items:[{...distilledExample().items[0],id:"old",confirmed:false}]};
  row.messages.push({role:"user",text:"谢谢",at:"2026-12-14",position:90});
  const model=fakeSynthesis(()=>({summary:"",tags:null,items:[]}));
  const result=await distill(model.llm,{},row,prepareDistillation(row,prior),new AbortController().signal);
  assert.doesNotMatch(JSON.stringify(model.calls),/syntheticContextSecret/);
  assert.equal(result.summary,prior.summary);
  assert.deepEqual(result.items,prior.items);
  assert.deepEqual(result.tags,prior.tags);
  assert.equal(result.length,row.messages.length);
});

test("pending batch covers 150 selected older sessions only and does not complete the first global pass",async()=>{
  const selected=Array.from({length:150},(_,i)=>({...synthesisSessions[0],id:"codex:q"+i,at:"2000-01-01"}));
  const model=fakeSynthesis(()=>({summary:"",tags:null,items:[]}));
  const {call}=await fixture({sessions:[...selected,...synthesisSessions]},model);
  const ids=selected.map(r=>r.id);
  const scope={ids,agent:"codex",project:selected[0].project};
  for(const change of [{ids:[]},{ids:["codex:none"]},{ids:[ids[0],ids[0]]},{project:"/else"},{agent:"claude-code"}])
    await assert.rejects(call("distill-pending-plan",{...scope,...change}),/范围|变化/);
  const plan=await call("distill-pending-plan",scope);
  assert.deepEqual(plan.ids,ids);
  assert.equal(model.calls.length,0);
  await assert.rejects(call("distill-step",{id:synthesisSessions[0].id,key:plan.key}),/计划/);
  for(const id of ids) await call("distill-step",{id,key:plan.key});
  assert.deepEqual(model.calls.map(c=>c.sessionId),ids);
  assert.equal((await call("distill-plan")).recent,false);
  const again=await call("distill-pending-plan",scope);
  assert.equal((await call("distill-step",{key:again.key,id:ids[0]})).skipped,true);
  assert.equal(model.calls.length,150);
});

test("pending batch bypasses the global date limit and continues from a verified prefix",async()=>{
  const row={...synthesisSessions[0],at:"2000-01-01"};
  const prior={project:row.project,length:1,digest:transcriptDigest({messages:row.messages.slice(0,1)}),
    summary:"历史总结",items:[]};
  const model=fakeSynthesis(()=>({summary:"",tags:null,items:[]}));
  const {call}=await fixture({sessions:[row],distilledOnce:true,distilled:{[row.id]:prior}},model);
  const full=await call("distill-plan");
  assert.equal((await call("distill-step",{id:row.id,key:full.key})).skipped,true);
  const plan=await call("distill-pending-plan",{ids:[row.id],project:null,agent:""});
  assert.equal(plan.recent,false);
  await call("distill-step",{id:row.id,key:plan.key});
  assert.deepEqual(model.calls[0].messages.map(m=>m.position),[20]);
  assert.equal((await call("distill-plan")).recent,true);
});

async function settledTask(call) {
  for(let i=0;i<200;i++) {
    const task=await call("distill-status");
    if(!task?.running) return task;
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  assert.fail("background task did not settle");
}

test("host runs confirmed distillation independently, rejects concurrent requests and continues after one failure",async()=>{
  let release;
  const blocked=new Promise(resolve=>{release=resolve;});
  const model=fakeSynthesis(async input=>{
    await blocked;
    if(input.source==="codex") throw Error("模拟失败");
    return distilledExample();
  });
  const {call}=await fixture({sessions:synthesisSessions},model);
  assert.equal(await call("distill-status"),null);
  const plan=await call("distill-plan");
  await assert.rejects(call("distill-start",{key:"invalid"}),/计划/);
  assert.equal(model.calls.length,0);
  const task=await call("distill-start",{key:plan.key});
  assert.equal(task.total,2);
  assert.equal(task.running,true);
  assert.equal((await call("distill-status")).id,task.id);
  await assert.rejects(call("distill-plan"),/后台/);
  await assert.rejects(call("distill-start",{key:plan.key}),/计划/);
  await assert.rejects(call("distill-step",{id:plan.ids[1],key:plan.key}),/后台/);
  await assert.rejects(call("distill-stop",{id:"old"}),/变化/);
  release();
  const result=await settledTask(call);
  assert.equal(result.failed,1);
  assert.equal(result.processed,1);
  assert.match(result.error,/模型请求失败/);
  assert.doesNotMatch(result.error,/模拟失败/);
  assert.equal(model.calls.length,2);
  assert.equal((await call("distill-plan")).recent,false);
});

test("stop keeps completed sessions and prevents late writes, next run skips saved work",async()=>{
  let unblock,entered;
  const inside=new Promise(resolve=>{entered=resolve;});
  const blocked=new Promise(resolve=>{unblock=resolve;});
  const model=fakeSynthesis(async input=>{
    if(input.source==="claude-code"){entered();await blocked;}
    return distilledExample();
  });
  const {call}=await fixture({sessions:synthesisSessions},model);
  const {key}=await call("distill-plan");
  const task=await call("distill-start",{key});
  await inside;
  assert.equal((await call("distill-status")).processed,1);
  await call("distill-stop",{id:task.id});
  unblock();
  const stopped=await settledTask(call);
  assert.equal(stopped.stopped,true);
  assert.equal(stopped.failed,0);
  assert.deepEqual((await call("distill-list")).rows.map(r=>r.status),["done","pending"]);
  const retry=await call("distill-plan");
  await call("distill-start",{key:retry.key});
  const final=await settledTask(call);
  assert.equal(final.skipped,1);
  assert.equal(final.processed,1);
  assert.equal((await call("distill-plan")).recent,true);
});

test("background queue honors the confirmed scope and clearing AI cache invalidates outstanding writes",async()=>{
  let release,entered;
  const inside=new Promise(resolve=>{entered=resolve;});
  const blocked=new Promise(resolve=>{release=resolve;});
  const model=fakeSynthesis(async()=>{entered();await blocked;return distilledExample();});
  const {call}=await fixture({sessions:synthesisSessions},model);
  const {key}=await call("distill-pending-plan",{ids:[synthesisSessions[0].id],project:null,agent:"codex"});
  await call("distill-start",{key});
  await inside;
  await call("clear-analyses");
  release();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(await call("distill-status"),null);
  assert.equal((await call("auto-status")).distilled,0);
  assert.equal(model.calls.length,1);
});

test("my instructions counts user inputs only, preserves short prompts and links to the original position",async()=>{
  const sessions=["codex","chatgpt"].map((source,i)=>({source,id:source+":s",title:"任务",at:"2026-12-01",project:i?"/b":"/a",
    messages:["继续","合并并推送","<environment_context>工具","请使用 token: secret123","谢谢",i?"继续":"规划方案"].map((text,j)=>
      ({text,role:"user",at:"2026-12-01",position:j+12})).concat({role:"assistant",at:"",text:"继续"})}));
  const {call}=await fixture({sessions});
  let report;
  for(let i=0;i<100;i++){
    report=await call("instructions");
    if(!report.pending&&!report.scan?.active) break;
    await new Promise(r=>setTimeout(r,5));
  }
  assert.equal(report.covered,2);
  assert.equal(report.total,6);
  assert.equal(report.unique,3);
  assert.equal(report.items[0].text,"继续");
  assert.equal(report.items[0].count,3);
  assert.equal(report.items[0].sessions,2);
  assert.doesNotMatch(JSON.stringify(report),/secret123|环境提示|environment_context/);
  const scoped=await call("instructions",{project:"/a",agent:"codex",query:"合并"});
  assert.equal(scoped.pending,0);
  assert.equal(scoped.total,1);
  const hit=scoped.items[0].hits[0];
  const result=await call("open",{id:hit.sessionId,position:hit.position});
  assert.equal(result.rows.find(m=>m.position===hit.position).text,"合并并推送");
  assert.equal((await call("instructions",{kind:"继续执行"})).unique,1);
});

test("instruction projection is lazy, cached and invalidated with the index",async()=>{
  const row={id:"codex:test",source:"codex",project:"",at:"",title:"任务",
    messages:["A","B"].map(end=>({role:"user",text:"修改".repeat(180)+end,at:""}))};
  let reads=0;
  const store=await openIndex("");
  const timeline=timelineIndex(store,{},async r=>{reads++;return r;});
  const lookup=timeline.instructions([row]);
  assert.equal(reads,0);
  assert.ok(lookup(row).pending);
  for(let i=0;i<20&&lookup(row).pending;i++) await new Promise(resolve=>setImmediate(resolve));
  const {inputs}=lookup(row);
  assert.equal(reads,1);
  assert.equal(inputs.length,2);
  assert.equal(inputs[0].text,inputs[1].text);
  assert.notEqual(inputs[0].id,inputs[1].id);
  assert.ok(inputs[0].clipped);
  assert.equal(store.status().entries,1);
  timeline.clear();
  assert.ok(lookup(row).pending);
  timeline.close();
});

async function inputsReady(call) {
  for(let i=0;i<100;i++){
    const report=await call("instructions");
    if(!report.pending&&!report.scan?.active) return report;
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  assert.fail("inputs not ready");
}
const instructionRows=[...synthesisSessions,{...synthesisSessions[0],id:"codex:two",messages:
  ["继续","继续","蓝色太重了","api_key: secret123"].map(text=>({role:"user",text,at:""}))}];
const classified=({inputs})=>({items:inputs.map(({n})=>({n,kind:"反馈与纠正",intent:"调整视觉风格"}))});

test("instruction analysis covers all types across filters, deduplicates and supports forced reanalysis",async()=>{
  const model=fakeSynthesis(classified);
  const {call}=await fixture({sessions:instructionRows},model);
  const before=await inputsReady(call);
  assert.equal(before.distinct,4);
  const plan=await call("instructions-plan",{agent:"none",kind:"待分析"});
  assert.equal(plan.total,4);
  assert.equal(model.calls.length,0);
  await assert.rejects(call("instructions-start",{key:plan.key,force:true}),/重新确认/);
  await call("instructions-start",{key:plan.key});
  assert.equal((await settledTask(call)).processed,4);
  assert.equal(model.calls[0].inputs.length,4);
  assert.doesNotMatch(JSON.stringify(model.calls),/private|secret123|已提交|原始标题|codex/);
  const after=await inputsReady(call);
  assert.equal(after.analyzed,4);
  assert.equal(after.items[0].intent,"调整视觉风格");
  assert.equal(after.items[0].count,2);
  assert.equal((await call("instructions-plan")).total,0);
  const again=await call("instructions-plan",{force:true});
  await call("instructions-start",{key:again.key,force:true});
  assert.equal((await settledTask(call)).processed,4);
  assert.equal(model.calls.length,2);
  await call("clear-analyses");
  assert.equal((await inputsReady(call)).analyzed,0);
});

test("instruction analysis saves valid entries only, retries gaps and rechecks model",async()=>{
  const model=fakeSynthesis(payload=>{
    const {items}=classified(payload);
    if(items.length===4) {
      items[0].kind="其他输入";
      items[1].intent="token: hidden";
      items.push(items[2]);
    }
    return {items};
  });
  const {call}=await fixture({sessions:instructionRows},model);
  await inputsReady(call);
  const plan=await call("instructions-plan");
  await call("instructions-start",{key:plan.key});
  assert.equal((await settledTask(call)).failed,3);
  const retry=await call("instructions-plan");
  assert.equal(retry.total,3);
  await call("instructions-start",{key:retry.key});
  assert.equal((await settledTask(call)).processed,3);
  const again=await call("instructions-plan",{force:true});
  model.change();
  await assert.rejects(call("instructions-start",{key:again.key,force:true}),/重新确认/);
});

test("stopping instruction analysis keeps completed batches and rejects late writes",async()=>{
  const block=Promise.withResolvers();
  const model=fakeSynthesis(async payload=>{
    if(model.calls.length===2) await block.promise;
    return classified(payload);
  });
  const sessions=[{...instructionRows[0],messages:Array.from({length:20},(_,i)=>({role:"user",text:"问题"+i,at:""}))}];
  const {call}=await fixture({sessions},model);
  await inputsReady(call);
  const plan=await call("instructions-plan");
  assert.equal(plan.batches,2);
  const run=await call("instructions-start",{key:plan.key});
  for(let i=0;i<50&&model.calls.length<2;i++) await new Promise(resolve=>setImmediate(resolve));
  await assert.rejects(call("distill-plan"),/后台/);
  await call("distill-stop",{id:run.id});
  block.resolve();
  assert.equal((await settledTask(call)).processed,16);
  assert.equal((await call("instructions-plan")).total,4);
});

test("instruction index survives SQLite restart and only rereads changed logs",async t=>{
  const roots=await sandbox(t);
  const home=path.dirname(roots[0].dir);
  const rows=Array.from({length:12},(_,i)=>({local:true,id:"codex:"+i,source:"codex",project:"/app",at:""}));
  let reads=0,version=1;
  const local={stamp:id=>id==="codex:2"?String(version):"1",list:async()=>({rows}),
    read:async id=>{reads++;return {messages:[{role:"user",text:"继续 "+local.stamp(id)}]};}};
  let store=await openIndex(home);
  assert.ok(store.status().path);
  const first=await fixture({},null,local,store);
  assert.equal((await inputsReady(first.call)).total,12);
  assert.equal(reads,12);
  store.close();
  store=await openIndex(home);
  t.after(()=>store.close());
  const second=await fixture({},null,local,store);
  const warm=await second.call("instructions");
  assert.equal(warm.pending,0);
  assert.equal(warm.total,12);
  assert.equal(reads,12);
  version++;
  const changed=await second.call("instructions");
  assert.equal(changed.pending,1);
  assert.equal(changed.total,11);
  assert.equal((await inputsReady(second.call)).unique,2);
  assert.equal(reads,13);
});

test("inactive DSH inputs keep counts during refresh and after failure, then retry only failed sessions",async()=>{
  const store=await openIndex("");
  const rows=[0,1].map(i=>({source:"dsh",id:"dsh:"+i,at:"",project:"",live:false}));
  const reads=[0,0];
  let fail=false;
  const index=timelineIndex(store,{},async row=>{
    const i=Number(row.id.slice(4));
    reads[i]++;
    if(fail&&i===1) throw Error("unavailable");
    return {messages:[{role:"user",text:"继续"}]};
  });
  const lookup=index.instructions(rows);
  async function settle(){
    for(let i=0;i<50&&rows.some(r=>lookup(r).pending);i++) await new Promise(resolve=>setImmediate(resolve));
  }
  await settle();
  index.close();
  for(const k of store.keys()) store.set(k,{...store.get(k),checked:Date.now()-120000});
  const cold=timelineIndex(store,{},async row=>{
    const i=Number(row.id.slice(4));
    reads[i]++;
    if(fail&&i===1) throw Error("unavailable");
    return {messages:[{role:"user",text:"修改"}]};
  });
  const current=cold.instructions(rows);
  const {instructionReport}=await import("../instructions.js");
  const report=()=>instructionReport(rows,current,{});
  assert.equal(report().pending,0);
  rows[1].live=true;
  fail=true;
  assert.equal(report().updating,1);
  assert.equal(report().total,2);
  for(let i=0;i<20&&report().pending;i++) await new Promise(resolve=>setImmediate(resolve));
  assert.equal(report().failed,1);
  assert.equal(report().retained,1);
  assert.equal(report().total,2);
  fail=false;
  cold.retryInputs(false);
  for(let i=0;i<20&&report().pending;i++) await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(reads,[1,3]);
  assert.equal(report().unique,2);
  cold.prune([],true);
  assert.equal(store.status().entries,0);
  cold.close();
});

test("instruction plan and start join active log scans and await cold inputs before calling the model",async t=>{
  const roots=await sandbox(t);
  await mkdir(roots[0].dir,{recursive:true});
  const file=path.join(roots[0].dir,"instructions.jsonl");
  await writeFile(file,line("sample","检查新项目"));
  const local=localCatalog(roots);
  t.after(()=>local.close());
  const model=fakeSynthesis(classified);
  const {call}=await fixture({},model,local);
  assert.equal((await local.list(true,true)).scan.active,true);
  const plan=await call("instructions-plan");
  assert.equal(plan.total,1);
  assert.equal(model.calls.length,0);
  assert.equal((await local.list(true,true)).scan.active,true);
  await call("instructions-start",{key:plan.key});
  assert.equal((await settledTask(call)).processed,1);
  assert.deepEqual(model.calls,[{inputs:[{n:1,text:"检查新项目"}]}]);
  const again=await call("instructions-plan",{force:true});
  await appendFile(file,line("sample","这是未确认的新增内容"));
  await local.list(true,true);
  await assert.rejects(call("instructions-start",{key:again.key,force:true}),/重新确认/);
  assert.equal(model.calls.length,1);
});

test("2066 inputs publish saved progress while model batch two is still running",async()=>{
  const block=Promise.withResolvers();
  const second=Promise.withResolvers();
  const model=fakeSynthesis(async payload=>{
    if(model.calls.length===2) {second.resolve();await block.promise;}
    return classified(payload);
  });
  const sessions=[{...synthesisSessions[0],messages:Array.from({length:2066},(_,i)=>({role:"user",text:"优化第 "+i+" 个模块",at:""}))}];
  const {call}=await fixture({sessions},model);
  const plan=await call("instructions-plan");
  assert.equal(plan.batches,130);
  await call("instructions-start",{key:plan.key});
  await second.promise;
  try {
    const task=await call("distill-status");
    assert.equal(task.batch,2);
    assert.equal(task.stage,"等待模型响应");
    assert.equal(task.processed,16);
    assert.equal((await call("instructions")).analyzed,16);
  } finally {block.resolve();}
  const done=await settledTask(call);
  assert.equal(done.processed,2066);
  assert.equal(model.calls.length,130);
  assert.equal((await call("instructions")).analyzed,2066);
});

test("instruction model errors show HTTP status without provider response text",async()=>{
  const model=fakeSynthesis(()=>{throw Object.assign(Error("sensitive provider detail"),{status:429});});
  const {call}=await fixture({sessions:instructionRows},model);
  const plan=await call("instructions-plan");
  await call("instructions-start",{key:plan.key});
  const status=await settledTask(call);
  assert.match(status.error,/HTTP 429/);
  assert.doesNotMatch(status.error,/sensitive/);
  assert.equal(status.processed,0);
});

test("failed sessions keep separate diagnostics and scoped retry only clears successful rows",async()=>{
  let retry=false;
  const model=fakeSynthesis(input=>{
    if(input.source==="codex") {
      if(retry) return distilledExample();
      return {error:"need_context"};
    }
    throw Error("sensitive provider detail");
  });
  const {call}=await fixture({sessions:synthesisSessions},model);
  const plan=await call("distill-plan");
  await call("distill-start",{key:plan.key});
  assert.equal((await settledTask(call)).failed,2);
  const list=async()=> (await call("distill-list")).rows;
  const rows=await list();
  const target=rows.find(r=>r.source==="codex");
  assert.match(target.failure,/上下文/);
  assert.doesNotMatch(JSON.stringify(rows),/sensitive provider/);
  retry=true;
  const {key}=await call("distill-pending-plan",{ids:[target.sessionId],project:null,agent:"codex"});
  await call("distill-start",{key});
  assert.equal((await settledTask(call)).processed,1);
  assert.deepEqual((await list()).filter(r=>r.failure).map(r=>r.source),["claude-code"]);
  assert.equal(model.calls.length,3);
  await call("clear-analyses");
  assert.ok((await list()).every(r=>!r.failure));
});

test("failure diagnostics survive restart, redact payloads and count only actual failed attempts",async()=>{
  const id=synthesisSessions[0].id;
  let success=false;
  const model=fakeSynthesis(()=>{
    if(!success) throw Error("private provider response");
    return distilledExample();
  });
  const run=async api=>{
    const {key}=await api.call("distill-plan",{id});
    await api.call("distill-start",{key});
    return settledTask(api.call);
  };
  const first=await fixture({sessions:[synthesisSessions[0]]},model);
  await run(first);
  const saved=first.snapshot();
  assert.doesNotMatch(JSON.stringify(saved),/private provider response/);
  const second=await fixture(saved,model);
  const row=async()=> (await second.call("distill-list")).rows[0];
  assert.equal((await row()).attempts,1);
  assert.ok(Date.parse((await row()).failureAt));
  await run(second);
  assert.equal((await row()).attempts,2);
  success=true;
  await run(second);
  assert.equal((await row()).failure,undefined);
  assert.equal(second.snapshot().distillFailures[id],undefined);
});

test("30-day skip preserves a rate-limited session until explicit retry",async()=>{
  const session={...synthesisSessions[0],at:"2000-01-01"};
  const model=fakeSynthesis(()=>{throw Object.assign(Error("private"),{status:429});});
  const api=await fixture({sessions:[session],distilledOnce:true},model);
  for(const scope of [{id:session.id},{}]) {
    const {key}=await api.call("distill-plan",scope);
    await api.call("distill-start",{key});
    await settledTask(api.call);
    const [row]=(await api.call("distill-list")).rows;
    assert.match(row.failure,/HTTP 429/);
    assert.equal(row.attempts,1);
  }
  assert.equal(model.calls.length,1);
  await api.call("remove",{id:session.id});
  assert.equal(api.snapshot().distillFailures[session.id],undefined);
});

const preferenceFields={category:"工作习惯",scope:"场景",duration:"长期",when:"开发时",except:"只讨论方案时",signal:"重复行为"};
test("manual comparison requires preview and two sessions, retains sources without transmitting paths",async()=>{
  const model=fakeSynthesis(input=>input.items?{findings:[{...preferenceFields,title:"提交前先测试",text:"两次提交都要求先运行测试，后续提交应先验证。",refs:[0,1]}]}:distilledExample());
  const {call}=await fixture({sessions:synthesisSessions},model);
  for(const {id} of synthesisSessions){
    const p=await call("distill-plan",{id});
    await call("distill-step",{key:p.key,id});
  }
  const preview=await call("group-preview");
  assert.equal(preview.count,2);
  await assert.rejects(call("group-run",{key:"bad"}));
  assert.equal(model.calls.length,2);
  assert.equal((await call("group-run",{key:preview.key})).added,1);
  assert.doesNotMatch(JSON.stringify(model.calls[2]),/private|codex:one|claude-code:one/);
  const result=await call("distill-list");
  assert.equal(result.findings[0].refs.length,2);
  assert.equal(result.findings[0].refs[0].position,10);
  assert.equal((await call("group-preview")).count,0);
  assert.equal(model.calls.length,3);
});

test("comparison resumes from last saved batch, refuses invalid refs and permits no findings",async()=>{
  const {groupPlan,runGroups}=await import("../consolidate.js");
  const rows=Array.from({length:50},(_,i)=>({sessionId:"codex:"+i,summary:"发布",items:[
    {...distilledExample().items[0],basis:i===49?"待核实":"用户陈述"}
  ]}));
  let review;
  const model=fakeSynthesis(()=>({findings:model.calls.length===2?[{...preferenceFields,title:"提交验证",text:"从手动执行测试改为自动化测试。",refs:[0,999]}]:[]}));
  const run=()=>runGroups(groupPlan(rows,review),model.llm,{},new AbortController().signal,
    saved=>{review=saved;});
  await assert.rejects(run(),/第 2 批.*引用编号越界/);
  assert.equal(review.done.length,48);
  await run();
  assert.deepEqual(model.calls.map(c=>c.items.filter(i=>i.focus).length),[48,1,1]);
  assert.equal(groupPlan(rows,review).pending.length,0);
  assert.deepEqual(review.findings,[]);
});

test("only repeated preferences are promoted, one-off requests stay scoped and traceable",async()=>{
  const {groupPlan,runGroups,pruneGroups}=await import("../consolidate.js");
  const rows=["群聊限制 120 字","群聊改为 15 字","安装记忆插件","记忆插件改为本地搜索"].map((detail,i)=>({
    sessionId:"agent:"+i,summary:detail,at:"2026-06-0"+(i+1),items:[{...distilledExample().items[0],kind:"偏好",detail}]
  }));
  const findings=[
    {...preferenceFields,title:"群聊只说结论",text:"群聊的回复上限从 120 字收紧到 15 字。",refs:[1,0]},
    {kind:"项目演进",title:"记忆插件转向本地搜索",text:"从初次安装记忆插件到后续采用本地搜索。",refs:[2,3]}
  ];
  let review;
  const model=fakeSynthesis(()=>({findings}));
  const run=()=>runGroups(groupPlan(rows),model.llm,{},new AbortController().signal,r=>{review=r;});
  const result=await run();
  assert.match(result.skipped,/非个人偏好/);
  const {findings:shown,requests}=groupPlan(rows,review);
  assert.deepEqual(shown.map(f=>f.refs.map(r=>r.detail)),[rows.slice(0,2).map(r=>r.summary)]);
  assert.deepEqual(requests.map(r=>r.detail),rows.slice(2).reverse().map(r=>r.summary));
  assert.equal(groupPlan(rows.slice(1),review).findings.length,0);
  assert.equal(pruneGroups({preferenceReview:review,distilled:{"agent:0":rows[0]}},"agent:0").preferenceReview.findings.length,0);
  rows[1].sessionId=rows[0].sessionId;
  findings.pop();
  await assert.rejects(run(),/第 1 批.*仅引用同一会话/);
});

test("mixed model output keeps valid numeric-string references and reports individual errors",async()=>{
  const {groupPlan,runGroups}=await import("../consolidate.js");
  const rows=[0,1].map(i=>({sessionId:"agent:"+i,summary:"发布",items:[distilledExample().items[0]]}));
  const good={...preferenceFields,title:"提交前测试",text:"两次提交前用户均明确要求先执行测试。",refs:["0","1"],confidence:1};
  const model=fakeSynthesis(()=>({findings:[null,{...good,refs:[0,99]},good,{...good,refs:[0,0]}]}));
  let saved;
  const result=await runGroups(groupPlan(rows),model.llm,{},new AbortController().signal,r=>{saved=r;});
  assert.equal(result.added,1);
  assert.match(result.skipped,/字段格式异常 1 条、引用编号越界 1 条、仅引用同一会话 1 条/);
  assert.equal(saved.findings[0].confidence,undefined);
  assert.equal(saved.done.length,2);
  assert.equal(model.calls.length,1);
});

test("one-off preferences appear locally and assistant reports never count as user evidence",async()=>{
  const {groupPlan}=await import("../consolidate.js");
  const rows=["用户陈述","助手报告","待核实","用户验证"].map((basis,i)=>({
    sessionId:"a:"+i,summary:"回复格式",items:[{...distilledExample().items[0],kind:"偏好",basis,
      conflictsWith:i===3?"earlier":null}]
  }));
  const plan=groupPlan(rows);
  assert.equal(plan.pending.length,1);
  assert.equal(plan.batches.length,1);
  assert.deepEqual(plan.requests.map(r=>r.sessionId),["a:0"]);
});

test("preference lifecycle through DSH preview, audit, edit, confirm, export, archive and deletion",async()=>{
  const item={...preferenceFields,title:"提交前测试",text:"提交代码之前先执行项目测试。",signal:"明确声明"};
  const model=fakeSynthesis(input=>input.prior?{findings:[{...item,refs:[0]}]}:input.items?
    {checks:[{...item,n:0,reason:"只在这次提出",verdict:"仅本次"}]}:distilledExample());
  const id=synthesisSessions[0].id;
  const {call}=await fixture({sessions:[synthesisSessions[0]]},model);
  const first=await call("distill-plan",{id});
  await call("distill-step",{id,key:first.key});
  const preview=await call("group-preview");
  await call("group-run",{key:preview.key});
  const audit=await call("audit-preview");
  assert.equal(audit.count,1);
  assert.equal(audit.quotes,1);
  await assert.rejects(call("audit-run",{key:"expired"}));
  assert.equal(model.calls.length,2);
  assert.equal((await call("audit-run",{key:audit.key})).limited,1);
  assert.equal((await call("audit-preview")).count,0);
  const list=async()=>(await call("distill-list")).findings;
  const change=async(action,fields)=>{
    const {id,revision}=(await list())[0];
    return call("preference-change",{id,revision,action,fields});
  };
  assert.equal((await list())[0].duration,"临时");
  await assert.rejects(call("preference-guide",{}));
  await change("编辑",item);
  await change("确认");
  const guide=await call("preference-guide",{format:"AGENTS.md"});
  assert.equal(guide.name,"AGENTS.md");
  assert.match(guide.text,/提交前测试/);
  await change("停用");
  await assert.rejects(call("preference-guide",{}));
  await change("删除");
  assert.equal((await list()).length,0);
  assert.equal(model.calls.length,3);
});

test("preference mutations read only referenced sessions and batch 100 confirmations in one atomic write",async()=>{
  const {groupPlan}=await import("../consolidate.js");
  const {makeCard}=await import("../preferences.js");
  const docs=Array.from({length:501},(_,i)=>({...structuredClone(synthesisSessions[0]),id:"codex:perf-"+i,local:true}));
  const distilled=Object.fromEntries(docs.map(doc=>[doc.id,{
    ...distilledExample(),project:doc.project,length:doc.messages.length,digest:transcriptDigest(doc),
    items:[{...distilledExample().items[0],id:"item",confirmed:false}]
  }]));
  const plan=groupPlan([{sessionId:docs[0].id,project:docs[0].project,summary:"测试",items:distilled[docs[0].id].items}]);
  const cards=Array.from({length:102},(_,i)=>makeCard({...preferenceFields,signal:"明确声明",title:"规则 "+i,text:"执行验证"},plan.pending,[]));
  const reads=[];
  const model=fakeSynthesis(()=>{throw Error("must not call model");});
  const local={
    current:()=>({rows:docs.map(({messages,...row})=>row),scan:{active:true}}),
    list:async()=>{throw Error("must not trigger a scan");},
    read:async id=>{reads.push(id);return docs.find(doc=>doc.id===id);}
  };
  const api=await fixture({distilled,preferences:{done:[],findings:cards}},model,local);
  const arg=f=>({id:f.id,revision:f.revision});
  const start=performance.now();
  const result=await api.call("preference-change",{...arg(cards[0]),action:"确认"});
  const singleMs=performance.now()-start;
  assert.equal(result.changed[0].status,"已确认");
  assert.deepEqual(reads,[docs[0].id]);
  assert.equal(api.writes(),1);
  const items=cards.slice(1,101).map(arg);
  await assert.rejects(api.call("preference-confirm-batch",{items:[items[0],{...items[1],revision:99}]}),/版本/);
  assert.equal(api.writes(),1);
  reads.length=0;
  const batchStart=performance.now();
  const batch=await api.call("preference-confirm-batch",{items});
  const batchMs=performance.now()-batchStart;
  assert.equal(batch.changed.length,100);
  assert.ok(batch.changed.every(f=>f.status==="已确认"&&f.history.length===1&&f.revision===1));
  assert.deepEqual(reads,[docs[0].id]);
  assert.equal(api.writes(),2);
  assert.equal(model.calls.length,0);
  const last=cards.at(-1);
  docs[0].messages[0].text="来源已修改";
  await assert.rejects(api.call("preference-confirm-batch",{items:[arg(last)]}),/依据/);
  assert.equal(api.writes(),2);
  assert.equal(api.snapshot().preferences.findings.at(-1).status,"待确认");
  console.log("preference mutation fixture: single "+singleMs.toFixed(1)+" ms, batch100 "+batchMs.toFixed(1)+" ms");
});

test("concurrent preference confirmations cannot overwrite each other",async()=>{
  const {groupPlan}=await import("../consolidate.js");
  const {makeCard}=await import("../preferences.js");
  const doc={...synthesisSessions[0]};
  const record={...distilledExample(),project:doc.project,length:doc.messages.length,digest:transcriptDigest(doc),
    items:[{...distilledExample().items[0],id:"item",confirmed:false}]};
  const plan=groupPlan([{sessionId:doc.id,project:doc.project,summary:record.summary,items:record.items}]);
  const f=makeCard({...preferenceFields,signal:"明确声明",title:"测试",text:"执行验证"},plan.pending,[]);
  const api=await fixture({sessions:[doc],distilled:{[doc.id]:record},preferences:{done:[],findings:[f]}});
  const args={id:f.id,revision:0,action:"确认"};
  const results=await Promise.allSettled([api.call("preference-change",args),api.call("preference-change",args)]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(api.writes(),1);
  assert.equal(api.snapshot().preferences.findings[0].history.length,1);
});
