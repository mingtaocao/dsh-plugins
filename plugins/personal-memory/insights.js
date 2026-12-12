// Aggregate before pagination. The day keys match the inbox's ISO day filters.
export function overview(rows, data) {
  const dates = new Map(), projects = new Map();
  for (const row of rows) {
    const date = row.at?.slice(0, 10);
    if (date && /^\d{4}-\d\d-\d\d$/.test(date)) {
      if (!dates.has(date)) dates.set(date, {});
      const counts = dates.get(date);
      counts[row.source] = (counts[row.source] || 0) + 1;
    }
    if (!row.project) continue;
    if (!projects.has(row.project)) projects.set(row.project, { path: row.project, at: row.at, counts: {}, total: 0 });
    const p = projects.get(row.project);
    p.total++;
    p.counts[row.source] = (p.counts[row.source] || 0) + 1;
  }
  return { dates: Object.fromEntries(dates), projects: [...projects.values()],
    pending: data.memory?.draft ? data.memory.draft.proposals.length : null,
    memories: data.memory?.cards.length || 0 };
}
