import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/app.js';

const base = '/api/admin/contest-presets';
const example = { startClock: '18:50', durationMinutes: 120, earlyMinutes: 10, strict: false,
  problems: [{ name: 'b', title: '第二题' }, { name: 'a', title: 'a' }], groups: [], subFolder: true, folderFormat: 'S{id:3}' };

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

test('a reusable draft survives restart without copying contest identity, materials, credentials or private state', async t => {
  const f = await fixture(t), { call } = f;
  assert.deepEqual(await call('GET', base), []);
  const group = await call('POST', '/api/admin/groups', { name: '提高组' });
  const config = { ...example, groups: [group.id] };
  const item = await call('POST', base, { name: '  提高组晚场  ', config: { ...config, name: 'original-contest', title: 'unique title', startTime: 1, endTime: 2,
    downZip: { name: 'source.zip' }, downZipReleaseMinutes: 9, passwordReleaseMinutes: 8, downZipPassword: 'source-only-secret',
    lemon: { contest: 'source-remote', apiKey: 'source-only-key' }, folderNumbers: { 2: 7 }, participants: { 2: 1 },
    problems: [{ ...example.problems[0], previousName: 'old-code', submission: 7 }, { name: 'a', title: '' }] } });
  assert.equal(item.name, '提高组晚场');
  assert.equal(f.app.ctx.data.contests.length, 0);
  const disk = fs.readFileSync(path.join(f.home, 'codehub.json'), 'utf8');
  assert.doesNotMatch(disk, /source-only-secret|source-only-key|old-code|source-remote/);
  await f.restart();
  assert.deepEqual(await call('GET', base), [item]);
  assert.deepEqual(await call('GET', `${base}/${item.id}`), { ...item, config });
  // A deleted group must never silently turn a restricted preset into "everyone".
  await call('DELETE', `/api/admin/groups/${group.id}`);
  await call('GET', `${base}/${item.id}`, undefined, 409);
  assert.deepEqual(await call('GET', base), [item]);
  await call('DELETE', `${base}/${item.id}`); await f.restart();
  assert.deepEqual(await call('GET', base), []);
  await call('GET', `${base}/${item.id}`, undefined, 404);
});

test('invalid or duplicate presets do not change the list; preset routes require an admin and authenticated writes', async t => {
  const { call, login } = await fixture(t);
  const draft = { name: 'Round', config: { ...example, problems: [] } };
  const item = await call('POST', base, draft);
  await call('POST', base, { ...draft, name: ' round ' }, 409);
  await call('POST', base, { ...draft, name: ' ' }, 400);
  for (const patch of [{ startClock: '24:99' }, { durationMinutes: 0 }, { earlyMinutes: -1 }, { strict: 'false' }, { groups: [999] },
    { folderFormat: '{bad}' }, { problems: [{ name: 'a' }, { name: 'A' }] }]) {
    await call('POST', base, { name: 'Bad', config: { ...example, ...patch } }, 400);
  }
  await call('POST', '/api/admin/users/import', { text: 'student,p' });
  const student = await login('student', 'p');
  for (const [cookie, status] of [['', 401], [student, 403]]) {
    for (const [method, route, body] of [['GET', base], ['GET', `${base}/${item.id}`], ['POST', base, draft], ['DELETE', `${base}/${item.id}`]]) {
      await call(method, route, body, status, cookie);
    }
  }
  await call('DELETE', `${base}/${item.id}`, undefined, 403, undefined, false);
  assert.deepEqual(await call('GET', base), [item]);
});

test('a persistence failure cannot leave an unsaved preset or lose an existing preset', async t => {
  const { app, call } = await fixture(t);
  const item = await call('POST', base, { name: 'Good', config: example });
  const flush = app.ctx.store.flush;
  try {
    app.ctx.store.flush = () => { throw Error('fixture storage unavailable'); };
    await call('POST', base, { name: 'Unwritten', config: example }, 500);
    await call('DELETE', `${base}/${item.id}`, undefined, 500);
  } finally { app.ctx.store.flush = flush; }
  assert.deepEqual(await call('GET', base), [item]);
});

test('saving a loaded preset protects a submission received after the editor was opened', async t => {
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
