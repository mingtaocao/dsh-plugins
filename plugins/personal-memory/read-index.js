import { userInputs } from "./instructions.js";
import { extract } from "./knowledge.js";
import { technologies } from "./profile.js";
import { homedir } from "node:os";
import path from "node:path";
import { mkdir, lstat, open } from "node:fs/promises";
import { userTakeaways, summarizeRow, transcriptDigest } from "./insights.js";

export const storageRoot = () => path.resolve(process.env.DSH_HOME || path.join(homedir(), ".dsh"));

// A disposable store. Never put authoritative records or permission flags here.
export async function openIndex(root = storageRoot()) {
  const dir = path.join(root, "personal-memory");
  const filename = path.join(dir, "index-v1.sqlite");
  let db, get, put, drop, keys;
  const memory = new Map();
  function fallback() {
    try { db?.close(); } catch {}
    db = null;
  }
  if (root) try {
    const { DatabaseSync } = await import("node:sqlite");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(dir)).isDirectory()) throw Error();
    try { await (await open(filename, "wx", 0o600)).close(); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    if (!(await lstat(filename)).isFile()) throw Error();
    db = new DatabaseSync(filename);
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON");
    const owner = db.prepare("PRAGMA application_id").get().application_id;
    if (!owner && !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
      db.exec("PRAGMA application_id=0x44504d31; CREATE TABLE cache(k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    } else if (owner !== 0x44504d31) throw Error("Unknown database");
    get = db.prepare("SELECT v FROM cache WHERE k=?");
    put = db.prepare("INSERT OR REPLACE INTO cache VALUES (?,?)");
    drop = db.prepare("DELETE FROM cache WHERE k=?");
    keys = db.prepare("SELECT k FROM cache");
  } catch { fallback(); }
  return {
    status() {
      if (db) try { return { path: filename, entries: db.prepare("SELECT count(*) AS n FROM cache").get().n }; }
      catch { fallback(); }
      return { path: null, entries: memory.size };
    },
    keys() {
      if (db) try { return keys.all().map(r => r.k); } catch { fallback(); }
      return [...memory.keys()];
    },
    get(key) {
      if (db) try { return JSON.parse(get.get(key)?.v ?? "null"); } catch { fallback(); }
      return memory.get(key);
    },
    set(key, value) {
      if (db) try { put.run(key, JSON.stringify(value)); return; } catch { fallback(); }
      memory.set(key, value);
      if (memory.size > 5000) memory.delete(memory.keys().next().value);
    },
    delete(key) {
      if (db) try { drop.run(key); } catch { fallback(); }
      memory.delete(key);
    },
    clear() {
      if (db) try { db.exec("DELETE FROM cache"); } catch { fallback(); }
      memory.clear();
    },
    close: fallback,
  };
}

// Two-character negative filter for local search, including Chinese. Collisions
// can only increase reads. Every candidate is still verified against the source.
function pairs(text, visit) {
  for (let i = 1; i < text.length; i++) {
    const slot = (text.charCodeAt(i - 1) * 257 + text.charCodeAt(i)) & 16383;
    if (!visit(slot >> 3, 1 << (slot & 7))) return false;
  }
  return true;
}

export function projectRow(row, searchable = false) {
  const result = { tech: technologies(row.messages), takeaways: userTakeaways(row.messages), outline: extract(row), factsVersion: 7, digest: transcriptDigest(row), facts: summarizeRow(row).facts };
  if (searchable) {
    const bits = Buffer.alloc(2048);
    for (const m of row.messages) pairs(m.text.toLowerCase(), (i, mask) => bits[i] |= mask);
    result.bits = bits.toString("base64");
  }
  return result;
}

export function possibleHit(row, entry, query, bits) {
  if (!entry?.bits) return true;
  bits ??= Buffer.from(entry.bits, "base64");
  const metadata = (row.title + " " + row.project).toLowerCase();
  return bits.length !== 2048 || query.toLowerCase().split(/\s+/u).every(term =>
    metadata.includes(term) || pairs(term, (i, mask) => bits[i] & mask));
}

export function timelineIndex(store, local, read) {
  const jobs = new Map(), failures = new Map(), inputs = new Map();
  let generation = 0, running = false, invalidated = 0;
  const key = row => (row.local ? "local:" : "session:") + row.id;
  const inputKey = row => "inputs:v1:" + key(row);
  let inputsInvalidated = 0;
  function cachedInputs(row) {
    const k = inputKey(row);
    if (inputs.has(k)) return inputs.get(k);
    const entry = store.get(k);
    if (!Array.isArray(entry?.items)) return;
    inputs.set(k, entry);
    return entry;
  }
  const stamp = row => row.local ? local.stamp?.(row.id) ?? "local" :
    row.source === "dsh" ? JSON.stringify([row.project, row.at]) : transcriptDigest(row);

  async function drain() {
    if (running) return;
    running = true;
    while (jobs.size) {
      const job = jobs.values().next().value;
      const { row, version, epoch, resolve } = job;
      try {
        const full = await read(row);
        if (epoch === generation && jobs.get(row.id) === job && stamp(row) === version) {
          failures.delete(row.id);
          const checked = Date.now();
          if (job.index) store.set(key(row), { ...projectRow(full,true), version, checked });
          if (job.withInputs) {
            const entry = { version, checked:Math.max(checked,inputsInvalidated+1), live:row.live, items:userInputs(full.messages) };
            inputs.set(inputKey(row), entry);
            store.set(inputKey(row), entry);
          }
        }
      } catch {
        if (epoch === generation && jobs.get(row.id) === job) failures.set(row.id, { version, at: Date.now() });
      } finally {
        if (jobs.get(row.id) === job) jobs.delete(row.id);
        resolve();
      }
      await new Promise(done => setImmediate(done));
    }
    running = false;
  }

  function lookup(row, ai, withTech = false, withInputs = false, asOf = Date.now()) {
    const version = stamp(row);
    const cached = withInputs ? cachedInputs(row) : store.get(key(row));
    const valid = cached?.version === version && (withInputs || Array.isArray(cached?.facts));
    // DSH exposes liveness but no transcript revision. Recheck on session transitions.
    const ttl = withInputs && row.live === false ? 86400000 : 60000;
    const boundary = withInputs ? inputsInvalidated : invalidated;
    const fresh = valid && (withInputs || ((!withTech || Array.isArray(cached.tech)) && cached.factsVersion === 7)) &&
      (row.source !== "dsh" || ((!withInputs || cached.live === row.live) &&
        cached.checked > boundary && asOf - cached.checked < ttl));
    const failure = failures.get(row.id);
    const failed = !fresh && !!failure && failure.version === version && Date.now() - failure.at < (withInputs ? 300000 : 30000);
    if (!fresh && !failed && !jobs.has(row.id)) {
      const { promise, resolve } = Promise.withResolvers();
      jobs.set(row.id, { row, version, epoch: generation, promise, resolve });
      if (!running && jobs.size === 1) setImmediate(drain);
    }
    if (!fresh && !failed) {
      const job = jobs.get(row.id);
      if (withInputs) job.withInputs = true;
      else job.index = true;
    }
    if (withInputs) return { inputs:valid ? cached.items : [], cached:valid, failed, pending:!fresh && !failed };
    const { id, title, source, project, at } = row;
    const saved = valid && ai?.digest === cached.digest ? ai : null;
    return { outline: valid ? cached.outline : undefined, tech: valid ? cached.tech : undefined, digest: valid ? cached.digest : undefined, session: { id, title, source, project, at, summary: saved?.summary,
      takeaways: valid ? cached.takeaways : undefined, takeawayDigest: valid ? cached.digest : undefined,
      topics: saved?.topics, facts: saved?.facts ?? (valid ? cached.facts : []) },
      failed, pending: !fresh && !failed ? jobs.get(id).promise : null };
  }
  function stop() {
    generation++;
    for (const job of jobs.values()) job.resolve();
    jobs.clear();
    inputs.clear();
    failures.clear();
  }
  return {
    lookup,
    instructions(rows) {
      const ids = new Set(rows.map(inputKey));
      for (const id of inputs.keys()) if (!ids.has(id)) inputs.delete(id);
      return row=>lookup(row,undefined,false,true);
    },
    async readyInstructions(rows, signal) {
      // Pin expiry to the start of this pass so early rows cannot expire
      // while a large queue is still draining.
      const asOf = Date.now(), epoch = generation;
      const entries = new Map();
      await Promise.all(rows.map(async row => {
        let entry = lookup(row, undefined, false, true, asOf);
        if (entry.pending) {
          await jobs.get(row.id).promise;
          signal.throwIfAborted();
          if (generation !== epoch) throw Error("索引已重建，请重新确认。");
          entry = lookup(row, undefined, false, true, asOf);
        }
        entries.set(row.id, entry);
      }));
      return row => entries.get(row.id);
    },
    cached(row) {
      const entry=store.get(key(row));
      if (!entry || entry.version!==stamp(row)) return;
      if (row.source==="dsh" && !(entry.checked>invalidated && Date.now()-entry.checked<60000)) return;
      return entry;
    },
    retryInputs(all) {
      failures.clear();
      if (all) inputsInvalidated = Date.now();
    },
    retry() { failures.clear(); inputsInvalidated = invalidated = Date.now(); },
    remove(id) {
      inputs.delete("inputs:v1:session:" + id);
      store.delete("inputs:v1:session:" + id);
      jobs.get(id)?.resolve();
      jobs.delete(id);
      failures.delete(id);
      store.delete("session:" + id);
    },
    clear() { stop(); store.clear(); },
    close() { stop(); store.close(); },
    status() { return { ...store.status(), pending: jobs.size, failed: failures.size }; },
    prune(rows, nativeAvailable) {
      const ids = new Set(rows.map(key));
      for (const k of store.keys()) {
        const source = k.replace(/^inputs:v1:/, "");
        if (source.startsWith("session:") && !ids.has(source) &&
            (nativeAvailable || !source.startsWith("session:dsh:")) && !jobs.has(source.slice(8))) {
          inputs.delete(k);
          store.delete(k);
        }
      }
    },
  };
}
