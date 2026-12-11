import { fail } from './http.js';
import { isValidProblemName } from './util.js';

// Shared by the contest editor and named presets. Rename hints belong only to a contest edit.
export function problemList(list, allowEmpty = false) {
  if (!Array.isArray(list) || (!allowEmpty && !list.length)) fail(400, '至少需要一道题目');
  const seen = new Set();
  return list.map(row => {
    const name = String(row?.name ?? '').trim();
    if (!isValidProblemName(name)) fail(400, `题目名“${name}”无效（字母、数字、_、-）`);
    if (seen.has(name.toLowerCase())) fail(400, `题目名“${name}”重复`);
    seen.add(name.toLowerCase());
    return { name, title: String(row.title ?? '').trim() || name };
  });
}

export function earlyEntryMinutes(value) {
  const n = value === undefined || value === '' ? 30 : Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 7 * 1440) fail(400, '提前进入时间无效');
  return n;
}
