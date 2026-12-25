import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/app.js';

const base = '/api/admin/contest-presets';
const example = { startClock: '18:50', durationMinutes: 120, earlyMinutes: 10, downZipReleaseMinutes: 5, passwordReleaseMinutes: 2,
  strict: false, groups: [], tags: [], subFolder: true, folderFormat: 'S{id:3}' };

async function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codehub-presets-'));
  let app, origin;
  const stop = async () => { app.stop(); app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); };
  const start = async () => {
    app = createApp({ dataDir: home, log() {} });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${app.server.address().port}`;
  };
  await start(); t.after(async () => { await stop(); fs.rmSync(home, { recursive: true, force: true }); });
  const login = async (username, password) => {
    const r = await fetch(origin + '/api/login', { method: 'POST', headers: { 'X-CodeHub': '1' }, body: JSON.stringify({ username, password }) });
    assert.equal(r.status, 200); return r.headers.get('set-cookie').split(';')[0];
  };
  const admin = await login('admin', '123456');
  const call = async (method, route, body, status = 200, cookie = admin, writeHeader = true) => {
    const r = await fetch(origin + route, { method, headers: { Cookie: cookie, ...(writeHeader ? { 'X-CodeHub': '1' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const value = await r.json(); assert.equal(r.status, status, `${method} ${route}: ${value.error || r.status}`); return value;
  };
  return { home, get app() { return app; }, call, login, async restart() { await stop(); await start(); } };
}

test('a preset keeps times, release times, groups, tags and storage, but never problems, materials, links or contestant state', async t => {
  const f = await fixture(t), { call } = f;
  assert.deepEqual(await call('GET', base), []);
  const group = await call('POST', '/api/admin/groups', { name: '提高组' });
  const tag = await call('POST', '/api/admin/contest-tags', { name: '晚练' });
  const config = { ...example, groups: [group.id], tags: [tag.id] };
  const item = await call('POST', base, { name: '  提高组晚场  ', config: { ...config, name: 'original-contest', title: 'unique title', startTime: 1, endTime: 2,
    downZip: { name: 'source.zip' }, downZipPassword: 'source-only-secret', lemon: { contest: 'source-remote', apiKey: 'source-only-key' },
    folderNumbers: { 2: 7 }, participants: { 2: 1 }, problems: [{ name: 'old-code', title: '原题' }] } });
  assert.deepEqual(item, { id: item.id, name: '提高组晚场', config });
  const disk = fs.readFileSync(path.join(f.home, 'codehub.json'), 'utf8');
  assert.doesNotMatch(disk, /source-only-secret|source-only-key|old-code|source-remote|unique title/);
  await f.restart();
  assert.deepEqual(await call('GET', base), [item]);
  assert.deepEqual(await call('GET', `${base}/${item.id}`), item);
  // renaming keeps the settings; names stay unique ignoring case
  const other = await call('POST', base, { name: 'Other', config: example });
  await call('PUT', `${base}/${item.id}`, { name: ' other ' }, 409);
  const renamed = await call('PUT', `${base}/${item.id}`, { name: '晚场' });
  assert.deepEqual(renamed, { ...item, name: '晚场' });
  // a deleted tag disappears from the preset; a deleted group must never silently open it to everyone
  await call('DELETE', `/api/admin/contest-tags/${tag.id}`);
  assert.deepEqual((await call('GET', `${base}/${item.id}`)).config.tags, []);
  await call('DELETE', `/api/admin/groups/${group.id}`);
  await call('GET', `${base}/${item.id}`, undefined, 409);
  await call('DELETE', `${base}/${item.id}`); await f.restart();
  assert.deepEqual((await call('GET', base)).map(p => p.id), [other.id]);
  await call('GET', `${base}/${item.id}`, undefined, 404);
});

test('presets saved by 0.1.16 still load, without their problems and with the newer settings left to the contest', async t => {
  const { app, call } = await fixture(t);
  const old = { startClock: '07:40', durationMinutes: 270, earlyMinutes: 10, strict: true, problems: [{ name: 'sort', title: '双栈排序' }], groups: [], subFolder: false, folderFormat: '{username}' };
  app.ctx.data.contestPresets = [{ id: 'legacy', name: '模拟赛', config: old }];
  const { problems, ...rest } = old;
  assert.deepEqual(await call('GET', base), [{ id: 'legacy', name: '模拟赛', config: rest }]);
  assert.deepEqual((await call('GET', `${base}/legacy`)).config, rest);
});

test('invalid or duplicate presets do not change the list; preset routes require an admin and authenticated writes', async t => {
  const { call, login } = await fixture(t);
  const draft = { name: 'Round', config: example };
  const item = await call('POST', base, draft);
  await call('POST', base, { ...draft, name: ' round ' }, 409);
  await call('POST', base, { ...draft, name: ' ' }, 400);
  for (const patch of [{ startClock: '24:99' }, { durationMinutes: 0 }, { earlyMinutes: -1 }, { strict: 'false' }, { groups: [999] }, { tags: ['missing'] },
    { folderFormat: '{bad}' }, { downZipReleaseMinutes: 20 }, { passwordReleaseMinutes: 6 }, { downZipReleaseMinutes: undefined }, { passwordReleaseMinutes: 1.5 }]) {
    await call('POST', base, { name: 'Bad', config: { ...example, ...patch } }, 400);
  }
  await call('POST', '/api/admin/users/import', { text: 'student,p' });
  const student = await login('student', 'p');
  for (const [cookie, status] of [['', 401], [student, 403]]) {
    for (const [method, route, body] of [['GET', base], ['GET', `${base}/${item.id}`], ['POST', base, draft], ['PUT', `${base}/${item.id}`, { name: 'x' }], ['DELETE', `${base}/${item.id}`]]) {
      await call(method, route, body, status, cookie);
    }
  }
  await call('DELETE', `${base}/${item.id}`, undefined, 403, undefined, false);
  assert.deepEqual(await call('GET', base), [item]);
});

test('a preset’s settings can be edited on the presets page; an invalid edit changes nothing', async t => {
  const f = await fixture(t), { call } = f;
  const group = await call('POST', '/api/admin/groups', { name: '普及组' });
  const item = await call('POST', base, { name: 'Round', config: example });
  const config = { ...example, startClock: '08:30', durationMinutes: 210, strict: true, groups: [group.id], subFolder: false, folderFormat: '{username}' };
  const edited = await call('PUT', `${base}/${item.id}`, { name: 'Morning', config: { ...config, problems: [{ name: 'never' }] } });
  assert.deepEqual(edited, { id: item.id, name: 'Morning', config });
  await call('PUT', `${base}/${item.id}`, { name: 'Morning', config: { ...config, durationMinutes: 0 } }, 400);
  await call('PUT', `${base}/${item.id}`, { name: 'Changed', config: { ...config, groups: [999] } }, 400);
  await f.restart();
  assert.deepEqual(await call('GET', `${base}/${item.id}`), edited);
});

test('a persistence failure cannot leave an unsaved, renamed or deleted preset', async t => {
  const { app, call } = await fixture(t);
  const item = await call('POST', base, { name: 'Good', config: example });
  const flush = app.ctx.store.flush;
  try {
    app.ctx.store.flush = () => { throw Error('fixture storage unavailable'); };
    await call('POST', base, { name: 'Unwritten', config: example }, 500);
    await call('PUT', `${base}/${item.id}`, { name: 'Renamed' }, 500);
    await call('DELETE', `${base}/${item.id}`, undefined, 500);
  } finally { app.ctx.store.flush = flush; }
  assert.deepEqual(await call('GET', base), [item]);
});

test('saving an edit that removes problems keeps a submission received after the editor was opened', async t => {
  const { app, call, login } = await fixture(t);
  const c = await call('POST', '/api/admin/contests', { name: 'round', startTime: Date.now() + 60000, endTime: Date.now() + 3600000, problems: [{ name: 'old' }] });
  const endpoint = '/api/admin/contests/' + c.id;
  assert.equal((await call('GET', endpoint)).hasSubmissions, false);
  app.ctx.contest(c.id).startTime = Date.now() - 1000;
  await call('POST', '/api/admin/users/import', { text: 'student,p' });
  const student = await login('student', 'p');
  const userPath = '/api/contests/' + c.id;
  await call('POST', userPath + '/join', { confirm: true, strict: true }, 200, student);
  await call('POST', userPath + '/submit', { problem: 'old', code: '// submitted during edit' }, 200, student);
  await call('PUT', endpoint, { preserveSubmittedProblems: true, strict: false, problems: [{ name: 'another', previousName: null }] }, 409);
  const current = await call('GET', endpoint);
  assert.deepEqual(current.problems.map(p => p.name), ['old']); assert.equal(current.strict, true);
  assert.equal((await call('GET', userPath + '/source/old', undefined, 200, student)).code, '// submitted during edit');
});
