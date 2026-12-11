import assert from "node:assert/strict";
import test from "node:test";
import { dshTranscript, parseImport, searchSession, searchSessions } from "../history.js";

test("ChatGPT import follows the selected branch and keeps visible text", () => {
  const msg = (text, role) => ({ author: { role }, content: { content_type: "text", parts: [text] } });
  const { sessions } = parseImport("chatgpt", JSON.stringify([{
    id: "one", title: "Portal", create_time: 1730000000, current_node: "accepted",
    mapping: {
      root: { parent: null },
      user: { parent: "root", message: msg("How about mint?", "user") },
      rejected: { parent: "user", message: msg("Use purple", "assistant") },
      accepted: { parent: "user", message: msg("Use mint", "assistant") },
    },
  }]), "Plugin");
  assert.deepEqual(sessions[0].messages.map(m => m.text), ["How about mint?", "Use mint"]);
  assert.equal(sessions[0].project, "Plugin");
  assert.equal(searchSessions(sessions, "purple").length, 0);
  assert.equal(searchSessions(sessions, "plugin mint")[0].id, "chatgpt:one");
});

test("Claude Code drops tool content and duplicate record UUIDs", () => {
  const user = { type: "user", sessionId: "local", uuid: "event", cwd: "/workspace/demo",
    message: { content: [{ type: "text", text: "确认绿色" }, { type: "tool_result", content: "omit this" }] } };
  const assistant = { ...user, uuid: "other", type: "assistant", message: { content: "收到" } };
  const raw = [user, user, assistant].map(row => JSON.stringify(row)).join("\n");
  const { sessions } = parseImport("claude-code", raw, "");
  assert.deepEqual(sessions[0].messages.map(m => m.text), ["确认绿色", "收到"]);
  assert.equal(sessions[0].project, "/workspace/demo");
});

test("Claude export and DSH retain roles and message locations", () => {
  const { sessions } = parseImport("claude", JSON.stringify({ uuid: "account", chat_messages: [
    { sender: "human", text: "我选亮绿", created_at: "2026-12-10T09:00:00Z" },
  ] }), "");
  assert.equal(sessions[0].messages[0].role, "user");
  const raw = dshTranscript({ events: [
    { type: "user/message", seq: 7, time: 1760000000000, data: { content: [{ type: "text", text: "亮绿" }] } },
    { type: "tool/result", seq: 8, data: { message: { content: [{ type: "text", text: "omit this" }] } } },
    { type: "user/message", seq: 9, data: { content: "skip runtime context", source: { kind: "runtime-context" } } },
    { type: "user/message", seq: 10, data: { content: "keep real user", source: { kind: "user" } } },
  ] });
  assert.deepEqual(raw.map(message => message.position), [7, 10]);
  const [hit] = searchSessions([{ ...sessions[0], id: "dsh:example", messages: raw }], "亮绿");
  assert.equal(hit.position, 7);
  assert.equal(hit.role, "user");
});

test("broken ChatGPT branches fail and wildly broad searches stay capped", () => {
  assert.throws(() => parseImport("chatgpt", '{"id":"x","current_node":"a","mapping":{"a":{"parent":"a"}}}', ""));
  const rows = [{ id: "dsh:one", title: "todo", project: "", at: "", messages:
    Array.from({ length: 100 }, () => ({ role: "user", text: "test" })) }];
  assert.equal(searchSessions(rows, "test", 15).length, 15);
});

test("grouped search ranks message matches above metadata and keeps separate positions", () => {
  const row = { id: "dsh:demo", source: "dsh", title: "Mint palette", project: "", at: "", messages: [
    { position: 4, role: "user", text: "First draft" },
    { position: 16, role: "assistant", text: "Mint background" },
    { position: 22, role: "user", text: "Mint accepted" },
  ] };
  assert.deepEqual(searchSession(row, "Mint").hits.map(hit => hit.position), [22, 16]);
  assert.equal(searchSession(row, "palette").hits.length, 1);
  assert.equal(searchSession(row, "unknown"), null);
});

test("batch import can keep valid conversations alongside malformed ones", () => {
  const source = JSON.stringify({ conversations: [
    { uuid: "broken", chat_messages: [{ sender: "human", text: "a".repeat(120001) }] },
    { uuid: "good", chat_messages: [{ sender: "human", text: "Keep this" }] },
  ] });
  const result = parseImport("claude", source, "", { allowEmpty: true });
  assert.equal(result.sessions[0].id, "claude:good");
  assert.equal(result.skipped, 1);
});
