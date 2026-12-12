import { digestOf } from "./insights.js";

// Persist counts and references only. Rehydrate text and evidence from this
// request's verified sessions, so clearing AI summaries never leaves a copy.
const lanes = new Map([
  ["进展", "progress"], ["已验证", "progress"], ["决策", "decision"],
  ["问题", "question"], ["重复问题", "question"], ["待跟进", "followup"],
]);
export const projectKey = project => "project:" + digestOf(project);

export function projectIndex(store, project, rows, discovery, complete) {
  const { items } = discovery;
  const key = projectKey(project);
  const version = digestOf([rows.map(r => [r.id, r.source, r.at]),
    items.map(i => [i.kind, i.text, i.refs.map(r => [r.sessionId, r.position])])]);
  let index = store.get(key);
  if (index?.version !== version) {
    const sources = {}, days = new Set();
    for (const row of rows) {
      sources[row.source] = (sources[row.source] ?? 0) + 1;
      if (/^\d{4}-\d\d-\d\d/.test(row.at)) days.add(row.at.slice(0, 10));
    }
    const groups = { progress: [], decision: [], question: [], followup: [] };
    items.forEach((item, i) => {
      const lane = lanes.get(item.kind);
      if (lane) groups[lane].push(i);
    });
    index = { version, sources, days: days.size, latest: rows[0]?.at, groups };
    if (complete) store.set(key, index);
  }
  return { sources: index.sources, days: index.days, latest: index.latest, groups: index.groups };
}

export function memoryLayers(cards, project) {
  const layers = { workspace: [], global: [] };
  for (const card of cards) {
    if (card.scope === "*") layers.global.push(card);
    else if (project && card.scope === project) layers.workspace.push(card);
  }
  return layers;
}
