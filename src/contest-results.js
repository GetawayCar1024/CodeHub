import { fail } from './http.js';
import { accountKey, matchResults } from './contest-accounts.js';

// A contestant has a result once LemonServer has judged one of their tasks. Scores may be fractional.
export function resultTotal(person) {
  const tasks = Array.isArray(person?.tasks) ? person.tasks : [];
  const judged = tasks.filter(t => t?.judged && Number.isFinite(t.score) && t.score >= 0);
  if (!judged.length) return null;
  return Number.isFinite(person.totalScore) && person.totalScore >= 0 ? person.totalScore : judged.reduce((n, t) => n + t.score, 0);
}

export const resultsSummary = s => s ? { fetchedAt: s.fetchedAt, contest: s.contest, matched: Object.keys(s.users).length, unmatched: s.unmatched.length } : null;

// Reads every contestant of the linked LemonServer contest, also folders judged before CodeHub was
// linked, and stores the ones matching exactly one contestant here. Nothing on LemonServer changes.
export async function fetchResults(ctx, c) {
  const name = c.lemon?.contest;
  if (!name || !ctx.lemon.client.configured()) fail(400, '未关联 LemonServer 比赛');
  let remote;
  try { remote = await ctx.lemon.client.call('GET', ctx.lemon.client.contestPath(name), { scoped: false, timeout: 60000 }); }
  catch (error) { fail(error.status === 404 ? 404 : 502, `${c.name}：${error.message}`); }
  if (!Array.isArray(remote?.contestants) || !Array.isArray(remote.tasks)) fail(502, `${c.name}：LemonServer 返回的成绩无效`);
  if (ctx.contest(c.id) !== c || c.lemon?.contest !== name) fail(409, '比赛的关联已改变，请重试');
  // LemonServer task file names may differ only in case from the problem names here
  const taskOf = new Map();
  for (const pr of c.problems) {
    let i = remote.tasks.findIndex(t => t.sourceFileName === pr.name);
    if (i < 0) {
      const same = remote.tasks.flatMap((t, k) => accountKey(t.sourceFileName) === accountKey(pr.name) ? [k] : []);
      if (same.length === 1) [i] = same;
    }
    if (i >= 0) taskOf.set(pr.name, i);
  }
  const people = remote.contestants.filter(p => resultTotal(p) !== null);
  const matched = matchResults(ctx.data, c, people), used = new Set(matched.values()), users = {};
  for (const [u, p] of matched) {
    const scores = {};
    for (const [problem, i] of taskOf) {
      const t = p.tasks?.[i];
      if (t?.judged && Number.isFinite(t.score) && t.score >= 0) scores[problem] = { score: t.score, compileState: t.compileState ?? 0 };
    }
    users[u.id] = { folder: p.name, username: u.username, realName: u.realName, total: resultTotal(p), scores };
  }
  const snapshot = { fetchedAt: Date.now(), contest: name, users,
    fullScores: Object.fromEntries([...taskOf].map(([problem, i]) => [problem, remote.tasks[i].totalScore ?? null])),
    unmatched: people.filter(p => !used.has(p)).map(p => p.name).sort() };
  const old = ctx.data.contestResults[c.id];
  ctx.data.contestResults[c.id] = snapshot;
  try { ctx.store.flush(); } catch (error) {
    if (old === undefined) delete ctx.data.contestResults[c.id]; else ctx.data.contestResults[c.id] = old;
    throw error;
  }
  return resultsSummary(snapshot);
}
