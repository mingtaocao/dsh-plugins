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
  let endpoint, data;
  const tools = {};
  await install({
    storageDomain: { open({ global: { schema, initial } }) {
      data = schema.parse({ ...initial, ...seed });
      return { global: { get: () => data, set: value => { data = schema.parse(value); } } };
    } },
    connection: { fetch: { register: config => { endpoint = config.fetch; } } },
    effect: run => run(),
    get: key => model?.[key],
    inject: ([service], run) => {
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
  return { call, tools, recall: cwd => tools.personal_memory_recall.execute({ query: "测试" },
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
