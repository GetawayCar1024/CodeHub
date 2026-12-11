import { fail } from './http.js';
import { matchResults } from './contest-accounts.js';

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const variance = (values, avg) => mean(values.map(value => (value - avg) ** 2));

export function scoreOf(person) {
  const tasks = person.tasks || [];
  const judged = tasks.filter(task => task?.judged && Number.isFinite(task.score) && task.score >= 0);
  if (Array.isArray(person.tasks) && !judged.length) return null;
  if (Number.isFinite(person.totalScore) && person.totalScore >= 0) return person.totalScore;
  return judged.length ? judged.reduce((n, t) => n + t.score, 0) : null;
}

export async function contestStatistics(ctx, contests) {
  const { data, lemon } = ctx;
  for (const c of contests) if (!lemon.linked(c)) fail(400, `“${c.name}”没有可用的 LemonServer 关联`);
  const rows = new Map(), columns = [];
  // Read one contest at a time. All columns use the same captured results for display and export.
  for (const [i, c] of contests.entries()) {
    const link = c.lemon.contest;
    const remote = await lemon.remote(c);
    if (!remote || !Array.isArray(remote.contestants)) fail(502, `无法读取“${c.name}”的成绩：${lemon.rt(c).remoteError || 'LemonServer 返回了无效的成绩表'}`);
    if (c.lemon.contest !== link || !data.contests.includes(c)) fail(409, '比赛关联已变化，请重新统计');
    const people = remote.contestants.filter(p => scoreOf(p) !== null);
    const scores = new Map([...matchResults(data, c, people)].map(([user, p]) => [user, scoreOf(p)]));
    const unmatched = people.length - scores.size;
    const values = [...scores.values()], avg = values.length ? mean(values) : null;
    const sd = values.length ? Math.sqrt(variance(values, avg)) : null, max = values.length ? Math.max(...values) : null;
    columns.push({ id: c.id, name: c.name, title: c.title, count: values.length, mean: avg, deviation: sd, max, unmatched });
    for (const [user, score] of scores) {
      if (!rows.has(user.id)) rows.set(user.id, { id: user.id, username: user.username, realName: user.realName || user.username, scores: Array(contests.length).fill(null) });
      rows.get(user.id).scores[i] = { score, z: sd ? (score - avg) / sd : 0, percent: max ? 100 * score / max : 0 };
    }
  }
  for (const row of rows.values()) {
    const present = row.scores.filter(Boolean), scores = present.map(s => s.score);
    row.count = present.length; row.total = scores.reduce((a, b) => a + b, 0); row.average = row.total / row.count;
    row.meanZ = mean(present.map(s => s.z)); row.meanPercent = mean(present.map(s => s.percent));
    row.variance = variance(scores, row.average); row.deviation = Math.sqrt(row.variance);
  }
  return { contests: columns, rows: [...rows.values()].sort((a, b) => b.meanZ - a.meanZ || a.username.localeCompare(b.username, 'zh-CN', { numeric: true })) };
}
