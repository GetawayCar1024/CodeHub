import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { createZip } from '../src/zip.js';

const base = '/api/admin/contests', tags = '/api/admin/contest-tags', stats = '/api/admin/contest-statistics';
const past = { startTime: Date.UTC(2020, 0, 1, 8), endTime: Date.UTC(2020, 0, 1, 12), problems: [{ name: 'sum' }] };
const pack = files => createZip(files.map(([name, text = '']) => ({ name, data: Buffer.from(text) })));
async function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codehub-archive-'));
  let app, origin, cookie = '';
  const start = async () => {
    app = createApp({ dataDir: home, log() {} });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    origin = 'http://127.0.0.1:' + app.server.address().port;
  };
  const stop = async () => { app.stop(); app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); };
  await start();
  t.after(async () => { await stop(); fs.rmSync(home, { recursive: true, force: true }); });
  const call = async (method, route, body, status = 200, session = cookie) => {
    const raw = Buffer.isBuffer(body);
    const r = await fetch(origin + route, { method, headers: { Cookie: session, 'X-CodeHub': '1', 'Content-Type': raw ? 'application/octet-stream' : 'application/json' },
      body: raw ? body : JSON.stringify(body) });
    const value = await r.json();
    assert.equal(r.status, status, `${method} ${route}: ${value.error || r.status}`);
    if (r.headers.has('set-cookie')) return r.headers.get('set-cookie').split(';')[0];
    return value;
  };
  cookie = await call('POST', '/api/login', { username: 'admin', password: '123456' });
  await call('POST', '/api/admin/users/import', { text: 'alice,p,甲,甲组\nbob,p,乙,甲组\ncarol,p,丙,甲组\nother,p,丁,乙组' });
  const group = app.ctx.data.groups.find(g => g.name === '甲组').id, other = app.ctx.data.groups.find(g => g.name === '乙组').id;
  return { get app() { return app; }, call, group, other, async restart() { await stop(); await start(); } };
}

test('historical schedules and archived links remain read-only on the judge, including a restart with stale pending work', async t => {
  const f = await fixture(t), { call } = f;
  const requests = [];
  const setup = () => {
    f.app.ctx.data.settings.lemon = { url: 'http://fixture.invalid', apiKey: 'fixture' };
    f.app.ctx.lemon.client.call = async (method, url) => {
      requests.push([method, url]);
      if (url === '/api/contests') return { contests: [{ name: 'original', archived: true }] };
      return { name: 'original', archived: true, public: false, contestants: [], tasks: [] };
    };
  };
  setup();
  assert.deepEqual(await call('GET', '/api/admin/lemon/contests'), []);
  assert.equal((await call('GET', '/api/admin/lemon/contests?archives=1'))[0].archived, true);
  const c = await call('POST', base, { ...past, name: 'old', lemon: { contest: 'original', interval: 0 } });
  assert.ok(c.archived && c.lemon.readOnly);
  const route = `${base}/old`;
  await call('PUT', route, { startTime: past.startTime - 60000, endTime: past.endTime + 60000, earlyMinutes: 7, downZipReleaseMinutes: 5, passwordReleaseMinutes: 2 });
  await call('PUT', route, { endTime: Date.now() + 600000 }, 409);
  await call('PUT', route, { endTime: past.startTime - 300000 }, 400);
  await call('PUT', route, { earlyMinutes: 1 }, 400);
  f.app.ctx.data.lemonPending.old = { '2|sum': 1 };
  f.app.ctx.data.lemonState.old = { linkedAt: past.startTime, finalDone: false };
  await f.restart(); setup();
  f.app.start();
  const restored = f.app.ctx.contest('old');
  assert.equal(restored.earlyMinutes, 7); assert.equal(restored.lemon.readOnly, true);
  await f.app.ctx.lemon.tick();
  assert.equal(await f.app.ctx.lemon.flushUploads(restored), false);
  await call('POST', route + '/lemon/judge', undefined, 409);
  await call('POST', route + '/lemon/resync', undefined, 409);
  await call('PUT', route, { folderFormat: 'T{id:2}', subFolder: true });
  await call('GET', route + '/board');
  assert.ok(requests.length && requests.every(([method]) => method === 'GET'));
});

