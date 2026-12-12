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

async function* walk(dir, status) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); }
  catch { status.failed++; return; }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const name = entry.name;
    const full = path.join(dir, name);
    if (entry.isDirectory() && name !== "subagents") yield* walk(full, status);
    if (entry.isFile() && /\.jsonl$/i.test(name) && !/^(agent-|journal\.jsonl$)/i.test(name)) yield full;
  }
}

export function localCatalog(roots = defaultRoots(), store) {
  let cache = new Map();
  let snapshot;
  let scanning;

  async function scan() {
    const next = new Map();
    const files = new Map();
    const statuses = [];
    for (const { source, dir } of roots) {
      const status = { source, dir, state: "ready", count: 0, failed: 0, partial: 0 };
      statuses.push(status);
      let root;
      try { root = await realpath(dir); }
      catch (error) { status.state = error.code === "ENOENT" ? "missing" : "unavailable"; continue; }
      for await (const full of walk(root, status)) {
        try {
          const stat = await lstat(full);
          if (!stat.isFile()) continue;
          const stamp = [source, full, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
          let file = cache.get(full);
          if (file?.stamp !== stamp) {
            file = { path: full, root, stamp, source, ino: stat.ino, dev: stat.dev, modified: stat.mtimeMs };
            const saved = store?.get("file:" + full);
            if (saved?.stamp === stamp) {
              file.rows = saved.rows;
              file.partial = saved.partial;
            } else {
              const rows = await parseLog(file);
              file.rows = rows.map(row => ({ ...summary(row), local: true,
                at: row.at || stat.mtime.toISOString() }));
              for (const row of rows) store?.set("local:" + row.id, { version: stamp, ...projectRow(row, true) });
              store?.set("file:" + full, { stamp, rows: file.rows, partial: file.partial });
            }
          }
          next.set(full, file);
          if (file.partial) status.partial++;
          for (const row of file.rows) {
            const old = files.get(row.id);
            if (!old || old.file.modified < file.modified) files.set(row.id, { file, row, status });
          }
        } catch { status.failed++; }
      }
    }
    const changed = next.size !== cache.size || [...next].some(([key, value]) => cache.get(key) !== value);
    const revision = (snapshot?.revision ?? 0) + Number(changed);
    if (store) for (const key of store.keys()) {
      if (key.startsWith("file:") && !next.has(key.slice(5))) store.delete(key);
      if (key.startsWith("local:") && !files.has(key.slice(6))) store.delete(key);
    }
    cache = next;
    const rows = [];
    for (const { row, status } of files.values()) { status.count++; rows.push(row); }
    snapshot = { rows, statuses, files, revision, at: Date.now() };
    return snapshot;
  }

  return {
    stamp(id) { return snapshot?.files.get(id)?.file.stamp; },
    async reset() { await scanning; cache.clear(); snapshot = undefined; },
    async list(force = false) {
      if (!scanning && (force || !snapshot || Date.now() - snapshot.at > 10000))
        scanning = scan().finally(() => { scanning = null; });
      const { rows, statuses, revision } = await (scanning ?? snapshot);
      return { rows, statuses, revision };
    },
    async read(id, signal) {
      const match = snapshot?.files.get(id);
      if (!match) throw Error("未找到本机会话，请刷新。");
      const rows = await parseLog(match.file, signal);
      const row = rows.find(row => row.id === id);
      if (!row) throw Error("本机会话已变化，请刷新。");
      return { ...row, local: true, at: row.at || match.row.at };
    },
  };
}
