import { randomUUID } from 'node:crypto';
import { fail, readJson } from './http.js';
import { earlyEntryMinutes } from './contest-config.js';
import { checkFolderFormat } from './folder-names.js';
import { tagIds } from './contest-catalog.js';

// Reusable settings only: never the problems, the package and its password, the LemonServer link or
// contestant state. Presets saved by 0.1.16 may contain problems or lack newer keys; both are left out.
const KEYS = ['startClock', 'durationMinutes', 'earlyMinutes', 'downZipReleaseMinutes', 'passwordReleaseMinutes',
  'strict', 'groups', 'tags', 'subFolder', 'folderFormat'];
const presetJson = preset => ({ id: preset.id, name: preset.name,
  config: Object.fromEntries(KEYS.filter(key => preset.config[key] !== undefined).map(key => [key, preset.config[key]])) });

const minutesBefore = (value, label) => {
  if (!Number.isInteger(value) || value < 0 || value > 7 * 1440) fail(400, `${label}须为 0–10080 的整数分钟`);
  return value;
};

function presetConfig(input, data, groupIds) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, '预设配置无效');
  const { startClock, durationMinutes, strict, subFolder } = input;
  if (typeof startClock !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(startClock)) fail(400, '请填写有效的开赛时刻');
  if (!Number.isSafeInteger(durationMinutes) || durationMinutes < 1 || !Number.isFinite(new Date(Date.now() + durationMinutes * 60000).getTime())) fail(400, '比赛时长须为正整数分钟');
  if (typeof input.earlyMinutes !== 'number' || typeof strict !== 'boolean' || typeof subFolder !== 'boolean') fail(400, '请检查提前进入、严格模式和子文件夹设置');
  const earlyMinutes = earlyEntryMinutes(input.earlyMinutes);
  const downZipReleaseMinutes = minutesBefore(input.downZipReleaseMinutes, 'down.zip 公开时间');
  const passwordReleaseMinutes = minutesBefore(input.passwordReleaseMinutes, '密码公布时间');
  if (earlyMinutes < downZipReleaseMinutes || downZipReleaseMinutes < passwordReleaseMinutes)
    fail(400, '公开顺序须满足：提前进入 ≥ down.zip 公开 ≥ 密码公布');
  const groups = groupIds(input.groups); // never silently turn missing group IDs into an open contest
  return { startClock, durationMinutes, earlyMinutes, downZipReleaseMinutes, passwordReleaseMinutes, strict, groups,
    tags: tagIds(data, input.tags ?? []), subFolder, folderFormat: checkFolderFormat(data, { id: null }, input.folderFormat, groups) };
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
  const validName = (body, self) => {
    const name = typeof body.name === 'string' ? body.name.trim().normalize('NFC') : '';
    if (!name || name.length > 64 || /[\x00-\x1f\x7f]/u.test(name)) fail(400, '预设名称须为 1–64 个字符');
    if (data.contestPresets.some(p => p !== self && p.name.toLowerCase() === name.toLowerCase())) fail(409, '已有同名预设，请换一个名称');
    return name;
  };
  adminRoute('GET', base, () => data.contestPresets.map(presetJson));
  adminRoute('GET', base + '/:id', (req, res, p) => {
    const preset = find(p.id);
    if (preset.config.groups.some(id => !data.groups.some(g => g.id === id))) fail(409, '预设引用的参赛分组已删除，请重新创建预设');
    return presetJson(preset);
  });
  adminRoute('POST', base, async req => {
    const body = await readJson(req);
    const preset = { id: randomUUID(), name: validName(body), config: presetConfig(body.config, data, groupIds) };
    persist([...data.contestPresets, preset]);
    return presetJson(preset);
  });
  // {name} renames; {name, config} also replaces the settings (edited on the presets page)
  adminRoute('PUT', base + '/:id', async (req, res, p) => {
    const old = find(p.id), body = await readJson(req);
    const preset = { ...old, name: validName(body, old) };
    if (body.config !== undefined) preset.config = presetConfig(body.config, data, groupIds);
    persist(data.contestPresets.map(item => item === old ? preset : item));
    return presetJson(preset);
  });
  adminRoute('DELETE', base + '/:id', (req, res, p) => {
    const target = find(p.id);
    persist(data.contestPresets.filter(preset => preset !== target));
    return { ok: true };
  });
}