test('import matches eligible unique accounts, preserves bytes and records, reports conflicts, and is retryable', async t => {
  const { app, call, group } = await fixture(t);
  await call('POST', '/api/admin/users/import', { text: 'duplicate1,p,重名,甲组\nduplicate2,p,重名,甲组' });
  const c = await call('POST', base, { ...past, name: 'copy', groups: [group], subFolder: true });
  const route = `${base}/copy/archive-code`;
  const zip = pack([['copy/甲/sum/sum.cpp', '//源\r\n'], ['copy/bob/sum.cpp', '// B'], ['copy/carol/'], ['copy/丁/sum.cpp', 'outside'],
    ['copy/重名/sum.cpp', 'ambiguous'], ['copy/nobody/sum.cpp', 'unknown'], ['copy/甲/other.cpp', 'wrong problem']]);
  const result = await call('POST', route, zip);
  assert.deepEqual([result.matched, result.failed, result.imported, result.failedFiles], [3, 3, 2, 4]);
  const user = app.ctx.data.users.find(u => u.username === 'alice');
  const file = app.ctx.submissionFile(c, 'alice', 'sum'), record = structuredClone(app.ctx.data.submissions.copy[user.id].sum);
  assert.equal(fs.readFileSync(file, 'utf8'), '//源\r\n'); assert.equal(record.time, c.endTime);
  assert.equal(Object.keys(app.ctx.data.participants.copy).length, 3);
  assert.equal((await call('POST', route, zip)).skipped, 2);
  assert.equal((await call('POST', route, pack([['alice/sum.cpp','changed']]))).failedFiles, 1);
  assert.deepEqual(app.ctx.data.submissions.copy[user.id].sum, record); assert.equal(fs.readFileSync(file, 'utf8'), '//源\r\n');
  const fresh = await call('POST', base, { ...past, name: 'rollback', groups: [group] });
  const failure = app.ctx.store.flush;
  try {
    app.ctx.store.flush = () => { throw Error('disk unavailable'); };
    await call('POST', `${base}/rollback/archive-code`, zip, 500);
  } finally { app.ctx.store.flush = failure; }
  assert.equal(app.ctx.data.submissions.rollback, undefined); assert.equal(fs.existsSync(app.ctx.contestDir(fresh)), false);
  await call('POST', route, Buffer.from('not a zip'), 400);
  const student = await call('POST', '/api/login', { username: 'alice', password: 'p' });
  await call('POST', route, zip, 403, student);
  await call('POST', base, { ...past, name: 'upcoming', startTime: Date.now() + 60000, endTime: Date.now() + 3600000 });
  await call('POST', `${base}/upcoming/archive-code`, zip, 409);
});

test('renamed tags keep their contest memberships; multiword and structured filters run before pagination and respect visibility', async t => {
  const f = await fixture(t), { call, group, other } = f;
  const evening = await call('POST', tags, { name: '晚练' }), mock = await call('POST', tags, { name: '模拟' });
  await call('POST', tags, { name: ' 晚练 ' }, 409);
  await call('POST', base, { ...past, name: 'Round-01', title: '图论集训', groups: [group], tags: [evening.id, mock.id] });
  await call('POST', base, { ...past, name: 'Round-02', title: '图论集训', groups: [other], tags: [evening.id] });
  await call('POST', base, { ...past, name: 'Open' });
  await call('PUT', tags + '/' + evening.id, { name: '夜场' });
  await call('PUT', `${base}/Open`, { tags: ['missing'] }, 400);
  await f.restart();
  const query = '?' + new URLSearchParams({ q: 'roun 图论 夜', tag: evening.id, group, linked: 'no', pageSize: 1, page: 2 });
  const result = await call('GET', base + query);
  assert.deepEqual([result.total, result.page, result.contests[0].tags], [1, 1, [evening.id, mock.id]]);
  assert.equal((await call('GET', base + `?tag=${evening.id}&tag=${mock.id}&linked=yes`)).total, 0);
  const student = await call('POST', '/api/login', { username: 'alice', password: 'p' });
  const visible = await call('GET', '/api/contests?tag=' + evening.id, undefined, 200, student);
  assert.deepEqual(visible.contests.map(c => c.id), ['Round-01']);
  assert.equal(visible.tags.find(t => t.id === evening.id).name, '夜场');
  await call('PUT', tags + '/' + mock.id, { name: 'no' }, 403, student);
});

test('cross-contest scores use actual judged values including zero, ignore absences, compute both standards and population variance', async t => {
  const { app, call, group } = await fixture(t);
  app.ctx.data.settings.lemon = { url: 'http://fixture.invalid', apiKey: 'fixture' };
  const person = (name, score) => ({ name, totalScore: Math.max(score, 0), tasks: [{ judged: score >= 0, score }] });
  const first = [person('甲',100), person('bob',0), person('carol',-1), person('other',100)];
  const second = [person('alice',20), person('丙',40)];
  const methods = [];
  app.ctx.lemon.client.call = async (method, url) => {
    methods.push(method);
    const name = url.split('/').at(-1);
    return { name, public: name === 'A', archived: true, tasks: [{ sourceFileName: 'sum' }],
      contestants: name === 'A' ? url.includes('/public/') ? first : [] : name === 'B' ? second : [person('alice',0), person('bob',0)] };
  };
  for (const name of ['A','B','C']) await call('POST', base, { ...past, name, groups:[group], lemon:{ contest:name } });
  const result = await call('POST', stats, { ids:['A','B','A'] });
  assert.deepEqual(result.rows.map(r => r.username), ['carol','alice','bob']);
  const [, alice, bob] = result.rows;
  assert.deepEqual(alice.scores, [{score:100,z:1,percent:100},{score:20,z:-1,percent:50}]);
  assert.deepEqual([alice.total,alice.average,alice.meanZ,alice.meanPercent,alice.variance,alice.deviation], [120,60,0,75,1600,40]);
  assert.deepEqual([bob.count,bob.total,bob.scores[1]], [1,0,null]); assert.equal(result.contests[0].unmatched, 1);
  const tied = await call('POST', stats, { ids:['C'] });
  assert.ok(tied.rows.every(r => r.meanZ === 0 && r.meanPercent === 0 && r.deviation === 0));
  await call('POST', base, { ...past, name:'unlinked' }); await call('POST', stats, { ids:['A','unlinked'] }, 400);
  app.ctx.lemon.rt(app.ctx.contest('B')).remote = null;
  app.ctx.lemon.client.call = async () => { throw Error('offline'); };
  await call('POST', stats, { ids:['B'] }, 502);
  const student = await call('POST', '/api/login', { username:'alice', password:'p' });
  await call('POST', stats, { ids:['A'] }, 403, student);
  assert.ok(methods.length && methods.every(m => m === 'GET'));
});
