import test from "node:test";
import assert from "node:assert/strict";
import { profile, technologies, windowsFor } from "../profile.js";

const now = Date.parse("2026-01-03T15:59:59Z");
const row = (id, at, project = "/a/demo") => ({ id, at, project, source: "codex" });
const lookup = r => ({ session: { ...r, facts: [] }, tech: [] });

test("rolling UTC windows are contiguous across years and exclude undated or future sessions", () => {
  const rows = ["2026-01-04", "2026-01-03T23:59:59Z", "2025-12-28", "2025-12-27",
    "2025-12-21", "2025-12-20", "", "2025-12-32"].map((at,i) => row(i, at));
  const [current, previous] = windowsFor(rows, 7, 0, now);
  assert.equal(current.start, "2025-12-28");
  assert.deepEqual(current.rows.map(r => r.id), [1,2]);
  assert.deepEqual(previous.rows.map(r => r.id), [3,4]);
  assert.deepEqual(windowsFor(rows, 7, 1, now)[0], previous);
  assert.equal(windowsFor([], 30, 0, now)[0].start, "2025-12-05");
  assert.equal(windowsFor([], 90, 0, now)[0].start, "2025-10-06");
  for (const [span, offset] of [[10,0],[7,-1],[90,53],[30,0.1]]) assert.throws(() => windowsFor([], span, offset), /周期/);
});

test("technologies count each user's first mention with aliases and real message positions", () => {
  const terms = technologies([
    { role: "assistant", text: "Docker Rust Kotlin" },
    { role: "user", text: "Node.js 和 nodejs、React、C++、C#、Postgres、k8s", position: 31 },
    { role: "user", text: "reactive JavaScript github golang PostgreSQL go React" },
  ]);
  assert.deepEqual(terms, [["Node.js",31],["React",31],["C++",31],["C#",31],["PostgreSQL",31],
    ["Kubernetes",31],["JavaScript",3],["Go",3]]);
});

test("full distribution stays separate from sampled insights, saved progress and memory scope", () => {
  const rows = Array.from({length: 215}, (_, i) => row(i, "2026-01-02", i ? "/a/demo" : "/b/demo"));
  rows.push(row(216, "2025-12-27", ""), row(217, "2026-01-01", ""));
  const at = "2026-01-01", previous = "2025-12-27";
  const data = { memory: { cards: [{ at, scope: "*" }, { at, scope: "" }, { at: previous, scope: "/b" }],
    archived: [{ at, scope: "*" }] }, recaps: { "/a/demo": { cards: [
      { category: "followup", at: previous, completedAt: at }, { category: "progress", at },
      { category: "decision", at }, { category: "followup", at },
    ] } } };
  let calls = 0;
  const result = profile(windowsFor(rows, 7, 0, now), data, r => {
    calls++;
    if (r.id === 0) return { failed: true };
    if (r.id === 1) return { pending: true };
    return { session: { ...r, facts: [{ kind: "问题", text: "如何发布？", position: 5 }] }, tech: [["React", 5]] };
  });
  assert.equal(result.current.count, 216);
  assert.equal(result.current.days, 2);
  assert.equal(result.current.completed, 2);
  assert.equal(result.previous.completed, 0);
  assert.equal(result.current.saved, 1);
  assert.equal(result.previous.saved, 1);
  assert.equal(result.current.failed, 1);
  assert.equal(result.pending, 1);
  assert.equal(calls, 201);
  assert.equal(result.current.analyzed, 198);
  assert.equal(result.questions[0].count, 198);
  assert.equal(result.tech[0].count, 198);
  assert.equal(result.tech[0].refs.length, 5);
  assert.equal(result.tech[0].previous, 1);
  assert.deepEqual(result.projects.map(p => [p.path,p.count]), [["/a/demo",214],["/b/demo",1],["",1]]);
  assert.equal(profile(windowsFor([],7,0,now), {}, lookup).current.count, 0);
});
