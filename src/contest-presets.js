import { randomUUID } from 'node:crypto';
import { fail, readJson } from './http.js';
import { earlyEntryMinutes, problemList } from './contest-config.js';
import { checkFolderFormat } from './folder-names.js';

// Only reusable form values cross this boundary. In particular, never persist a whole contest DTO:
// it can contain a package password, a LemonServer link, and contestant-specific state.
function presetConfig(input, data, groupIds) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, '预设配置无效');
  const { startClock, durationMinutes, earlyMinutes, strict, subFolder } = input;
  if (typeof startClock !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(startClock)) fail(400, '请填写有效的开赛时刻');
  if (!Number.isSafeInteger(durationMinutes) || durationMinutes < 1 || !Number.isFinite(new Date(Date.now() + durationMinutes * 60000).getTime())) fail(400, '比赛时长须为正整数分钟');
  if (typeof earlyMinutes !== 'number' || typeof strict !== 'boolean' || typeof subFolder !== 'boolean') fail(400, '请检查提前进入、严格模式和子文件夹设置');
  const groups = groupIds(input.groups); // never silently turn missing group IDs into an open contest
  return { startClock, durationMinutes, earlyMinutes: earlyEntryMinutes(earlyMinutes), strict, problems: problemList(input.problems, true),
    groups, subFolder, folderFormat: checkFolderFormat(data, { id: null }, input.folderFormat, groups) };
}

export function setupContestPresets(adminRoute, ctx, groupIds) {
  const { data, store } = ctx;
  const base = '/api/admin/contest-presets';
  const find = id => data.contestPresets.find(preset => preset.id === id) || fail(404, '预设不存在');
  const persist = next => {
    const previous = data.contestPresets;
    data.contestPresets = next;
    try { store.flush(); } catch (error) { data.contestPresets = previous; throw error; }
  };
  adminRoute('GET', base, () => data.contestPresets.map(({ id, name }) => ({ id, name })));
  adminRoute('GET', base + '/:id', (req, res, p) => {
    const preset = find(p.id);
    if (preset.config.groups.some(id => !data.groups.some(g => g.id === id))) fail(409, '预设引用的参赛分组已删除，请重新创建预设');
    return preset;
  });
  adminRoute('POST', base, async req => {
    const body = await readJson(req);
    const name = typeof body.name === 'string' ? body.name.trim().normalize('NFC') : '';
    if (!name || name.length > 64 || /[\x00-\x1f\x7f]/u.test(name)) fail(400, '预设名称须为 1–64 个字符且不能包含控制字符');
    if (data.contestPresets.some(p => p.name.toLowerCase() === name.toLowerCase())) fail(409, '已有同名预设，请换一个名称');
    const preset = { id: randomUUID(), name, config: presetConfig(body.config, data, groupIds) };
    persist([...data.contestPresets, preset]);
    return { id: preset.id, name };
  });
  adminRoute('DELETE', base + '/:id', (req, res, p) => {
    const target = find(p.id);
    persist(data.contestPresets.filter(preset => preset !== target));
    return { ok: true };
  });
}
