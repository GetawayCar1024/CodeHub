import fs from 'node:fs';
import path from 'node:path';

import { fail, readJson, sendFile } from './http.js';
import { checkPassword, hashPassword } from './util.js';
import { VERSION } from './version.js';
import { contestMaterials } from './contest-materials.js';
import { allowedFor, contestPhase, contestantEnd, extraMinutes } from './contest-time.js';
import { historyBlocked, joinedAt, joinContest } from './participation.js';
import { contestFolders } from './folder-names.js';
import { searchContests } from './contest-catalog.js';
export { allowedFor, contestPhase } from './contest-time.js';

// Running and future contests first (earliest start first), then ended ones (latest start first).
export function sortContests(list, now = Date.now()) {
  return list.slice().sort((a, b) => {
    const ea = now >= a.endTime, eb = now >= b.endTime;
    if (ea !== eb) return ea ? 1 : -1;
    return (ea ? b.startTime - a.startTime : a.startTime - b.startTime) || String(a.id).localeCompare(String(b.id));
  });
}

export function paginate(req, list) {
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(req.query.get('pageSize'), 10) || 20));
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(pages, Math.max(1, Number.parseInt(req.query.get('page'), 10) || 1));
  return { total, page, pages, pageSize, items: list.slice((page - 1) * pageSize, page * pageSize) };
}

export function publicUser(u) {
  return { id: u.id, username: u.username, realName: u.realName, role: u.role, groups: u.groups || [] };
}

// {current, password}: the signed-in user's own password; other sessions of the user are signed out.
export async function changePassword(ctx, req) {
  const body = await readJson(req);
  if (!checkPassword(String(body.current ?? ''), req.user.passwordHash)) fail(403, '当前密码错误');
  const pw = String(body.password ?? '');
  if (pw.length < 6) fail(400, '新密码至少 6 位');
  req.user.passwordHash = req.user.role === 'admin' ? hashPassword(pw, 16384) : hashPassword(pw);
  delete req.user.defaultPassword;
  ctx.dropUserSessions(req.user.id, req.sid);
  ctx.log('password changed:', req.user.username);
  return { ok: true };
}

