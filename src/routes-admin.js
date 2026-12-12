import fs from 'node:fs';
import path from 'node:path';

import { fail, readBody, readJson, receiveFile, sendBuffer, sendFile } from './http.js';
import { allowedFor, changePassword, contestPhase, paginate, sortContests } from './routes-user.js';
import { hashPassword, isValidName, sameName, toMs } from './util.js';
import { earlyEntryMinutes, problemList } from './contest-config.js';
import { setupContestPresets } from './contest-presets.js';
import { createZip } from './zip.js';
import { normalizeUrl } from './lemon.js';
import { commitContestEdit } from './contest-edit.js';
import { materialTiming } from './contest-materials.js';
import { contestantEnd, extraMinutes, lastEnd } from './contest-time.js';
import { searchContests, setupContestTags, tagIds } from './contest-catalog.js';
import { importCode } from './code-import.js';
import { contestStatistics } from './contest-statistics.js';
import { fetchResults, resultsSummary } from './contest-results.js';
import { joinedAt } from './participation.js';
import { exportUsers, parseUserRows, tableText } from './user-export.js';
import { contestNameValid } from './contest-identity.js';
import { DEFAULT_FOLDER_FORMAT, LEGACY_FOLDER_FORMAT, checkFolderFormat, contestFolders, folderParticipants, previewFolders } from './folder-names.js';

const MAX_UPLOAD = 1024 * 1024 * 1024;
const collator = new Intl.Collator('zh-CN', { numeric: true });

