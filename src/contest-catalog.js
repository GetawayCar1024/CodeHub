import { randomUUID } from 'node:crypto';
import { fail, readJson } from './http.js';

const fold = text => String(text ?? '').normalize('NFKC').toLowerCase();

export function tagIds(data, ids) {
  if (!Array.isArray(ids) || ids.some(id => !data.contestTags.some(tag => tag.id === id))) fail(400, '比赛标签不存在，请刷新后重试');
  return [...new Set(ids)];
}

export function setupContestTags(route, ctx) {
  const base = '/api/admin/contest-tags', { data } = ctx;
  route('GET', base, () => data.contestTags);
  const save = async (req, id) => {
    const body = await readJson(req);
    if (id && !data.contestTags.some(t => t.id === id)) fail(404, '标签不存在');
    const name = typeof body.name === 'string' ? body.name.trim().normalize('NFC') : '';
    if (!name || name.length > 40 || /[\x00-\x1f\x7f]/.test(name)) fail(400, '标签名须为 1–40 个字符且不能包含控制字符');
    if (data.contestTags.some(t => t.id !== id && fold(t.name) === fold(name))) fail(409, '已有同名标签');
    const tag = { id: id || randomUUID(), name };
    const old = data.contestTags;
    data.contestTags = id ? old.map(t => t.id === id ? tag : t) : [...old, tag];
    try { ctx.store.flush(); } catch (error) { data.contestTags = old; throw error; }
    return tag;
  };
  route('POST', base, req => save(req));
  route('PUT', base + '/:id', (req, res, p) => save(req, p.id));
}

// Search only within the caller's visible contests, before pagination. All words and filters intersect.
export function searchContests(contests, data, query) {
  const words = fold(query.get('q')).trim().split(/\s+/).filter(Boolean);
  const tags = query.getAll('tag').filter(Boolean), group = query.get('group'), linked = query.get('linked');
  const tagNames = new Map(data.contestTags.map(t => [t.id, t.name]));
  const groupNames = new Map(data.groups.map(g => [g.id, g.name]));
  return contests.filter(c => {
    if (tags.some(id => !c.tags?.includes(id))) return false;
    if (group === 'open' ? c.groups?.length : group && c.groups?.length && !c.groups.includes(Number(group))) return false;
    if (linked && (linked === 'yes') !== !!c.lemon?.contest) return false;
    const text = fold([c.name, c.title, ...(c.tags || []).map(id => tagNames.get(id)),
      ...(c.groups || []).map(id => groupNames.get(id))].join(' '));
    return words.every(word => text.includes(word));
  });
}
