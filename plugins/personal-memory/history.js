export const imports = ["chatgpt", "claude", "claude-code", "codex", "deepseek"];
const MAX_TEXT = 120_000;

function time(value, seconds = false) {
  const n = typeof value === "number" ? value * (seconds ? 1000 : 1) :
    typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(n) && n > 0 && n < 8.64e15 ? new Date(n).toISOString() : "";
}

function textBlocks(content) {
  return Array.isArray(content) ? content.map(block => {
    if (typeof block === "string") return block;
    return block?.type === "text" && typeof block.text === "string" ? block.text : "";
  }).filter(Boolean).join("\n") : typeof content === "string" ? content : "";
}

function message(role, content, at) {
  const text = textBlocks(content).trim();
  if (!["user", "assistant"].includes(role) || !text) return null;
  if (text.length > MAX_TEXT) throw Error("有一条消息过长，请拆分源文件后再导入。");
  return { role, text, at };
}

function contextExcerpt(content, at) {
  const text = textBlocks(content).trim();
  return text ? { text: text.slice(0, 8000), at, clipped: text.length > 8000 } : null;
}

function addContext(session, summaries) {
  const distinct = [...new Map(summaries.filter(Boolean).map(row => [row.text, row])).values()];
  return session && distinct.length ? { ...session, contextSummaries: distinct.slice(-6) } : session;
}

export function sessionOverview(row) {
  const first = row.messages.find(message => message.role === "user");
  const last = row.messages.findLast(message => message.role === "assistant");
  const outline = [
    first && { label: "最初的问题或任务", text: first.text.slice(0, 560), position: first.position ?? row.messages.indexOf(first) + 1,
      clipped: first.text.length > 560 },
    last && { label: "最后一条回复", text: last.text.slice(0, 560), position: last.position ?? row.messages.indexOf(last) + 1,
      clipped: last.text.length > 560 },
  ].filter(Boolean);
  const turns = row.messages.flatMap((m, index) => m.role === "user" && m !== first ?
    [{ position: m.position ?? index + 1, text: m.text.slice(0, 120) }] : []).slice(-12);
  return { outline, turns, contextSummaries: row.contextSummaries ?? [], messages: row.messages.length };
}

export function dshContextSummaries(record) {
  return record.events.filter(event => event.type === "compaction/summary")
    .map(event => contextExcerpt(event.data.summary, time(event.time))).filter(Boolean).slice(-6);
}

function makeSession(source, id, title, project, at, messages) {
  messages = messages.filter(Boolean);
  if (typeof id !== "string" || !id || messages.length === 0) return null;
  return {
    id: source + ":" + id, source, project,
    title: (typeof title === "string" && title.trim() || messages.find(m => m.role === "user")?.text || messages[0].text).slice(0, 160),
    at: at || messages.find(m => m.at)?.at || "", messages,
  };
}

function chatgpt(row, project) {
  if (!row?.mapping || !row.current_node) return null;
  const lineage = [];
  const seen = new Set();
  let node = row.current_node;
  while (node !== null && node !== undefined) {
    if (typeof node !== "string" || seen.has(node) || !Object.hasOwn(row.mapping, node))
      throw Error("ChatGPT 会话的分支结构不完整。");
    seen.add(node);
    const item = row.mapping[node];
    const m = item?.message;
    if (m && !m.metadata?.is_visually_hidden_from_conversation &&
        (m.recipient === "all" || m.recipient === undefined) && ["text", "multimodal_text"].includes(m.content?.content_type)) {
      lineage.push(message(m.author?.role, m.content.parts, time(m.create_time, true)));
    }
    node = item?.parent;
  }
  return makeSession("chatgpt", row.id ?? row.conversation_id, row.title, project, time(row.create_time, true), lineage.reverse());
}

