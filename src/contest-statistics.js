const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const variance = (values, avg) => mean(values.map(value => (value - avg) ** 2));

// Computed from the results stored by "获取成绩", so the table never depends on LemonServer being
// reachable. Contestants without a result in a contest are absent there, not counted as zero.
// With a group, only its current members count, also for each contest's mean, deviation and top score.
export function contestStatistics(ctx, contests, group = null) {
  const { data } = ctx, rows = new Map(), columns = [];
  const counted = uid => group === null || !!ctx.user(uid)?.groups?.includes(group);
  contests.forEach((c, i) => {
    const stored = data.contestResults[c.id];
    const entries = Object.entries(stored?.users || {}).filter(([uid, r]) => Number.isFinite(r.total) && counted(uid));
    const values = entries.map(([, r]) => r.total);
    const avg = values.length ? mean(values) : null, sd = values.length ? Math.sqrt(variance(values, avg)) : null;
    const max = values.length ? Math.max(...values) : null;
    columns.push({ id: c.id, name: c.name, title: c.title, linked: !!c.lemon?.contest, fetchedAt: stored?.fetchedAt ?? null,
      count: values.length, mean: avg, deviation: sd, max, unmatched: stored?.unmatched.length ?? 0 });
    for (const [uid, r] of entries) {
      const user = ctx.user(uid);
      if (!rows.has(uid)) rows.set(uid, { id: Number(uid), username: user?.username ?? r.username,
        realName: user?.realName || r.realName || user?.username || r.username, scores: Array(contests.length).fill(null) });
      rows.get(uid).scores[i] = { score: r.total, z: sd ? (r.total - avg) / sd : 0, percent: max ? 100 * r.total / max : 0 };
    }
  });
  for (const row of rows.values()) {
    const present = row.scores.filter(Boolean), scores = present.map(s => s.score);
    row.count = present.length; row.total = scores.reduce((a, b) => a + b, 0); row.average = row.total / row.count;
    row.meanZ = mean(present.map(s => s.z)); row.meanPercent = mean(present.map(s => s.percent));
    row.variance = variance(scores, row.average); row.deviation = Math.sqrt(row.variance);
  }
  return { contests: columns, group, method: data.settings.statisticsMethod === 'percent' ? 'percent' : 'z',
    rows: [...rows.values()].sort((a, b) => b.meanZ - a.meanZ || a.username.localeCompare(b.username, 'zh-CN', { numeric: true })) };
}