export function setupAdminRoutes(router, ctx) {
  const { data } = ctx;

  const route = (method, p, handler) => router.add(method, p, (req, res, params) => {
    if (!req.user) fail(401, '请先登录');
    if (req.user.role !== 'admin') fail(403, '需要管理员权限');
    return handler(req, res, params);
  });

  const getContest = (id) => ctx.contest(id) || fail(404, '比赛不存在');
  const getUser = (id) => {
    const u = ctx.user(id);
    if (!u || u.role === 'admin') fail(404, '用户不存在');
    return u;
  };
  const lemonCall = async (...args) => {
    try { return await ctx.lemon.client.call(...args); } catch (e) { fail(e.status === 400 ? 400 : 502, e.message); }
  };
  const checkUrl = (v, message) => {
    const url = normalizeUrl(v);
    if (url && !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(url)) fail(400, message);
    return url;
  };
  const hasSubmissions = (c) => Object.values(data.submissions[c.id] || {}).some((s) => Object.keys(s).length);
  const groupIds = (v) => {
    if (!Array.isArray(v)) fail(400, '分组格式错误');
    const ids = [...new Set(v.map(Number))];
    for (const id of ids) if (!data.groups.some((g) => g.id === id)) fail(400, '分组不存在');
    return ids;
  };

  // ------------------------------------------------------------------ account

  route('PUT', '/api/admin/password', (req) => changePassword(ctx, req));

  // ------------------------------------------------------------------ settings

  const settingsJson = () => {
    const s = data.settings;
    return {
      siteTitle: s.siteTitle,
      storageRoot: s.storageRoot,
      effectiveStorageRoot: ctx.storageRoot(),
      maxCodeKiB: s.maxCodeKiB,
      manual: s.manual,
      lemon: {
        url: s.lemon.url,
        publicUrl: s.lemon.publicUrl,
        apiKeySet: !!s.lemon.apiKey,
        apiKeyHint: s.lemon.apiKey ? s.lemon.apiKey.slice(0, 6) + '…' : '',
      },
      contestTagMatch: s.contestTagMatch === 'any' ? 'any' : 'all',
      statisticsMethod: s.statisticsMethod === 'percent' ? 'percent' : 'z',
    };
  };

  route('GET', '/api/admin/settings', () => settingsJson());

  route('PUT', '/api/admin/settings', async (req) => {
    const body = await readJson(req);
    const s = data.settings;
    if ('siteTitle' in body) {
      const t = String(body.siteTitle).trim();
      if (!t || t.length > 60) fail(400, '站点名称无效');
      s.siteTitle = t;
    }
    if ('maxCodeKiB' in body) {
      const n = Number(body.maxCodeKiB);
      if (!Number.isInteger(n) || n < 1 || n > 4096) fail(400, '代码长度上限应为 1–4096 KiB');
      s.maxCodeKiB = n;
    }
    if ('storageRoot' in body) {
      const root = String(body.storageRoot || '').trim();
      if (root && !path.isAbsolute(root)) fail(400, '请使用绝对路径');
      const oldRoot = ctx.storageRoot();
      const newRoot = root || path.join(ctx.dataDir, 'submissions');
      if (path.resolve(oldRoot) !== path.resolve(newRoot)) {
        try { fs.mkdirSync(newRoot, { recursive: true }); } catch { fail(400, '无法创建文件夹'); }
        // bring the existing submissions along
        for (const c of data.contests) {
          const from = path.join(oldRoot, c.name);
          const to = path.join(newRoot, c.name);
          if (!fs.existsSync(from) || fs.existsSync(to)) continue;
          try { fs.renameSync(from, to); } catch {
            fs.cpSync(from, to, { recursive: true });
            fs.rmSync(from, { recursive: true, force: true });
          }
        }
      }
      s.storageRoot = root;
    }
    if (body.lemon && typeof body.lemon === 'object') {
      const l = body.lemon;
      const before = s.lemon.url + '\n' + s.lemon.apiKey;
      if ('url' in l) s.lemon.url = checkUrl(l.url, 'LemonServer 地址无效');
      if ('publicUrl' in l) s.lemon.publicUrl = checkUrl(l.publicUrl, '网页地址无效');
      if ('apiKey' in l && l.apiKey !== null) s.lemon.apiKey = String(l.apiKey).trim();
      // contests that are over keep their state and stored results
      if (before !== s.lemon.url + '\n' + s.lemon.apiKey)
        for (const c of data.contests) if (c.lemon?.contest && ctx.lemon.syncing(c)) ctx.lemon.relink(c);
    }
    for (const [key, values] of [['contestTagMatch', ['all', 'any']], ['statisticsMethod', ['z', 'percent']]]) {
      if (!(key in body)) continue;
      if (!values.includes(body[key])) fail(400, '设置值无效');
      s[key] = body[key];
    }
    ctx.store.save();
    return settingsJson();
  });

  route('PUT', '/api/admin/manual', async (req) => {
    const name = String(req.query.get('name') || 'manual.pdf').split(/[\\/]/).pop();
    const size = await receiveFile(req, ctx.manualFile(), MAX_UPLOAD);
    const mime = /\.pdf$/i.test(name) ? 'application/pdf' : 'application/octet-stream';
    data.settings.manual = { name, size, mime, uploadedAt: Date.now() };
    ctx.store.save();
    return settingsJson();
  });

  route('DELETE', '/api/admin/manual', () => {
    fs.rmSync(ctx.manualFile(), { force: true });
    data.settings.manual = null;
    ctx.store.save();
    return settingsJson();
  });

  // ------------------------------------------------------------------ LemonServer

  // Test the values in the form (not saved yet); an empty API key means the saved one.
  route('POST', '/api/admin/lemon/test', async (req) => {
    const body = await readJson(req);
    const saved = data.settings.lemon;
    const cfg = {
      url: 'url' in body ? checkUrl(body.url, 'LemonServer 地址无效') : saved.url,
      apiKey: String(body.apiKey || '').trim() || saved.apiKey,
    };
    const st = await lemonCall('GET', '/api/auth/status', { cfg });
    if (!st.authenticated) fail(400, 'API Key 无效');
    const list = await lemonCall('GET', '/api/contests', { cfg });
    // the judging queue (0.1.3) and no contest time hiding the results from the admin (0.1.6) are needed
    const [a = 0, b = 0, c = 0] = String(st.version || '').split('.').map(Number);
    const outdated = a * 1e6 + b * 1e3 + c < 1006;
    return { ok: true, version: st.version, outdated, contests: list.contests.length, setupRequired: st.setupRequired };
  });


  // Archived LemonServer contests accept no uploads; ?archived=1 also lists them for contests that are over.
  route('GET', '/api/admin/lemon/contests', async req => {
    const list = await lemonCall('GET', '/api/contests');
    return list.contests.filter(x => !x.archived || req.query.get('archived') === '1')
      .map(x => ({ name: x.name, title: x.title, tasks: x.tasks, archived: !!x.archived }));
  });

  route('POST', '/api/admin/lemon/contests', async (req) => {
    const body = await readJson(req);
    const name = String(body.name || '');
    if (!isValidName(name, 128)) fail(400, '比赛名无效');
    const r = await lemonCall('POST', '/api/contests', { json: { name, title: body.title || name } });
    return { name: r.name };
  });

  route('GET', '/api/admin/lemon/contests/:name', async (req, res, p) => {
    const r = await lemonCall('GET', ctx.lemon.client.contestPath(p.name));
    return {
      name: r.name,
      title: r.title,
      tasks: r.tasks.map((t) => ({ name: t.sourceFileName, title: t.problemTitle })),
      downZip: r.downZip || null,
    };
  });

  const checkLemonLink = async (c, next) => {
    const name = next.lemon?.contest;
    if (!name || name === c?.lemon?.contest) return;
    const remote = await lemonCall('GET', ctx.lemon.client.contestPath(name));
    if (remote?.archived && lastEnd(next, data.users) > Date.now()) fail(409, `LemonServer 比赛“${name}”已存档，只能关联到已结束的比赛`);
  };

  // ------------------------------------------------------------------ groups

  const groupsJson = () => data.groups.map((g) => ({
    id: g.id, name: g.name, users: data.users.filter((u) => (u.groups || []).includes(g.id)).length,
  }));

  const validGroupName = (name, self) => {
    name = String(name || '').trim();
    if (!name || name.length > 40) fail(400, '分组名无效');
    if (data.groups.some((g) => g !== self && sameName(g.name, name))) fail(409, '分组已存在');
    return name;
  };

  route('GET', '/api/admin/groups', () => groupsJson());

  route('POST', '/api/admin/groups', async (req) => {
    const body = await readJson(req);
    const g = { id: ctx.newId('group'), name: validGroupName(body.name) };
    data.groups.push(g);
    ctx.store.save();
    return g;
  });

  route('PUT', '/api/admin/groups/:id', async (req, res, p) => {
    const g = data.groups.find((x) => x.id === Number(p.id)) || fail(404, '分组不存在');
    const body = await readJson(req);
    g.name = validGroupName(body.name, g);
    ctx.store.save();
    return g;
  });

  route('DELETE', '/api/admin/groups/:id', (req, res, p) => {
    const id = Number(p.id);
    if (!data.groups.some((g) => g.id === id)) fail(404, '分组不存在');
    data.groups = data.groups.filter((g) => g.id !== id);
    for (const u of data.users) u.groups = (u.groups || []).filter((x) => x !== id);
    for (const c of data.contests) c.groups = (c.groups || []).filter((x) => x !== id);
    ctx.store.save();
    return { ok: true };
  });

  // ------------------------------------------------------------------ users

  const userJson = (u) => ({ id: u.id, username: u.username, realName: u.realName, groups: u.groups || [], createdAt: u.createdAt });

  route('GET', '/api/admin/users', () =>
    data.users.filter((u) => u.role !== 'admin').sort((a, b) => collator.compare(a.username, b.username)).map(userJson));

  // Lines of "username,password[,real name[,group;group]]" (CSV with quotes, or tab separated), optionally
  // with a header row naming the columns, as in the exported files. An empty password keeps the password
  // of an existing user; new users need one.
  route('POST', '/api/admin/users/import', async (req) => {
    const body = await readJson(req, 16 << 20);
    const overwrite = body.mode === 'overwrite';
    const extraGroups = body.groups ? groupIds(body.groups) : [];
    const errors = [];
    const rows = [];
    const seen = new Set();
    for (const r of parseUserRows(body.text)) {
      const err = (m) => errors.push({ line: r.line, message: m });
      if (!isValidName(r.username)) { err('用户名无效'); continue; }
      const existing = data.users.find((u) => sameName(u.username, r.username));
      if (!r.password && !existing) { err('密码为空（新用户须填写密码）'); continue; }
      if (seen.has(r.username.toLowerCase())) { err('用户名重复'); continue; }
      seen.add(r.username.toLowerCase());
      rows.push({ ...r, realName: r.realName || r.username });
    }
    if (errors.length) return { added: 0, updated: 0, skipped: 0, errors };

    let added = 0, updated = 0, skipped = 0;
    for (const r of rows) {
      const gids = [...extraGroups];
      for (const name of r.groups) {
        let g = data.groups.find((x) => sameName(x.name, name));
        if (!g) {
          g = { id: ctx.newId('group'), name };
          data.groups.push(g);
        }
        if (!gids.includes(g.id)) gids.push(g.id);
      }
      const existing = data.users.find((u) => sameName(u.username, r.username));
      if (existing?.role === 'admin') {
        errors.push({ line: 0, message: `${r.username}：与管理员账号冲突` });
        continue;
      }
      if (existing && !overwrite) {
        skipped++;
        continue;
      }
      if (existing) {
        existing.realName = r.realName;
        existing.groups = [...new Set([...(existing.groups || []), ...gids])];
        if (r.password) {
          existing.passwordHash = hashPassword(r.password);
          ctx.dropUserSessions(existing.id);
        }
        updated++;
      } else {
        data.users.push({ id: ctx.newId('user'), username: r.username, realName: r.realName, role: 'user', groups: gids, passwordHash: hashPassword(r.password), createdAt: Date.now() });
        added++;
      }
    }
    ctx.store.save();
    ctx.log(`imported users: ${added} added, ${updated} updated, ${skipped} skipped`);
    return { added, updated, skipped, errors };
  });

  route('PUT', '/api/admin/users/:id', async (req, res, p) => {
    const u = getUser(p.id);
    const body = await readJson(req);
    if ('realName' in body) u.realName = String(body.realName || '').trim() || u.username;
    if ('groups' in body) u.groups = groupIds(body.groups);
    if ('password' in body) {
      const pw = String(body.password ?? '');
      if (!pw) fail(400, '密码为空');
      u.passwordHash = hashPassword(pw);
      ctx.dropUserSessions(u.id);
    }
    ctx.store.save();
    return userJson(u);
  });

  route('POST', '/api/admin/users/batch', async (req) => {
    const body = await readJson(req);
    const users = (body.ids || []).map(getUser);
    const gids = body.groups ? groupIds(body.groups) : [];
    for (const u of users) {
      if (body.action === 'addGroups') u.groups = [...new Set([...(u.groups || []), ...gids])];
      else if (body.action === 'removeGroups') u.groups = (u.groups || []).filter((g) => !gids.includes(g));
      else if (body.action === 'setGroups') u.groups = gids;
      else if (body.action === 'delete') {
        data.users = data.users.filter((x) => x !== u);
        ctx.dropUserSessions(u.id);
      } else fail(400, '未知操作');
    }
    ctx.store.save();
    return { ok: true, count: users.length };
  });

  route('GET', '/api/admin/users/export.csv', (req, res) => {
    const result = exportUsers(data, req.query);
    sendBuffer(res, Buffer.from(result.body, 'utf8'), result);
  });
  route('GET', '/api/admin/users/export', (req, res) => {
    const result = exportUsers(data, req.query);
    sendBuffer(res, Buffer.from(result.body, 'utf8'), result);
  });

  // ------------------------------------------------------------------ contests

  setupContestPresets(route, ctx, groupIds);
  setupContestTags(route, ctx);

  const contestJson = (c) => ({
    id: c.id,
    name: c.name,
    title: c.title,
    startTime: c.startTime,
    endTime: c.endTime,
    lastEndTime: lastEnd(c, data.users),
    earlyMinutes: c.earlyMinutes,
    ...materialTiming(c),
    problems: c.problems,
    groups: c.groups,
    tags: c.tags || [],
    subFolder: !!c.subFolder,
    folderFormat: c.folderFormat ?? LEGACY_FOLDER_FORMAT,
    strict: c.strict !== false,
    downZip: c.downZip,
    downZipPassword: c.downZipPassword || '',
    lemon: c.lemon,
    phase: contestPhase(c),
    over: lastEnd(c, data.users) <= Date.now(), // every contestant's time is up
    syncing: ctx.lemon.syncing(c),
    resultsOnly: !!data.lemonState[c.id]?.resultsOnly,
    results: resultsSummary(data.contestResults[c.id]),
    hasSubmissions: hasSubmissions(c),
    lemonLink: c.lemon?.contest && ctx.lemon.client.configured() ? ctx.lemon.client.resultsLink(c.lemon.contest) : null,
  });

  const foldersOf = (c) => {
    const folders = contestFolders(data, c);
    if (folders.changed) ctx.store.save(); // newly given numbers
    return folders;
  };

  const applyContest = (c, body, isNew) => {
    const next = { ...c };
    if (isNew || 'name' in body) {
      const name = String(body.name ?? '').trim();
      if (!contestNameValid(name)) fail(400, '比赛名无效（将作为文件夹名）');
      if (data.contests.some((x) => x.id !== c.id && sameName(x.name, name))) fail(409, '比赛名已存在');
      next.name = name;
      next.id = name;
    }
    if (isNew || 'title' in body) next.title = String(body.title ?? '').trim() || next.name;
    if (isNew || 'startTime' in body || 'endTime' in body) {
      const s = toMs(body.startTime ?? c.startTime);
      const e = toMs(body.endTime ?? c.endTime);
      if (!Number.isFinite(s) || !Number.isFinite(e)) fail(400, '请设置开始和结束时间');
      if (e <= s) fail(400, '结束时间须晚于开始时间');
      // Past contests can be recorded and corrected. One that is still to come cannot start in the past,
      // and a running one cannot be ended by setting its end into the past.
      const now = Date.now(), minute = Math.floor(now / 60000) * 60000;
      const running = !isNew && now >= c.startTime && now < lastEnd(c, data.users);
      if (e > now && (isNew || s !== c.startTime) && s < minute) fail(400, '开始时间不能早于当前时间');
      if (running && e !== c.endTime && e < minute) fail(400, '结束时间不能早于当前时间');
      next.startTime = s;
      next.endTime = e;
    }
    if (isNew || 'earlyMinutes' in body) {
      const m = earlyEntryMinutes(body.earlyMinutes);
      next.earlyMinutes = m;
    }
    for (const [key, label, fallback] of [
      ['downZipReleaseMinutes', 'down.zip 公开时间', next.earlyMinutes ?? 30],
      ['passwordReleaseMinutes', '密码公布时间', 0],
    ]) {
      if (!isNew && !(key in body)) continue;
      const value = body[key] === undefined || body[key] === '' ? fallback : body[key];
      if (typeof value !== 'number' && typeof value !== 'string') fail(400, `${label}须为开赛前的非负整数分钟数`);
      const minutes = Number(value);
      if (!Number.isInteger(minutes) || minutes < 0 || minutes > 7 * 1440) fail(400, `${label}须为 0–10080 分钟`);
      next[key] = minutes;
    }
    const timing = materialTiming(next);
    if ((next.earlyMinutes ?? 30) < timing.downZipReleaseMinutes || timing.downZipReleaseMinutes < timing.passwordReleaseMinutes)
      fail(400, '公开顺序须满足：提前进入 ≥ down.zip 公开 ≥ 密码公布（均为开赛前分钟数）');
    if (isNew || 'problems' in body) next.problems = problemList(body.problems);
    if (isNew || 'groups' in body) next.groups = groupIds(body.groups || []);
    if (isNew || 'tags' in body) next.tags = tagIds(data, body.tags ?? []);
    if (isNew || 'subFolder' in body) {
      next.subFolder = !!body.subFolder;
    }
    // More contestants (other groups) also need enough digits for their numbers.
    if (isNew || 'folderFormat' in body || 'groups' in body) {
      const format = 'folderFormat' in body ? body.folderFormat : next.folderFormat ?? (isNew ? DEFAULT_FOLDER_FORMAT : LEGACY_FOLDER_FORMAT);
      next.folderFormat = checkFolderFormat(data, c, format, next.groups);
    }
    if (isNew || 'strict' in body) {
      if ('strict' in body && typeof body.strict !== 'boolean') fail(400, '严格模式须为布尔值');
      next.strict = body.strict !== false;
    }
    if (isNew || 'downZipPassword' in body) next.downZipPassword = String(body.downZipPassword ?? '').slice(0, 200);
    if (isNew || 'lemon' in body) {
      const l = body.lemon || {};
      const lc = String(l.contest ?? '').trim();
      if (lc && !isValidName(lc, 128)) fail(400, 'LemonServer 比赛名无效');
      if (lc && lc !== c.lemon?.contest && !ctx.lemon.client.configured()) fail(400, '请先在设置中接入 LemonServer');
      let interval = l.interval === undefined || l.interval === null || l.interval === '' ? null : Number(l.interval);
      if (interval !== null && (!Number.isInteger(interval) || interval < 0 || interval > 1440)) fail(400, '评测周期应为 0–1440 分钟');
      next.lemon = { contest: lc, interval };
    }
    return next;
  };

  const afterChange = (c, old, renames = new Map()) => {
    if ((old?.lemon?.contest || '') !== (c.lemon?.contest || '')) {
      delete data.contestResults[c.id]; // they came from the previous link
      if (c.lemon?.contest) ctx.lemon.relink(c);
      else {
        delete data.lemonState[c.id]; delete data.lemonPending[c.id];
        Object.assign(ctx.lemon.rt(c), { remote: null, pending: false, needTasks: false });
      }
    } else if (ctx.lemon.syncing(c)) {
      if (old.subFolder !== c.subFolder || JSON.stringify(old.problems) !== JSON.stringify(c.problems))
        ctx.lemon.rt(c).needTasks = true;
    }
    if ((renames.size || old?.subFolder !== c.subFolder) && ctx.lemon.syncing(c)) {
      ctx.lemon.rt(c).remote = null;
      ctx.lemon.flushUploads(c).then(() => {
        if (c.lemon.interval === 0) { ctx.lemon.rt(c).pending = true; ctx.lemon.kick(c); }
      });
    }
    if (!old || old.endTime !== c.endTime) ctx.lemon.timesChanged(c);
    if (old && (old.folderFormat ?? LEGACY_FOLDER_FORMAT) !== c.folderFormat) {
      foldersOf(c); // store the numbers right away
      ctx.lemon.foldersChanged(c);
    }
  };

  // ?page=1&pageSize=20, ordered by sortContests(); ?ids=1 returns the IDs of every match (select all)
  route('GET', '/api/admin/contests', (req) => {
    const found = sortContests(searchContests(data.contests, data, req.query));
    if (req.query.get('ids') === '1') return { ids: found.map(c => c.id) };
    const { items, ...pageInfo } = paginate(req, found);
    const contests = items.map((c) => ({
      ...contestJson(c),
      submissions: Object.values(data.submissions[c.id] || {}).reduce((n, s) => n + Object.keys(s).length, 0),
    }));
    return { ...pageInfo, contests };
  });

  route('POST', '/api/admin/contests', async (req) => {
    const body = await readJson(req);
    const c = applyContest({ id: 0 }, body, true);
    await checkLemonLink(null, c);
    if (ctx.contest(c.name)) fail(409, '比赛名已存在');
    c.id = c.name;
    c.downZip = null;
    c.createdAt = Date.now();
    data.contests.push(c);
    ctx.store.save();
    afterChange(c, null);
    ctx.log('contest created:', c.name);
    return contestJson(c);
  });

  route('GET', '/api/admin/contests/:id', (req, res, p) => contestJson(getContest(p.id)));

  route('PUT', '/api/admin/contests/:id', async (req, res, p) => {
    const c = getContest(p.id);
    const body = await readJson(req);
    if (body.lemon?.contest && String(body.lemon.contest).trim() !== c.lemon?.contest) {
      await checkLemonLink(c, applyContest(c, body, false));
      if (ctx.contest(p.id) !== c) fail(409, '比赛已变化，请刷新重试');
    }
    const old = structuredClone(c);
    const renames = commitContestEdit(ctx, c, applyContest(c, body, false), body.problems, body.preserveSubmittedProblems === true);
    afterChange(c, old, renames);
    return contestJson(c);
  });

  route('DELETE', '/api/admin/contests/:id', (req, res, p) => {
    const c = getContest(p.id);
    data.contests = data.contests.filter((x) => x !== c);
    delete data.submissions[c.id];
    delete data.participants[c.id];
    delete data.finished[c.id];
    delete data.lemonState[c.id];
    delete data.lemonPending[c.id];
    delete data.contestResults[c.id];
    fs.rmSync(path.dirname(ctx.downZipFile(c)), { recursive: true, force: true });
    if (req.query.get('deleteFiles') === '1') fs.rmSync(ctx.contestDir(c), { recursive: true, force: true });
    ctx.store.save();
    ctx.log('contest deleted:', c.name);
    return { ok: true };
  });

  route('PUT', '/api/admin/contests/:id/downzip', async (req, res, p) => {
    const c = getContest(p.id);
    const name = String(req.query.get('name') || 'down.zip').split(/[\\/]/).pop() || 'down.zip';
    const size = await receiveFile(req, ctx.downZipFile(c), MAX_UPLOAD);
    c.downZip = { name, size, uploadedAt: Date.now() };
    ctx.store.save();
    return contestJson(c);
  });

  route('POST', '/api/admin/contests/:id/downzip/from-lemon', async (req, res, p) => {
    const c = getContest(p.id);
    const body = await readJson(req);
    const name = String(body.contest || c.lemon?.contest || '');
    if (!name) fail(400, '未关联 LemonServer 比赛');
    const zip = await lemonCall('GET', ctx.lemon.client.contestPath(name) + '/down-zip', { timeout: 300000 });
    fs.mkdirSync(path.dirname(ctx.downZipFile(c)), { recursive: true });
    fs.writeFileSync(ctx.downZipFile(c), zip);
    c.downZip = { name: 'down.zip', size: zip.length, uploadedAt: Date.now() };
    ctx.store.save();
    return contestJson(c);
  });

  route('GET', '/api/admin/contests/:id/downzip', (req, res, p) => {
    const c = getContest(p.id);
    if (!c.downZip) fail(404, '没有试题包');
    sendFile(res, ctx.downZipFile(c), { name: c.downZip.name, mime: 'application/zip' });
  });

  // ZIP of <contestant>/<problem>.cpp for a contest that is over
  route('POST', '/api/admin/contests/:id/code', async (req, res, p) => {
    const zip = await readBody(req, 64 << 20);
    return importCode(ctx, getContest(p.id), zip);
  });

  // Reads the results of the linked LemonServer contest into CodeHub (read-only on LemonServer)
  route('POST', '/api/admin/contests/:id/results', (req, res, p) => fetchResults(ctx, getContest(p.id)));

  // ?contest=A&contest=B: the stored results of several contests, in the order they took place;
  // &group=3 counts only the members of that group
  route('GET', '/api/admin/statistics', req => {
    const ids = [...new Set(req.query.getAll('contest'))];
    if (!ids.length || ids.length > 500) fail(400, '请选择 1–500 场比赛');
    const group = req.query.get('group') ? Number(req.query.get('group')) : null;
    if (group !== null && !data.groups.some(g => g.id === group)) fail(404, '分组不存在');
    return contestStatistics(ctx, [...new Set(ids.map(getContest))].sort((a, b) => a.startTime - b.startTime || collator.compare(a.name, b.name)), group);
  });

  route('DELETE', '/api/admin/contests/:id/downzip', (req, res, p) => {
    const c = getContest(p.id);
    fs.rmSync(ctx.downZipFile(c), { force: true });
    c.downZip = null;
    ctx.store.save();
    return contestJson(c);
  });

  // Submissions overview: code size per cell and, when linked, the result on LemonServer: read live while
  // the contest syncs, afterwards from the results stored by "获取成绩".
  route('GET', '/api/admin/contests/:id/board', async (req, res, p) => {
    const c = getContest(p.id);
    const subs = data.submissions[c.id] || {};
    const lemon = await ctx.lemon.status(c);
    const live = lemon.syncing ? ctx.lemon.rt(c).remote : null;
    const stored = lemon.linked && !lemon.syncing ? data.contestResults[c.id] : null;
    const remoteMap = new Map((live?.contestants || []).map((x) => [x.name, x]));
    const taskIndex = new Map((live?.tasks || []).map((t, i) => [t.sourceFileName, i]));
    const pending = lemon.syncing ? ctx.lemon.pendingOf(c) : {};
    const folders = foldersOf(c);
    // results are where the folder is on LemonServer, also while a renamed one is still being uploaded
    const uploaded = lemon.syncing ? ctx.lemon.remoteFolders(c) : {};
    const users = data.users.filter((u) => u.role !== 'admin' && (allowedFor(c, u) || subs[u.id] || stored?.users[u.id]));
    users.sort((a, b) => collator.compare(a.username, b.username));
    const rows = users.map((u) => {
      const folder = folders.names.get(String(u.id)) ?? null;
      const ct = live ? remoteMap.get(uploaded[u.id] ?? folder ?? u.username) : null, result = stored?.users[u.id];
      const cells = {};
      let total = result ? result.total : null;
      for (const pr of c.problems) {
        const s = subs[u.id]?.[pr.name];
        if (stored) {
          const r = result?.scores[pr.name];
          if (s || r) cells[pr.name] = { ...s, synced: null, judged: !!r, score: r ? r.score : null, compileState: r ? r.compileState : null };
          continue;
        }
        if (!s) continue;
        const idx = taskIndex.get(pr.name);
        const t = live && ct && idx !== undefined ? ct.tasks[idx] : null;
        const judged = !!t?.judged && t.score >= 0;
        if (judged) total = (total ?? 0) + t.score;
        cells[pr.name] = {
          ...s,
          synced: lemon.syncing ? !pending[u.id + '|' + pr.name] : null,
          judged: live ? !!t?.judged : null,
          score: judged ? t.score : null,
          compileState: judged ? t.compileState ?? 0 : null,
        };
      }
      return { id: u.id, username: u.username, realName: u.realName, groups: u.groups || [], cells, total, finishedAt: data.finished[c.id]?.[u.id] ?? null,
        joinedAt: joinedAt(data, c, u.id), folder, folderError: folders.errors.get(String(u.id)) ?? null,
        extraMinutes: extraMinutes(c, u.id), endTime: contestantEnd(c, u.id),
        canExtend: allowedFor(c, u) && !data.finished[c.id]?.[u.id] && Date.now() < contestantEnd(c, u.id) };
    });
    return {
      contest: contestJson(c),
      serverTime: Date.now(),
      rows,
      groups: groupsJson(),
      lemon: { ...lemon, results: stored ? { ...resultsSummary(stored), unmatchedNames: stored.unmatched.slice(0, 50) } : null },
      scored: !!(live || stored),
      fullScores: stored ? stored.fullScores : Object.fromEntries((live?.tasks || []).map((t) => [t.sourceFileName, t.totalScore])),
      missingTasks: live ? c.problems.filter((pr) => !taskIndex.has(pr.name)).map((pr) => pr.name) : stored ? c.problems.filter(pr => !(pr.name in stored.fullScores)).map(pr => pr.name) : [],
    };
  });

  // Extra time: `minutes` is the contestant's total extra time (it replaces the previous value, so it
  // can also be reduced). A reduced deadline must still be in the future. All or none are changed.
  const setExtraTime = (c, users, minutes) => {
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 10080) fail(400, '延时须为 0–10080 的整数分钟');
    const now = Date.now(), changed = [];
    for (const user of users) {
      if (user.role === 'admin' || !allowedFor(c, user)) fail(400, `${user.username} 不能参加该比赛`);
      if (data.finished[c.id]?.[user.id] || now >= contestantEnd(c, user.id)) fail(409, `${user.username} 已结束比赛，不能再修改延时`);
      if (minutes === extraMinutes(c, user.id)) continue;
      if (minutes < extraMinutes(c, user.id) && c.endTime + minutes * 60000 <= now)
        fail(400, `${user.username} 缩短后的结束时间须晚于当前时间`);
      changed.push(user);
    }
    if (changed.length) {
      const previous = c.extraMinutes, oldState = data.lemonState[c.id] ? structuredClone(data.lemonState[c.id]) : undefined;
      c.extraMinutes = { ...(previous || {}) };
      for (const user of changed) {
        if (minutes) c.extraMinutes[user.id] = minutes; else delete c.extraMinutes[user.id];
      }
      ctx.lemon.timesChanged(c);
      try { ctx.store.flush(); }
      catch (error) {
        if (previous === undefined) delete c.extraMinutes; else c.extraMinutes = previous;
        if (oldState === undefined) delete data.lemonState[c.id]; else data.lemonState[c.id] = oldState;
        throw error;
      }
      ctx.log('contest extra time:', c.name, changed.map((u) => u.username).join(','), minutes, 'minutes');
    }
    return users.map((user) => ({ id: user.id, minutes: extraMinutes(c, user.id), endTime: contestantEnd(c, user.id) }));
  };

  route('PUT', '/api/admin/contests/:id/extensions/:uid', async (req, res, p) => {
    const c = getContest(p.id), user = getUser(p.uid), body = await readJson(req);
    const [{ minutes, endTime }] = setExtraTime(c, [user], body.minutes);
    return { minutes, endTime };
  });

  // {ids: [user id, ...], minutes}
  route('POST', '/api/admin/contests/:id/extensions', async (req, res, p) => {
    const c = getContest(p.id), body = await readJson(req);
    if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 10000) fail(400, '请选择选手');
    const users = [...new Set(body.ids.map(Number))].map(getUser);
    return { users: setExtraTime(c, users, body.minutes) };
  });

  // Undo a contestant's early finish (e.g. a click by mistake): they can submit again.

  route('DELETE', '/api/admin/contests/:id/finished/:uid', (req, res, p) => {
    const c = getContest(p.id);
    const u = getUser(p.uid);
    if (data.finished[c.id]?.[u.id]) {
      delete data.finished[c.id][u.id];
      ctx.store.save();
      ctx.log('early finish undone:', c.name, u.username);
    }
    return { ok: true };
  });

  route('GET', '/api/admin/contests/:id/source/:uid/:problem', (req, res, p) => {
    const c = getContest(p.id);
    const u = getUser(p.uid);
    const s = data.submissions[c.id]?.[u.id]?.[p.problem] || fail(404, '尚未提交');
    const file = ctx.submissionFile(c, u.username, p.problem);
    if (!fs.existsSync(file)) fail(404, '文件不存在');
    return { ...s, code: fs.readFileSync(file, 'utf8') };
  });

  // Contestant folders are named by the contest's folder name format (the local copy uses accounts).
  route('GET', '/api/admin/contests/:id/archive.zip', (req, res, p) => {
    const c = getContest(p.id);
    const { names, errors } = foldersOf(c);
    if (errors.size) fail(409, `${errors.size} 名选手无法生成文件夹名：${[...errors.values()][0]}，请在比赛设置中修改文件夹名格式`);
    const entries = [...names.values()].map((folder) => ({ name: `${c.name}/${folder}/`, data: Buffer.alloc(0) }));
    for (const [uid, probs] of Object.entries(data.submissions[c.id] || {})) {
      const u = ctx.user(uid), folder = names.get(uid);
      if (!u || !folder) continue;
      for (const [prob, s] of Object.entries(probs)) {
        const file = ctx.submissionFile(c, u.username, prob);
        if (fs.existsSync(file))
          entries.push({ name: `${c.name}/${ctx.submissionRelPath(c, folder, prob)}`, data: fs.readFileSync(file), mtime: new Date(s.time) });
      }
    }
    sendBuffer(res, createZip(entries), { name: `${c.name}.zip`, mime: 'application/zip' });
  });

  // Which folder (and number) belongs to which account, e.g. to read results of anonymous folders.
  route('GET', '/api/admin/contests/:id/folders.csv', (req, res, p) => {
    const c = getContest(p.id);
    const { names, errors } = foldersOf(c);
    const groupNames = (u) => (u.groups || []).map((id) => data.groups.find((g) => g.id === id)?.name).filter(Boolean).join(';');
    const rows = folderParticipants(data, c).map((u) => [names.get(String(u.id)) ?? '', u.username, u.realName, groupNames(u),
      c.folderNumbers?.[u.id] ?? '', ...(errors.size ? [errors.get(String(u.id)) ?? ''] : [])])
      .sort((a, b) => !a[0] - !b[0] || collator.compare(a[0], b[0]));
    const header = ['文件夹', '用户名', '姓名', '分组', '编号', ...(errors.size ? ['说明'] : [])];
    sendBuffer(res, Buffer.from(tableText([header, ...rows]), 'utf8'), { name: `${c.name}-文件夹对照.csv`, mime: 'text/csv; charset=utf-8' });
  });

  // {format, groups, contest}: example names and whether the numbers suffice, while the format is typed
  route('POST', '/api/admin/folder-format/preview', async (req) => {
    const body = await readJson(req);
    const c = body.contest ? getContest(body.contest) : { id: null };
    const groups = Array.isArray(body.groups) ? body.groups.map(Number).filter((id) => data.groups.some((g) => g.id === id)) : c.groups || [];
    return previewFolders(data, c, body.format, groups);
  });

  route('POST', '/api/admin/contests/:id/lemon/judge', (req, res, p) => {
    const c = getContest(p.id);
    if (!ctx.lemon.linked(c)) fail(400, '未关联 LemonServer 比赛');
    if (!ctx.lemon.syncing(c)) fail(409, '比赛已结束，不再评测；可以获取成绩');
    if (ctx.lemon.rt(c).busy) fail(409, '上一次任务尚未完成');
    ctx.lemon.runTask(c, 'manual');
    return { ok: true };
  });

  route('POST', '/api/admin/contests/:id/lemon/resync', async (req, res, p) => {
    const c = getContest(p.id);
    if (!ctx.lemon.linked(c)) fail(400, '未关联 LemonServer 比赛');
    if (!ctx.lemon.syncing(c)) fail(409, '比赛已结束，不再上传代码');
    ctx.lemon.markAllPending(c);
    ctx.lemon.rt(c).needTasks = true;
    try {
      await ctx.lemon.ensureTasks(c);
    } catch (e) { fail(502, e.message); }
    const ok = await ctx.lemon.flushUploads(c);
    if (!ok) fail(502, '上传失败：' + (ctx.lemon.rt(c).uploadError || ''));
    return { ok: true };
  });
}