function deepseek(row, project) {
  if (!Array.isArray(row?.messages) || !row.messages.length) return null;
  const byId = new Map();
  let newest = -1;
  for (const node of row.messages) {
    if (!Number.isSafeInteger(node?.id) || node.id < 0 || byId.has(node.id))
      throw Error("DeepSeek 会话的消息编号无效。");
    byId.set(node.id, node);
    newest = Math.max(newest, node.id);
  }
  const ordered = [];
  const visited = new Set();
  let id = byId.has(row.current_message_id) ? row.current_message_id : newest;
  while (id != null) {
    if (!byId.has(id) || visited.has(id)) throw Error("DeepSeek 会话的分支结构不完整。");
    const node = byId.get(id);
    ordered.push(node);
    visited.add(id);
    id = node.parent_id;
  }
  ordered.reverse();
  const transcript = ordered.flatMap((node, i) => {
    const user = node.role === "USER";
    const fragments = Array.isArray(node.fragments) ? node.fragments : [];
    if (user ? ordered[i + 1]?.status === "CONTENT_FILTER" :
      node.role !== "ASSISTANT" || node.status !== "FINISHED" || fragments.some(fragment => fragment?.type === "TEMPLATE_RESPONSE")) return [];
    const text = fragments.filter(fragment => fragment?.type === (user ? "REQUEST" : "RESPONSE"))
      .map(fragment => fragment.content).filter(value => typeof value === "string");
    const visible = message(user ? "user" : "assistant", text, time(node.inserted_at));
    return visible ? [{ ...visible, position: node.id }] : [];
  });
  return makeSession("deepseek", row.id, row.title, project, time(row.inserted_at), transcript);
}

function claude(row, project) {
  if (!Array.isArray(row?.chat_messages)) return null;
  return makeSession("claude", row.uuid, row.name, project, time(row.created_at), row.chat_messages.map(m =>
    message(m?.sender === "human" ? "user" : m?.sender, textBlocks(m?.content) || m?.text, time(m?.created_at))));
}

function claudeCode(project, allowEmpty) {
  const sessions = new Map();
  const summaries = new Map();
  let skipped = 0;
  function push(line) {
    if (!line.trim()) return;
    let entry;
    try { entry = JSON.parse(line); }
    catch (error) {
      if (!allowEmpty) throw error;
      skipped++;
      return;
    }
    if (entry?.isSidechain) return;
    if (entry?.isCompactSummary && typeof entry.sessionId === "string") {
      const items = summaries.get(entry.sessionId) ?? [];
      items.push(contextExcerpt(entry.message?.content, time(entry.timestamp)));
      summaries.set(entry.sessionId, items.slice(-6));
      return;
    }
    if (entry?.isMeta || !["user", "assistant"].includes(entry?.type)) return;
    if (typeof entry.sessionId !== "string") { skipped++; return; }
    const msg = message(entry.type, entry.message?.content, time(entry.timestamp));
    if (!msg) return;
    // Anthropic may emit several text blocks for one assistant message. Deduplicate
    // repeated events by their record UUID, not by the shared assistant message ID.
    const session = sessions.get(entry.sessionId) ?? { messages: [], seen: new Set(), project: project || entry.cwd || "" };
    if (entry.uuid && session.seen.has(entry.uuid)) return;
    if (entry.uuid) session.seen.add(entry.uuid);
    session.messages.push(msg);
    sessions.set(entry.sessionId, session);
  }
  function finish() {
    return { sessions: [...sessions].map(([id, row]) =>
      addContext(makeSession("claude-code", id, "", row.project, "", row.messages), summaries.get(id) ?? [])), skipped };
  }
  return { push, finish };
}