export function setupUserRoutes(router, ctx) {
  const { data } = ctx;

  const needUser = (req) => {
    if (!req.user) fail(401, '请先登录');
    if (req.user.role === 'admin') fail(403, '管理员不能参加比赛');
    return req.user;
  };

  // Once open, an allowed contest remains readable after its individual deadline.
  const openContest = (req, id, requireJoined = false) => {
    const user = needUser(req);
    const c = ctx.contest(id);
    if (!c || !allowedFor(c, user)) fail(404, '比赛不存在');
    const phase = contestPhase(c, Date.now(), user.id);
    if (phase === 'upcoming') fail(404, '比赛尚未开放');
    if (historyBlocked(data, c, user)) fail(403, '正在参加严格模式比赛，暂时不能查看历史比赛');
    if (requireJoined && phase !== 'ended' && !joinedAt(data, c, user.id)) fail(403, '请先确认参加比赛');
    return { c, user, phase };
  };

  router.get('/api/status', (req) => ({
    version: VERSION,
    siteTitle: data.settings.siteTitle,
    manual: !!data.settings.manual,
    serverTime: Date.now(),
    user: req.user ? { ...publicUser(req.user), defaultPassword: !!req.user.defaultPassword } : null,
    ...(req.user?.role === 'admin' ? { storageError: ctx.store.lastError } : {}),
  }));

  router.post('/api/login', async (req, res) => {
    const body = await readJson(req);
    const username = String(body.username || '').trim();
    const user = data.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
    if (!user || !checkPassword(String(body.password ?? ''), user.passwordHash)) {
      ctx.log('failed login', username, 'from', req.socket.remoteAddress);
      fail(401, '用户名或密码错误');
    }
    ctx.newSession(res, user);
    return { user: { ...publicUser(user), defaultPassword: !!user.defaultPassword } };
  });

  router.post('/api/logout', (req, res) => {
    ctx.dropSession(req, res);
    return { ok: true };
  });

  router.put('/api/password', (req) => {
    if (!req.user) fail(401, '请先登录');
    return changePassword(ctx, req);
  });

  router.get('/api/manual', (req, res) => {
    const m = data.settings.manual;
    if (!m) fail(404, '没有考生手册');
    sendFile(res, ctx.manualFile(), { name: m.name, mime: m.mime || 'application/octet-stream' });
  });

  router.get('/api/contests', (req) => {
    const user = needUser(req);
    const now = Date.now();
    const open = data.contests.filter((c) => {
      const phase = contestPhase(c, now, user.id);
      return allowedFor(c, user) && phase !== 'upcoming';
    });
    const filtered = searchContests(open, data, req.query);
    const { items, ...pageInfo } = paginate(req, sortContests(filtered.map(c => ({ ...c, endTime: contestantEnd(c, user.id) })), now));
    const contests = items.map((c) => ({ id: c.id, title: c.title, startTime: c.startTime, endTime: c.endTime, phase: contestPhase(c, now), problems: c.problems.length,
      tags: c.tags || [], linked: !!c.lemon?.contest, strict: c.strict !== false, joinedAt: joinedAt(data, c, user.id), historyBlocked: historyBlocked(data, ctx.contest(c.id), user, now) }));
    return { serverTime: now, ...pageInfo, contests, tags: data.contestTags.filter(t => open.some(c => c.tags?.includes(t.id))),
      tagMatch: data.settings.contestTagMatch === 'any' ? 'any' : 'all',
      groups: data.groups.filter(g => user.groups?.includes(g.id)).map(({ id, name }) => ({ id, name })) };
  });

  router.get('/api/contests/:id', async (req, res, p) => {
    const { c, user, phase } = openContest(req, p.id);
    const joined = joinedAt(data, c, user.id);
    const summary = { id: c.id, title: c.title, startTime: c.startTime, endTime: contestantEnd(c, user.id), originalEndTime: c.endTime,
      strict: c.strict !== false, joinedAt: joined, phase, serverTime: Date.now(), durationMinutes: (contestantEnd(c, user.id) - c.startTime) / 60000,
      user: { username: user.username, realName: user.realName, groups: (user.groups || []).map(g => data.groups.find(x => x.id === g)?.name).filter(Boolean) } };
    if (!joined && phase !== 'ended') return { ...summary, requiresConfirmation: true };
    const subs = data.submissions[c.id]?.[user.id] || {};
    const serverTime = Date.now();
    const materials = contestMaterials(c, serverTime);
    return {
      ...summary,
      requiresConfirmation: false,
      id: c.id,
      title: c.title,
      startTime: c.startTime,
      endTime: contestantEnd(c, user.id),
      originalEndTime: c.endTime,
      extraMinutes: extraMinutes(c, user.id),
      lemonResultsLink: phase === 'ended' ? await ctx.lemon.publicResultsLink(c) : null,
      phase,
      serverTime,
      ...materials,
      manual: !!data.settings.manual,
      maxCodeKiB: data.settings.maxCodeKiB,
      finishedAt: data.finished[c.id]?.[user.id] ?? null,
      problems: materials.problemsReleased ? c.problems.map((pr) => ({ name: pr.name, title: pr.title || pr.name, submission: subs[pr.name] || null })) : [],
      user: { username: user.username, realName: user.realName, groups: (user.groups || []).map((g) => data.groups.find((x) => x.id === g)?.name).filter(Boolean) },
    };
  });

  router.post('/api/contests/:id/join', async (req, res, p) => {
    needUser(req);
    const body = await readJson(req);
    const { c, user, phase } = openContest(req, p.id);
    if (body.confirm !== true) fail(400, '请确认参加比赛');
    if (body.strict !== (c.strict !== false)) fail(409, '比赛模式已改变，请刷新后重新确认');
    if (phase === 'ended') fail(409, '比赛已结束');
    const time = joinContest(ctx, c, user);
    if (contestFolders(data, c).changed) ctx.store.save(); // the number of {id} is given on entry
    return { joinedAt: time };
  });

  router.get('/api/contests/:id/down.zip', (req, res, p) => {
    const { c } = openContest(req, p.id, true);
    const materials = contestMaterials(c);
    if (materials.downZipState === 'unset') fail(404, '未设置 down.zip');
    if (materials.downZipState !== 'available') fail(403, 'down.zip 待下发，尚未到公开时间');
    sendFile(res, ctx.downZipFile(c), { name: c.downZip.name || 'down.zip', mime: 'application/zip' });
  });

  router.post('/api/contests/:id/submit', async (req, res, p) => {
    needUser(req);
    const body = await readJson(req, data.settings.maxCodeKiB * 1024 * 2 + 4096);
    const { c, user, phase } = openContest(req, p.id, true);
    if (phase !== 'running') fail(403, phase === 'before' ? '比赛尚未开始' : '比赛已结束');
    if (data.finished[c.id]?.[user.id]) fail(403, '你已结束比赛，不能再提交');
    if (!contestMaterials(c).problemsReleased) fail(403, '题目待公布');
    const problem = c.problems.find((x) => x.name === body.problem);
    if (!problem) fail(404, '题目不存在');
    if (typeof body.code !== 'string' || !body.code.trim()) fail(400, '代码为空');
    const code = Buffer.from(body.code, 'utf8');
    if (code.length > data.settings.maxCodeKiB * 1024) fail(400, `代码超过 ${data.settings.maxCodeKiB} KiB`);
    const file = ctx.submissionFile(c, user.username, problem.name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', code);
    fs.renameSync(file + '.tmp', file);
    const bucket = (data.submissions[c.id] ??= {});
    const mine = (bucket[user.id] ??= {});
    const prev = mine[problem.name];
    mine[problem.name] = { time: Date.now(), size: code.length, lang: 'C++', count: (prev?.count || 0) + 1 };
    ctx.store.save();
    ctx.lemon.onSubmit(c, user, problem.name);
    return { submission: mine[problem.name] };
  });

  // Finish the contest early: no more submissions, the contest page stays open until the contest ends.
  router.post('/api/contests/:id/finish', (req, res, p) => {
    const { c, user, phase } = openContest(req, p.id, true);
    if (phase !== 'running') fail(403, phase === 'before' ? '比赛尚未开始' : '比赛已结束');
    const mine = (data.finished[c.id] ??= {});
    if (!mine[user.id]) {
      mine[user.id] = Date.now();
      ctx.store.save();
      ctx.log('finished early:', c.name, user.username);
    }
    return { finishedAt: mine[user.id] };
  });

  router.get('/api/contests/:id/source/:problem', (req, res, p) => {
    const { c, user } = openContest(req, p.id, true);
    if (!contestMaterials(c).problemsReleased) fail(403, '题目待公布');
    const sub = data.submissions[c.id]?.[user.id]?.[p.problem];
    if (!sub) fail(404, '尚未提交');
    const file = ctx.submissionFile(c, user.username, p.problem);
    if (!fs.existsSync(file)) fail(404, '文件不存在');
    return { ...sub, code: fs.readFileSync(file, 'utf8') };
  });
}
