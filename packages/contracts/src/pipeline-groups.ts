// Keep alternate postings accessible without counting them as extra visible rows.
export function groupStages(rows: any[]) {
  const stages = new Map<string, any[]>(), seen = new Map<string, any>();
  for (const r of [...rows].sort((a,b) => b.activityAt - a.activityAt)) {
    const stage = r.tab || 'preparing', key = JSON.stringify([stage, r.role || r.id]);
    const first = seen.get(key);
    if (first) first.others.push(r);
    else {
      const row = {...r, others: []};
      seen.set(key, row);
      if (!stages.has(stage)) stages.set(stage, []);
      stages.get(stage)!.push(row);
    }
  }
  return stages;
}