function codex(project, allowEmpty) {
  let metadata;
  let skipped = 0;
  const rows = [];
  const summaries = [];
  const ids = new Set();
  function push(line) {
    if (!line.trim()) return;
    let event;
    try { event = JSON.parse(line); }
    catch (error) {
      if (!allowEmpty) throw error;
      skipped++;
      return;
    }
    const payload = event?.payload;
    if (event?.type === "session_meta" && !metadata) metadata = payload;
    if (event?.type === "compacted" && typeof payload?.message === "string") {
      const recorded = contextExcerpt(payload.message, time(event.timestamp));
      if (recorded) summaries.push(recorded);
    }
    if (event?.type !== "response_item" || payload?.type !== "message" ||
        !["user", "assistant"].includes(payload.role) || payload.phase === "commentary") return;
    if (payload.id && ids.has(payload.id)) return;
    const content = Array.isArray(payload.content) ? payload.content.filter(block =>
      ["input_text", "output_text", "text"].includes(block?.type) && typeof block.text === "string")
      .map(block => block.text).filter(text => !/^\s*(?:<environment_context>|<permissions instructions>|<skills_instructions>|<user_instructions>|<turn_aborted>|<collaboration_mode>|# AGENTS\.md instructions)/u.test(text)) : [];
    const parsed = message(payload.role, content, time(event.timestamp));
    if (!parsed) return;
    if (payload.id) ids.add(payload.id);
    rows.push(parsed);
  }
  function finish() {
    const session = !metadata?.parent_thread_id && !metadata?.source?.subagent && makeSession("codex", metadata?.id ?? metadata?.session_id,
      metadata?.title, project || metadata?.cwd || "", time(metadata?.timestamp), rows);
    return { sessions: session ? [addContext(session, summaries)] : [], skipped: skipped + (session ? 0 : 1) };
  }
  return { push, finish };
}

export function logReader(source, project = "", allowEmpty = true) {
  if (source === "claude-code") return claudeCode(project, allowEmpty);
  if (source === "codex") return codex(project, allowEmpty);
  throw Error("未知日志来源。");
}

export function parseImport(source, raw, project, { allowEmpty = false } = {}) {
  if (!imports.includes(source)) throw Error("请选择有效的数据源。");
  if (source === "claude-code" || source === "codex") {
    const reader = logReader(source, project, allowEmpty);
    for (const line of raw.split(/\r?\n/u)) reader.push(line);
    const parsed = reader.finish();
    if (!allowEmpty && !parsed.sessions.length) throw Error(source === "codex" ?
      "没有识别到 Codex 会话。请选择 rollout JSONL。" : "没有识别到 Claude Code 会话。请选择会话 JSONL 文件。");
    return parsed;
  }
  const data = JSON.parse(raw.replace(/^\uFEFF/u, ""));
  const rows = Array.isArray(data) ? data : Array.isArray(data?.conversations) ? data.conversations : [data];
  const parser = { chatgpt, claude, deepseek }[source];
  const sessions = rows.flatMap(row => {
    try {
      const session = parser(row, project);
      return session ? [session] : [];
    } catch (error) {
      if (!allowEmpty) throw error;
      return [];
    }
  });
  if (!allowEmpty && !sessions.length) throw Error("没有识别到会话。请确认导出格式和所选来源。");
  return { sessions, skipped: rows.length - sessions.length };
}

export function dshTranscript(record) {
  return record.events.flatMap(event => {
    const role = event.type === "user/message" ? "user" : event.type === "assistant/message" ? "assistant" : "";
    if (!role || (role === "user" && event.data.source?.kind && event.data.source.kind !== "user")) return [];
    const text = textBlocks(role === "user" ? event.data.content : event.data.message?.content).trim();
    return text ? [{ role, text, at: time(event.time), position: event.seq }] : [];
  });
}

export function summary({ messages, contextSummaries, ...session }) {
  return { ...session, messages: messages.length };
}

export function searchSessions(sessions, query, limit = 15) {
  return rankMessages(sessions, query, limit).map(({ score, ...hit }) => hit);
}

export function searchSession(row, query) {
  const hits = rankMessages([row], query, 4, true);
  if (!hits.length) return null;
  const best = hits[0];
  return { ...summary(row), hits: hits.map(({ score, ...hit }) => hit), score: best.score };
}

function rankMessages(sessions, query, limit, group = false) {
  const normalized = query.trim().toLowerCase();
  const terms = [...new Set(normalized.split(/\s+/u))];
  const hits = [];
  for (const session of sessions) {
    const metadata = (session.title + " " + session.project).toLowerCase();
    let metadataHit;
    for (const [i, message] of session.messages.entries()) {
      const content = message.text.toLowerCase();
      const combined = metadata + " " + content;
      if (!terms.every(term => combined.includes(term))) continue;
      const location = Math.max(0, ...terms.map(term => content.indexOf(term)).filter(at => at >= 0).map(at => at - 70));
      const position = message.position ?? i + 1;
      const hit = {
        id: session.id, source: session.source, title: session.title, project: session.project,
        position, role: message.role, at: message.at || session.at,
        text: message.text.slice(location, location + 420),
        score: (content.includes(normalized) ? 4 : 0) + (metadata.includes(normalized) ? 2 : 0) + (message.role === "user" ? 1 : 0),
      };
      if (group && !terms.some(term => content.includes(term))) {
        metadataHit ??= hit;
        continue;
      }
      hits.push(hit);
      // Bound the total memory used by search even for broad queries.
      if (hits.length >= limit * 4) {
        hits.sort(rank);
        hits.length = limit;
      }
    }
    if (metadataHit && !hits.length) hits.push(metadataHit);
  }
  return hits.sort(rank).slice(0, limit);
}

function rank(a, b) {
  return b.score - a.score || b.at.localeCompare(a.at);
}
