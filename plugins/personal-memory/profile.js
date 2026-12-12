import { discover } from "./insights.js";

// Keep the first user citation for each technology in a session. Avoid
// ambiguous short names such as Go and R in general conversation.
const aliases = [
  ["TypeScript", "typescript", "tsconfig"], ["JavaScript", "javascript"],
  ["Node.js", "node.js", "nodejs"], ["Python", "python", "python3"],
  ["React", "react", "reactjs"], ["Vue", "vue", "vue.js", "vue3"],
  ["Next.js", "next.js", "nextjs"], ["Angular"], ["Swift"], ["Kotlin"],
  ["Java"], ["Go", "golang", "go.mod"], ["Rust", "rust", "cargo.toml"],
  ["C++"], ["C#"], ["PHP"], ["Ruby"], ["Dart"], ["Flutter"], ["SwiftUI"],
  ["SQL"], ["SQLite"], ["PostgreSQL", "postgres", "postgresql"], ["MySQL"],
  ["MongoDB"], ["Redis"], ["Docker"], ["Kubernetes", "kubernetes", "k8s"],
  ["Git"], ["GitHub Actions"], ["GraphQL"], ["FastAPI"], ["Django"],
  ["Tailwind CSS", "tailwindcss", "tailwind css", "tailwind"], ["Vite"],
  ["Electron"], ["Tauri"], ["Playwright"], ["Linux"], ["Bash"], ["PowerShell"],
];
const names = new Map(aliases.flatMap(([name, ...terms]) =>
  (terms.length ? terms : [name]).map(term => [term.toLowerCase(), name])));
const tokens = [...names.keys()].sort((a,b) => b.length - a.length)
  .map(term => term.replace(/[.+]/g, "\\$&")).join("|");
const pattern = new RegExp("(?<![a-z0-9_])(?:" + tokens + ")(?![a-z0-9_])", "gi");

export function technologies(messages) {
  const found = new Map();
  for (const [i, message] of messages.entries()) {
    if (message.role !== "user") continue;
    for (const match of message.text.matchAll(pattern)) {
      const name = names.get(match[0].toLowerCase());
      if (!found.has(name)) found.set(name, message.position ?? i + 1);
    }
  }
  return [...found];
}

const dayMs = 86400000;
const date = ms => new Date(ms).toISOString().slice(0, 10);
const inRange = (at, start, end) => {
  const day = at?.slice(0, 10);
  return day && day >= start && day <= end && Number.isFinite(Date.parse(day)) && date(Date.parse(day)) === day;
};

export function windowsFor(rows, span, offset, now = Date.now()) {
  if (![7, 30, 90].includes(span) || !Number.isInteger(offset) || offset < 0 || offset > 52)
    throw Error("请选择有效的总结周期。");
  return [offset, offset + 1].map(n => {
    const end = date(now - n * span * dayMs);
    const start = date(now - ((n + 1) * span - 1) * dayMs);
    return { start, end, rows: rows.filter(r => inRange(r.at, start, end))
      .sort((a,b) => b.at.localeCompare(a.at)) };
  });
}

const sampleLimit = 200;
function period({ start, end, rows }, data, lookup) {
  const days = new Set(), projects = new Map(), tools = new Map(), sources = new Set();
  const sessions = [];
  let pending = 0, failed = 0;
  for (const [i, row] of rows.entries()) {
    days.add(row.at.slice(0, 10));
    sources.add(row.source);
    projects.set(row.project, (projects.get(row.project) ?? 0) + 1);
    if (i >= sampleLimit) continue;
    const result = lookup(row);
    if (result.pending) { pending++; continue; }
    if (result.failed) { failed++; continue; }
    sessions.push(result.session);
    for (const [name, position] of result.tech ?? []) {
      if (!tools.has(name)) tools.set(name, []);
      tools.get(name).push({ sessionId: row.id, source: row.source, position, at: row.at, project: row.project });
    }
  }
  const { items } = discover(sessions);
  const achievements = [];
  for (const [project, recap] of Object.entries(data.recaps ?? {})) {
    for (const card of recap.cards) {
      const at = card.category === "progress" ? card.at : card.category === "followup" ? card.completedAt : null;
      if (inRange(at, start, end)) achievements.push({ project, at, title: card.title, id: card.id });
    }
  }
  achievements.sort((a,b) => b.at.localeCompare(a.at));
  const saved = (data.memory?.cards ?? []).filter(c => c.scope && inRange(c.at, start, end)).length;
  return { start, end, count: rows.length, days: days.size, sources: sources.size,
    projects, tools, achievements, saved, analyzed: sessions.length, pending, failed,
    questions: items.filter(i => i.kind === "重复问题"),
    habits: items.filter(i => i.pattern === "反复表达的偏好") };
}

export function profile(windows, data, lookup) {
  const [current, previous] = windows.map(w => period(w, data, lookup));
  const metrics = p => ({ start: p.start, end: p.end, count: p.count, days: p.days, sources: p.sources,
    saved: p.saved, completed: p.achievements.length, analyzed: p.analyzed, failed: p.failed });
  const projects = [...current.projects].map(([path, count]) =>
    ({ path, count, previous: previous.projects.get(path) ?? 0 })).sort((a,b) => b.count - a.count);
  const tech = [...current.tools].map(([name, refs]) =>
    ({ name, count: refs.length, previous: previous.tools.get(name)?.length ?? 0, refs: refs.slice(0, 5) }))
    .sort((a,b) => b.count - a.count || a.name.localeCompare(b.name));
  const highlights = items => items.slice(0, 8).map(({ text, refs }) => ({
    text, count: refs.length, sources: new Set(refs.map(r => r.source)).size, refs: refs.slice(0, 5),
  }));
  return { current: metrics(current), previous: metrics(previous), projects, tech, sampleLimit,
    pending: current.pending + previous.pending, achievements: current.achievements.slice(0, 10),
    questions: highlights(current.questions), habits: highlights(current.habits) };
}
