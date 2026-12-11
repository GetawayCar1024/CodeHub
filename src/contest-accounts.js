import { allowedFor } from './contest-time.js';
import { contestFolders } from './folder-names.js';
import { joinedAt } from './participation.js';

export const accountKey = name => String(name || '').normalize('NFC').toLowerCase();

// A restored contest can have account-, real-name- or numbered folders. Never guess between
// two eligible people. A submitted participant can still have a result after changing groups.
export function contestAccounts(data, contest, includeFormer = false) {
  const users = data.users.filter(u => u.role !== 'admin' && (allowedFor(contest, u) || (includeFormer && joinedAt(data, contest, u.id))));
  const { names } = contestFolders(data, { ...contest });
  const remote = data.lemonState[contest.id]?.remoteFolders || {};
  const aliases = new Map();
  for (const user of users) {
    for (const name of [user.username, user.realName, names.get(String(user.id)), remote[user.id]]) {
      if (!name) continue;
      const key = accountKey(name);
      if (!aliases.has(key)) aliases.set(key, user);
      else if (aliases.get(key) !== user) aliases.set(key, null);
    }
  }
  return { users, find: name => aliases.get(accountKey(name)) };
}

// Recorded remote folders belong to specific accounts even when real names collide.
export function matchResults(data, contest, people) {
  const { users, find } = contestAccounts(data, contest, true);
  const state = data.lemonState[contest.id] || {}, saved = state.remoteFolders || {}, owners = new Map();
  for (const u of users) if (saved[u.id]) {
    const key = accountKey(saved[u.id]);
    owners.set(key, owners.has(key) ? null : u);
  }
  const conflicts = new Set(state.conflicts || []), candidates = new Map(), matched = new Map();
  for (const p of people) {
    const key = accountKey(p.name), user = owners.has(key) ? owners.get(key) : find(p.name);
    if (!user || conflicts.has(user.username)) continue;
    if (!candidates.has(user)) candidates.set(user, []);
    candidates.get(user).push(p);
  }
  for (const [u, entries] of candidates) {
    const exact = entries.filter(p => owners.get(accountKey(p.name)) === u);
    const known = exact.length ? exact : entries;
    if (known.length === 1) matched.set(u, known[0]);
  }
  return matched;
}
