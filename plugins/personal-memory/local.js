import { projectRow } from "./read-index.js";
import { homedir } from "node:os";
import path from "node:path";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { logReader, summary } from "./history.js";

export function defaultRoots(home = homedir(), env = process.env, paths = path) {
  const base = (override, folder) => override && paths.isAbsolute(override) ? override : paths.join(home, folder);
  const claude = base(env.CLAUDE_CONFIG_DIR, ".claude");
  const codex = base(env.CODEX_HOME, ".codex");
  return [
    { source: "claude-code", dir: paths.join(claude, "projects") },
    { source: "codex", dir: paths.join(codex, "sessions") },
    { source: "codex", dir: paths.join(codex, "archived_sessions") },
  ];
}

async function parseLog(file, signal) {
  // Recheck the path on every read. No client-supplied path is ever opened.
  const actual = await realpath(file.path);
  const relative = path.relative(file.root, actual);
  if (relative.startsWith(".." + path.sep) || path.isAbsolute(relative) || relative === "..")
    throw Error("日志路径已变化。");
  const handle = await open(actual, "r");
  const reader = logReader(file.source);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.ino !== file.ino || stat.dev !== file.dev) throw Error("日志已更换。");
    for await (const line of handle.readLines({ encoding: "utf8", autoClose: false })) {
      signal?.throwIfAborted();
      try { reader.push(line); }
      catch (error) {
        if (!error.message.includes("消息过长")) throw error;
        file.partial = true;
      }
    }
    const result = reader.finish();
    if (result.skipped && result.sessions.length) file.partial = true;
    return result.sessions.filter(row => row && typeof row.project === "string");
  } finally { await handle.close(); }
}

async function* walk(dir, status, signal) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); }
  catch { status.failed++; return; }
  for (const entry of entries) {
    signal.throwIfAborted();
    if (entry.isSymbolicLink()) continue;
    const name = entry.name;
    const full = path.join(dir, name);
    if (entry.isDirectory() && name !== "subagents") yield* walk(full, status, signal);
    if (entry.isFile() && /\.jsonl$/i.test(name) && !/^(agent-|journal\.jsonl$)/i.test(name)) yield full;
  }
}

export function localCatalog(roots = defaultRoots(), store) {
  let cache = new Map();
  let snapshot;
  let job;
  let closed = false;
  let revision = 0;
  let lastProgress;

  // Only build row arrays when a client asks for a preview or the scan finishes.
  // Later scans keep the complete prior snapshot visible until the atomic swap.
  function materialize({ files, statuses }) {
    const counts = new Map();
    const rows = [];
    for (const { row, status } of files.values()) {
      counts.set(status, (counts.get(status) ?? 0) + 1);
      rows.push(row);
    }
    return { rows, statuses: statuses.map(s => ({ ...s, count: counts.get(s) ?? 0 })), revision };
  }

  function progress() {
    return { active: !!job, ...(job?.stats ?? lastProgress) };
  }

  async function scan({ files, statuses, stats, controller: { signal } }) {
    const next = new Map();
    for (const { source, dir } of roots) {
      signal.throwIfAborted();
      const status = { source, dir, state: "ready", count: 0, failed: 0, partial: 0 };
      statuses.push(status);
      let root;
      try { root = await realpath(dir); }
      catch (error) { status.state = error.code === "ENOENT" ? "missing" : "unavailable"; continue; }
      for await (const full of walk(root, status, signal)) {
        signal.throwIfAborted();
        try {
          const stat = await lstat(full);
          if (!stat.isFile()) continue;
          const stamp = [source, full, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
          let file = cache.get(full);
          if (file?.stamp !== stamp) {
            file = { path: full, root, stamp, source, ino: stat.ino, dev: stat.dev, modified: stat.mtimeMs };
            const saved = store?.get("file:" + full);
            if (saved?.stamp === stamp && Array.isArray(saved.rows)) {
              file.rows = saved.rows;
              file.partial = saved.partial;
            } else {
              const rows = await parseLog(file, signal);
              signal.throwIfAborted();
              file.rows = rows.map(row => ({ ...summary(row), local: true,
                at: row.at || stat.mtime.toISOString() }));
              for (const row of rows) store?.set("local:" + row.id, { version: stamp, ...projectRow(row, true) });
              // The file record is the completion marker. An interrupted file is
              // parsed again, and only after checking its current version.
              store?.set("file:" + full, { stamp, rows: file.rows, partial: file.partial });
              stats.parsed++;
            }
          }
          next.set(full, file);
          stats.checked++;
          if (file.partial) status.partial++;
          for (const row of file.rows) {
            const old = files.get(row.id);
            if (!old || old.file.modified < file.modified) files.set(row.id, { file, row, status });
          }
        } catch { signal.throwIfAborted(); status.failed++; }
      }
    }
    signal.throwIfAborted();
    const changed = next.size !== cache.size || [...next].some(([key, value]) => cache.get(key) !== value);
    if (changed) revision++;
    if (store) for (const key of store.keys()) {
      if (key.startsWith("file:") && !next.has(key.slice(5))) store.delete(key);
      if (key.startsWith("inputs:v1:local:") && !files.has(key.slice("inputs:v1:local:".length))) store.delete(key);
      if (key.startsWith("local:") && !files.has(key.slice(6))) store.delete(key);
    }
    cache = next;
    snapshot = { ...materialize({ files, statuses }), files, at: Date.now() };
    stats.failed = statuses.reduce((sum, s) => sum + s.failed + Number(s.state === "unavailable"), 0);
  }

  function start() {
    const current = { files: new Map(), statuses: [], controller: new AbortController(),
      stats: { checked: 0, parsed: 0 } };
    job = current;
    current.done = scan(current).catch(() => {
      if (!current.controller.signal.aborted) current.stats.error = "本机扫描未完成，请刷新重试。";
    }).finally(() => {
      lastProgress = current.stats;
      job = undefined;
    });
  }

  async function stop() {
    job?.controller.abort();
    await job?.done;
  }
  const matchFor = id => (snapshot ?? job)?.files.get(id);
  return {
    progress,
    // A mutation of an already displayed card must not trigger a new scan.
    current() {
      const data=snapshot??(job?materialize(job):null);
      return data?{rows:data.rows,scan:progress()}:undefined;
    },
    stamp(id) { return matchFor(id)?.file.stamp; },
    async close() { closed = true; await stop(); },
    async reset() {
      await stop();
      cache.clear();
      snapshot = lastProgress = undefined;
      revision++;
    },
    async list(force = false, fast = false) {
      if (closed) throw Error("本机会话库已关闭。");
      if (!job && (force || !snapshot || Date.now() - snapshot.at > 10000)) start();
      if (!fast && job) {
        const current = job;
        await current.done;
        if (current.controller.signal.aborted) throw Error("本机扫描已中断，请刷新。");
      }
      if (!fast && lastProgress?.error) throw Error(lastProgress.error);
      const data = snapshot ?? (job && fast ? materialize(job) : null);
      if (!data) throw Error(lastProgress?.error || "本机扫描已中断，请刷新。");
      return { rows: data.rows, statuses: data.statuses, revision: data.revision, scan: progress() };
    },
    async read(id, signal) {
      const match = matchFor(id);
      if (!match) throw Error("未找到本机会话，请刷新。");
      const rows = await parseLog(match.file, signal);
      const row = rows.find(row => row.id === id);
      if (!row) throw Error("本机会话已变化，请刷新。");
      return { ...row, local: true, at: row.at || match.row.at };
    },
  };
}
