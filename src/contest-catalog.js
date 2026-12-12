import { randomUUID } from 'node:crypto';
import { fail, readJson } from './http.js';

const fold = text => String(text ?? '').normalize('NFKC').toLowerCase();

export function tagIds(data, ids) {
  if (!Array.isArray(ids) || ids.some(id => !data.contestTags.some(tag => tag.id === id))) fail(400, '比赛标签不存在，请刷新后重试');
  return [...new Set(ids)];
}

// Tags live on contests and presets; a failed write restores all of them.
function commitTags(ctx, apply) {
  const { data } = ctx;
  const tags = data.contestTags, contests = data.contests.map(c => c.tags), presets = data.contestPresets.map(p => p.config.tags);
  try { apply(); ctx.store.flush(); } catch (error) {
    data.contestTags = tags;
    data.contests.forEach((c, i) => { if (contests[i] === undefined) delete c.tags; else c.tags = contests[i]; });
    data.contestPresets.forEach((p, i) => { if (presets[i] === undefined) delete p.config.tags; else p.config.tags = presets[i]; });
    throw error;
  }
}

export function setupContestTags(route, ctx) {
  const base = '/api/admin/contest-tags', { data } = ctx;
  const tagJson = tag => ({ ...tag, contests: data.contests.filter(c => c.tags?.includes(tag.id)).length });
  const validName = (body, id) => {
    const name = typeof body.name === 'string' ? body.name.trim().normalize('NFC') : '';
    if (!name || name.length > 40 || /[\x00-\x1f\x7f]/.test(name)) fail(400, '标签名须为 1–40 个字符');
    if (data.contestTags.some(t => t.id !== id && fold(t.name) === fold(name))) fail(409, '已有同名标签');
    return name;
  };
  route('GET', base, () => data.contestTags.map(tagJson));
  route('POST', base, async req => {
    const tag = { id: randomUUID(), name: validName(await readJson(req)) };
    commitTags(ctx, () => { data.contestTags = [...data.contestTags, tag]; });
    return tagJson(tag);
  });
  route('PUT', base + '/:id', async (req, res, p) => {
    const old = data.contestTags.find(t => t.id === p.id) || fail(404, '标签不存在');
    const tag = { ...old, name: validName(await readJson(req), old.id) };
    commitTags(ctx, () => { data.contestTags = data.contestTags.map(t => t.id === tag.id ? tag : t); });
    return tagJson(tag);
  });
  route('DELETE', base + '/:id', (req, res, p) => {
    if (!data.contestTags.some(t => t.id === p.id)) fail(404, '标签不存在');
    const keep = list => list.filter(id => id !== p.id);
    commitTags(ctx, () => {
      data.contestTags = data.contestTags.filter(t => t.id !== p.id);
      for (const c of data.contests) if (c.tags?.includes(p.id)) c.tags = keep(c.tags);
      for (const preset of data.contestPresets) if (preset.config.tags?.includes(p.id)) preset.config.tags = keep(preset.config.tags);
    });
    return { ok: true };
  });
  // {contests, add, remove}: every selected contest changes, or none does
  route('POST', base + '/apply', async req => {
    const body = await readJson(req);
    if (!Array.isArray(body.contests) || !body.contests.length || body.contests.length > 10000) fail(400, '请选择比赛');
    const contests = [...new Set(body.contests.map(id => ctx.contest(String(id)) || fail(404, '比赛不存在，请刷新后重试')))];
    const add = tagIds(data, body.add ?? []), remove = tagIds(data, body.remove ?? []);
    if (!add.length && !remove.length) fail(400, '请选择标签');
    commitTags(ctx, () => {
      for (const c of contests) c.tags = [...new Set([...(c.tags || []).filter(id => !remove.includes(id)), ...add])];
    });
    return { contests: contests.length };
  });
}

// Filters the caller's visible contests before pagination. Every word and filter must match; several
// tags match all of them, or any of them when the settings say so.
export function searchContests(contests, data, query) {
  const words = fold(query.get('q')).trim().split(/\s+/).filter(Boolean);
  const tags = query.getAll('tag').filter(Boolean), group = query.get('group'), linked = query.get('linked');
  const anyTag = data.settings.contestTagMatch === 'any';
  const tagNames = new Map(data.contestTags.map(t => [t.id, t.name]));
  const groupNames = new Map(data.groups.map(g => [g.id, g.name]));
  return contests.filter(c => {
    if (tags.length && !(anyTag ? tags.some(id => c.tags?.includes(id)) : tags.every(id => c.tags?.includes(id)))) return false;
    if (group === 'open' ? c.groups?.length : group && c.groups?.length && !c.groups.includes(Number(group))) return false;
    if (linked && (linked === 'yes') !== !!c.lemon?.contest) return false;
    const text = fold([c.name, c.title, ...(c.tags || []).map(id => tagNames.get(id)),
      ...(c.groups || []).map(id => groupNames.get(id))].join(' '));
    return words.every(word => text.includes(word));
  });
}
