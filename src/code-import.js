import fs from 'node:fs';
import path from 'node:path';
import { fail } from './http.js';
import { zipEntries } from './zip.js';
import { lastEnd } from './contest-time.js';
import { accountKey, contestAccounts } from './contest-accounts.js';
import { isValidName, isValidProblemName } from './util.js';

// Code collected elsewhere (e.g. from LemonServer) for a contest that is over. Only stored here:
// nothing is uploaded or judged, and different existing code is never replaced.
export function importCode(ctx, c, zip) {
  const now = Date.now(), rt = ctx.lemon.rt(c);
  if (lastEnd(c, ctx.data.users) > now) fail(409, '所有选手结束比赛后才能导入代码');
  if (rt.busy || rt.uploads || rt.tasksUpdating) fail(409, '请等待当前同步或评测完成后再导入');
  const entries = zipEntries(zip).filter(e => !e.name.split('/').some(part => part.startsWith('.') || part === '__MACOSX'));
  const accounts = contestAccounts(ctx.data, c), folders = new Map(), problems = new Map(c.problems.map(p => [accountKey(p.name), p.name]));
  const errors = [], files = [], destinations = new Map(), parents = new Set();
  let skipped = 0, ignored = 0, failedFiles = 0;
  const identify = folder => {
    if (!folders.has(folder)) {
      const user = accounts.find(folder.split('/').at(-1));
      folders.set(folder, user);
      if (!user) errors.push({ path: folder, message: user === null ? '姓名或文件夹对应多名选手' : '未匹配到允许分组中的选手' });
    }
    return folders.get(folder);
  };
  for (const e of entries) {
    const parts = e.name.replace(/\/$/, '').split('/');
    for (let i = 1; i < parts.length; i++) parents.add(parts.slice(0, i).join('/'));
    if (e.name.endsWith('/')) continue;
    const filename = parts.pop();
    if (!/\.cpp$/i.test(filename)) {
      ignored++;
      if (parts.length && (parts.length > 1 || ![c.name, 'source'].includes(parts[0]))) {
        if (parts.length > 1 && problems.has(accountKey(parts.at(-1)))) parts.pop();
        identify(parts.join('/'));
      }
      continue;
    }
    const base = accountKey(filename.slice(0, -4));
    if (parts.length >= 2 && accountKey(parts.at(-1)) === base && (!accounts.find(parts.at(-1)) || accounts.find(parts.at(-2)))) parts.pop();
    const folder = parts.join('/'), user = folder && identify(folder);
    if (!user) { failedFiles++; if (!folder) errors.push({ path: e.name, message: '缺少选手目录' }); continue; }
    const problem = problems.get(base), key = `${user.id}/${problem}`;
    const message = !problem || !isValidProblemName(problem) ? '题目不存在'
      : !e.size || e.size > ctx.data.settings.maxCodeKiB * 1024 ? '代码为空或超过大小限制' : null;
    if (message) { failedFiles++; errors.push({ path: e.name, message }); continue; }
    destinations.set(key, (destinations.get(key) || 0) + 1);
    files.push({ user, problem, entry: e, key });
  }
  // Exported ZIPs also contain folders of contestants who entered without submitting.
  for (const e of entries) if (e.name.endsWith('/')) {
    const folder = e.name.slice(0, -1);
    if (!parents.has(folder) && folder !== c.name) identify(folder);
  }
  if (!folders.size && !failedFiles) fail(400, '没有找到选手目录或 .cpp 代码');
  const matched = new Set([...folders.values()].filter(Boolean));
  const failed = [...folders.values()].filter(u => !u).length;
  if (!matched.size) return { matched: 0, failed, imported: 0, skipped, failedFiles, ignored, errors };
  const oldSubs = ctx.data.submissions[c.id], oldPeople = ctx.data.participants[c.id];
  const subs = { ...oldSubs }, people = { ...oldPeople };
  const madeDirs = [], madeFiles = [], root = ctx.storageRoot();
  const directory = dir => {
    if (!fs.existsSync(dir)) { fs.mkdirSync(dir); madeDirs.push(dir); }
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) fail(409, '本地目标目录不是普通文件夹');
  };
  let imported = 0;
  try {
    if (!isValidName(c.name)) fail(409, '本地比赛目录名无效');
    fs.mkdirSync(root, { recursive: true });
    directory(ctx.contestDir(c));
    for (const user of matched) {
      if (!isValidName(user.username)) fail(409, '本地账号目录名无效');
      directory(path.join(ctx.contestDir(c), user.username));
      people[user.id] ??= c.endTime;
    }
    for (const { user, problem, entry, key } of files) {
      if (destinations.get(key) > 1) {
        failedFiles++; errors.push({ path: entry.name, message: '同一选手和题目的代码重复，未导入' }); continue;
      }
      const bytes = entry.read();
      const file = ctx.submissionFile(c, user.username, problem);
      if (c.subFolder) directory(path.dirname(file));
      const st = fs.lstatSync(file, { throwIfNoEntry: false });
      const old = Object.hasOwn(subs[user.id] || {}, problem) && subs[user.id][problem];
      if ((st && (!st.isFile() || st.isSymbolicLink() || st.size !== bytes.length || !fs.readFileSync(file).equals(bytes))) ||
          (!st && old && old.size !== bytes.length)) {
        errors.push({ path: entry.name, message: '已有不同代码或记录，未覆盖' }); failedFiles++; continue;
      }
      if (!st) {
        const fd = fs.openSync(file, 'wx'); madeFiles.push(file);
        try { fs.writeFileSync(fd, bytes); } finally { fs.closeSync(fd); }
      }
      if (st && old) { skipped++; continue; }
      if (!old) {
        const time = entry.mtime >= c.startTime && entry.mtime <= c.endTime ? entry.mtime : c.endTime;
        subs[user.id] = { ...subs[user.id], [problem]: { time, size: bytes.length, lang: 'C++', count: 1, importedAt: now } };
        if (!oldPeople?.[user.id]) people[user.id] = Math.min(people[user.id], time);
      }
      imported++;
    }
    ctx.data.submissions[c.id] = subs; ctx.data.participants[c.id] = people;
    ctx.store.flush();
  } catch (error) {
    if (oldSubs === undefined) delete ctx.data.submissions[c.id]; else ctx.data.submissions[c.id] = oldSubs;
    if (oldPeople === undefined) delete ctx.data.participants[c.id]; else ctx.data.participants[c.id] = oldPeople;
    for (const file of madeFiles.reverse()) fs.unlinkSync(file);
    for (const dir of madeDirs.reverse()) fs.rmdirSync(dir);
    throw error;
  }
  return { matched: matched.size, failed, imported, skipped, failedFiles, ignored, errors };
}
