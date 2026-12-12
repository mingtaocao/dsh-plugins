import test from "node:test";
import assert from "node:assert/strict";
import { apply } from "../index.js";
import { relatedCards } from "../recap.js";

const item = (title, scope = "") => ({ category: "rule", title, detail: "测试规则", scope });
const card = id => ({ ...item(id), id, at: "2026-01-01", evidence: [] });

async function fixture(seed = {}, model) {
  let endpoint, data;
  const tools = {};
  await apply({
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
  });
  async function call(op, args = {}) {
    const response = await endpoint(new Request("http://localhost/", {
      method: "POST", body: JSON.stringify({ op, ...args }),
    }));
    const result = await response.json();
    if (!result.ok) throw Error(result.error);
    return result.value;
  }
  return { call, recall: cwd => tools.personal_memory_recall.execute({ query: "测试" },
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
        yield { type: "text-delta", text: tools.length ? JSON.stringify(output) : "中文偏好" };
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
  assert.equal(await call("summary-generate", { id, previewId: preview.previewId }), "中文偏好");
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
