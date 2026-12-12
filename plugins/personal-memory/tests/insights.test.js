import test from "node:test";
import assert from "node:assert/strict";
import { overview } from "../insights.js";

test("overview covers all pages, keeps full paths separate and omits undated activity", () => {
  const rows = Array.from({length: 55}, (_, i) => ({ source: i ? "codex" : "dsh",
    at: i ? "2026-12-11T17:00:00Z" : "", project: i ? "/a/demo" : "/b/demo" }));
  const info = overview(rows, {memory:{cards:[],draft:{proposals:[{}]}}});
  assert.equal(info.projects.length, 2);
  assert.deepEqual(info.dates, { "2026-12-11": {codex:54} });
  assert.equal(info.pending, 1);
});
