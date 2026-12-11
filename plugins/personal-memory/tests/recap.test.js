import assert from "node:assert/strict";
import test from "node:test";
import { approveRecap, collectChanges, describeCandidate, fingerprintBatch, generateProposals, parseProposals, previewMessages, projectMatches } from "../recap.js";

const item = (overrides = {}) => ({
  category: "decision", title: "Use SQLite", detail: "Ship a single local database for the first version.",
  evidence: ["m1"], ...overrides,
});
const modelOutput = (...items) => JSON.stringify({ items });
const message = { sessionId: "dsh:releases", title: "Release discussion", position: 8,
  at: "2026-12-10T12:00:00Z", excerpt: "Let's use SQLite." };
const refs = new Map([["m1", message]]);

test("project aliases apply only to imported sources and unambiguous DSH names", () => {
  const project = "/work/dsh";
  const sameName = { project: "dsh", source: "chatgpt" };
  assert.equal(projectMatches(project, [project], sameName), true);
  assert.equal(projectMatches(project, [project, "/other/dsh"], sameName), false);
  assert.equal(projectMatches(project, [project], { ...sameName, source: "dsh" }), false);
  assert.equal(projectMatches(project, [], { ...sameName, project }), true);
});

test("only backed citations are exposed and confirming an update preserves card identity", () => {
  assert.throws(() => parseProposals(modelOutput(item({ evidence: ["unknown"] })), [], refs), /出处无效/);
  const [old] = parseProposals(modelOutput(item()), [], refs);
  assert.deepEqual(old.evidence, [message]);
  const [changed] = parseProposals(modelOutput(item({ replace: old.id, title: "Switch to PostgreSQL" })), [old], refs);
  const state = { cards: [old], seen: { first: "one" },
    draft: { id: "draft", proposals: [changed], seen: { second: "two" } } };
  assert.throws(() => approveRecap(state, { id: "stale", items: [] }), /草稿已经变化/);
  const saved = approveRecap(state, { id: "draft", items: [{ id: changed.id, title: "Switch to Postgres", detail: changed.detail }] });
  assert.deepEqual(saved.seen, { first: "one", second: "two" });
  assert.equal(saved.cards[0].id, old.id);
  assert.equal(saved.cards[0].title, "Switch to Postgres");
  assert.equal(saved.draft, undefined);
});

test("incremental evidence retains stable identities, includes new text and leaves overflow for another batch", async () => {
  const row = { id: "dsh:one", at: "", source: "dsh", title: "Plan" };
  const signal = new AbortController().signal;
  let messages = Array.from({ length: 92 }, (_, i) => ({ role: "user", text: "Item " + i, position: i + 1 }));
  const read = () => ({ messages });
  const first = await collectChanges([row], {}, read, signal);
  assert.equal(first.refs.size, 90);
  assert.equal(first.remaining, 2);
  const seen = Object.fromEntries([...first.refs.values()].map(ref => [ref.key, ref.digest]));
  messages = [...messages, { role: "user", text: "New decision", position: 93 }];
  const next = await collectChanges([row], seen, read, signal);
  assert.deepEqual([...next.refs.values()].map(ref => ref.position), [93, 2, 1]);
  assert.equal(next.remaining, 0);
});


test("generation consumes a structured model response without running a tool", async () => {
  const runtime = {
    async prepareCall(config, signal, configure) {
      const controls = configure({ maxTokens: config.maxTokens },
        { reasoning: { efforts: [{ id: "off" }] } });
      assert.equal(controls.reasoningEffort, "off");
      return {
        config: { ...config, ...controls },
        async *stream(options) {
          const [schema] = options.tools;
          assert.equal(schema.name, "submit_project_recap");
          assert.deepEqual(schema.parameters.required, ["items"]);
          yield { type: "text-delta", text: "Here is the recap." };
          yield { type: "block-end", block: { type: "tool-call", name: schema.name, arguments: modelOutput(item()) } };
          yield { type: "finish", reason: { kind: "tool-calls" } };
        },
      };
    },
  };
  const signal = new AbortController().signal;
  const [card] = await generateProposals(runtime, { provider: "test", model: "test" }, [], refs, signal);
  assert.equal(card.title, "Use SQLite");
  assert.deepEqual(card.evidence, [message]);
});

test("personal extraction accepts durable categories and rejects project status entries", () => {
  assert.throws(() => parseProposals(modelOutput(item()), [], refs, "memory"), /格式无效/);
  const [memory] = parseProposals(modelOutput(item({ category: "reusable" })), [], refs, "memory");
  assert.equal(memory.category, "reusable");
  assert.deepEqual(memory.evidence, [message]);
});


test("candidate hints and approved preview use only original user utterances", async () => {
  const row = { id: "dsh:sample", title: "Typography", at: "", source: "dsh" };
  const messages = [
    { role: "user", text: "记住，以后一律沿用宿主字体。", position: 1 },
    { role: "assistant", text: "以后都要用醒目的装饰字体。", position: 2 },
    { role: "user", text: "这个太大，改成普通字号。", position: 3 },
  ];
  const signal = new AbortController().signal;
  const hints = describeCandidate(row, messages, {}, signal);
  assert.equal(hints.pending, 2);
  assert.deepEqual(hints.hints, ["correction", "remember", "preference"]);
  assert.ok(hints.samples.every(sample => sample.role === "user"));
  const read = () => ({ messages });
  const batch = await collectChanges([row], {}, read, signal, { userOnly: true });
  assert.deepEqual(previewMessages(batch.refs)[0].messages.map(message => message.position), [1, 3]);
  const selection = { provider: "configured", model: "model" };
  const original = fingerprintBatch(batch.refs, [row.id], selection, "");
  assert.notEqual(fingerprintBatch(batch.refs, [row.id], { ...selection, model: "another" }, ""), original);
  messages[2].text = "更正：用正文十四号。";
  const changed = await collectChanges([row], {}, read, signal, { userOnly: true });
  assert.notEqual(fingerprintBatch(changed.refs, [row.id], selection, ""), original);
});
