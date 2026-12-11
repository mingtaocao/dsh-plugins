export const imports = ["chatgpt", "claude", "claude-code"];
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

function claude(row, project) {
  if (!Array.isArray(row?.chat_messages)) return null;
  return makeSession("claude", row.uuid, row.name, project, time(row.created_at), row.chat_messages.map(m =>
    message(m?.sender === "human" ? "user" : m?.sender, textBlocks(m?.content) || m?.text, time(m?.created_at))));
}

function claudeCode(raw, project, allowEmpty) {
  const sessions = new Map();
  let skipped = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); }
    catch (error) {
      if (!allowEmpty) throw error;
      skipped++;
      continue;
    }
    if (entry?.isSidechain || entry?.isMeta || !["user", "assistant"].includes(entry?.type)) continue;
    if (typeof entry.sessionId !== "string") { skipped++; continue; }
    const msg = message(entry.type, entry.message?.content, time(entry.timestamp));
    if (!msg) continue;
    // Anthropic may emit several text blocks for one assistant message. Deduplicate
    // repeated events by their record UUID, not by the shared assistant message ID.
    const session = sessions.get(entry.sessionId) ?? { messages: [], seen: new Set(), project: project || entry.cwd || "" };
    if (entry.uuid && session.seen.has(entry.uuid)) continue;
    if (entry.uuid) session.seen.add(entry.uuid);
    session.messages.push(msg);
    sessions.set(entry.sessionId, session);
  }
  return { sessions: [...sessions].map(([id, row]) =>
    makeSession("claude-code", id, "", row.project, "", row.messages)), skipped };
}

export function parseImport(source, raw, project, { allowEmpty = false } = {}) {
  if (!imports.includes(source)) throw Error("请选择有效的数据源。");
  if (source === "claude-code") {
    const parsed = claudeCode(raw, project, allowEmpty);
    if (!allowEmpty && !parsed.sessions.length) throw Error("没有识别到 Claude Code 会话。请选择会话 JSONL 文件。");
    return parsed;
  }
  const data = JSON.parse(raw.replace(/^\uFEFF/u, ""));
  const rows = Array.isArray(data) ? data : Array.isArray(data?.conversations) ? data.conversations : [data];
  const parser = source === "chatgpt" ? chatgpt : claude;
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

export function summary({ messages, ...session }) {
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
