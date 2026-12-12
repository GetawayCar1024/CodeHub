// Post-contest LemonServer links, stored results, code import, tags, search and statistics.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { createZip } from '../src/zip.js';

const base = '/api/admin/contests', tags = '/api/admin/contest-tags';
const past = { startTime: Date.UTC(2020, 0, 1, 8), endTime: Date.UTC(2020, 0, 1, 12), problems: [{ name: 'sum' }] };
const pack = files => createZip(files.map(([name, text = '']) => ({ name, data: Buffer.from(text) })));
const person = (name, ...scores) => ({ name, totalScore: scores.every(s => s >= 0) ? scores.reduce((a, b) => a + b, 0) : -1,
  tasks: scores.map(score => ({ judged: score >= 0, score, compileState: 0 })) });

async function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codehub-catalog-'));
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
  // A LemonServer double: GETs answer from `remote`; anything else is recorded as a write.
  const lemon = { remote: {}, writes: [], scoped: [] };
  const connect = () => {
    app.ctx.data.settings.lemon = { url: 'http://fixture.invalid', publicUrl: '', apiKey: 'fixture' };
    app.ctx.lemon.client.call = async (method, url, options = {}) => {
      if (method !== 'GET') { lemon.writes.push([method, url]); return url.endsWith('/judge') ? { job: { id: 1, skipped: true } } : {}; }
      if (url === '/api/contests') return { contests: Object.values(lemon.remote) };
      if (url === '/api/judge-queue') return { running: null, queue: [] };
      lemon.scoped.push(options.scoped !== false);
      const found = lemon.remote[decodeURIComponent(url.split('/')[3])];
      if (!found) throw Object.assign(Error('Contest not found'), { status: 404 });
      return structuredClone(found);
    };
  };
  connect();
  return { get app() { return app; }, call, group, other, lemon, home, async restart(edit) { await stop(); edit?.(); await start(); connect(); } };
}

test('a contest linked after it ended only reads results, also after edits, restarts and data from 0.1.17', async t => {
  const f = await fixture(t), { call, lemon } = f;
  lemon.remote.old = { name: 'old', archived: true, tasks: [{ sourceFileName: 'sum', totalScore: 100 }], contestants: [person('alice', 70)] };
  assert.deepEqual(await call('GET', '/api/admin/lemon/contests'), [], 'archived LemonServer contests are offered only on request');
  assert.equal((await call('GET', '/api/admin/lemon/contests?archived=1'))[0].archived, true);
  await call('POST', base, { name: 'live', startTime: Date.now() + 60000, endTime: Date.now() + 3600000, problems: [{ name: 'sum' }], lemon: { contest: 'old' } }, 409);
  const c = await call('POST', base, { ...past, name: 'old', lemon: { contest: 'old', interval: 0 } });
  assert.deepEqual([c.over, c.syncing, c.resultsOnly, c.phase], [true, false, true, 'ended']);
  const route = `${base}/old`;
  // every setting can be corrected after the contest
  const edited = await call('PUT', route, { startTime: past.startTime - 60000, endTime: past.endTime + 60000, earlyMinutes: 7, downZipReleaseMinutes: 5,
    passwordReleaseMinutes: 2, folderFormat: 'T{id:2}', subFolder: true, strict: false });
  assert.deepEqual([edited.startTime, edited.earlyMinutes, edited.folderFormat, edited.subFolder, edited.strict], [past.startTime - 60000, 7, 'T{id:2}', true, false]);
  await call('PUT', route, { endTime: past.startTime - 300000 }, 400);
  await call('PUT', route, { earlyMinutes: 1 }, 400);
  await call('POST', route + '/lemon/judge', undefined, 409);
  await call('POST', route + '/lemon/resync', undefined, 409);
  f.app.ctx.data.lemonPending.old = { '2|sum': 1 }; // stale work from an earlier version
  f.app.start(); await f.app.ctx.lemon.tick();
  assert.equal(await f.app.ctx.lemon.flushUploads(f.app.ctx.contest('old')), false);
  // 0.1.17 marked such links read-only on the contest
  await f.restart(() => {
    const file = path.join(f.home, 'codehub.json'), data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.contests.push({ ...data.contests[0], id: 'legacy', name: 'legacy', title: 'legacy', lemon: { contest: 'old', interval: 0, readOnly: true } });
    fs.writeFileSync(file, JSON.stringify(data));
  });
  f.app.start(); await f.app.ctx.lemon.tick();
  const legacy = await call('GET', `${base}/legacy`);
  assert.deepEqual([legacy.lemon, legacy.resultsOnly, legacy.syncing], [{ contest: 'old', interval: 0 }, true, false]);
  // moving the end into the future reopens the contest here, but never resumes writes to LemonServer
  const reopened = await call('PUT', route, { endTime: Date.now() + 3600000 });
  assert.deepEqual([reopened.over, reopened.syncing], [false, false]);
  await f.app.ctx.lemon.tick();
  assert.deepEqual(lemon.writes, []);
});

test('a live contest keeps its final run after post-contest edits, then stores the results and stops syncing', async t => {
  const { app, call, group, lemon } = await fixture(t);
  lemon.remote.round = { name: 'round', tasks: [{ sourceFileName: 'sum', totalScore: 100, subFolderCheck: false }], contestants: [] };
  const created = await call('POST', base, { name: 'round', startTime: Date.now() + 60000, endTime: Date.now() + 120000, groups: [group],
    problems: [{ name: 'sum' }], lemon: { contest: 'round', interval: null } });
  assert.deepEqual([created.syncing, created.resultsOnly], [true, false]);
  const c = app.ctx.contest('round');
  Object.assign(c, { startTime: Date.now() - 7200000, endTime: Date.now() - 3600000 });
  app.ctx.data.lemonState.round.linkedAt = c.startTime - 60000; // linked before the contest, which is over now
  assert.equal(app.ctx.lemon.syncing(c), true, 'the final run is still due');
  await call('PUT', `${base}/round`, { title: 'corrected after the end', strict: false });
  assert.equal(app.ctx.lemon.syncing(c), true, 'an edit after the end must not cancel the final run');
  lemon.remote.round.contestants = [person('alice', 40), person('乙', 0)];
  await app.ctx.lemon.tick();
  for (let i = 0; i < 50 && !app.ctx.data.contestResults.round; i++) await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(lemon.writes.map(w => w[1]), ['/api/contests/round/judge']);
  assert.equal(app.ctx.lemon.syncing(c), false);
  const board = await call('GET', `${base}/round/board`);
  assert.deepEqual([board.scored, board.lemon.syncing, board.lemon.results.matched], [true, false, 2]);
  assert.deepEqual(board.rows.map(r => [r.username, r.total, r.cells.sum?.score ?? null]), [['alice', 40, 40], ['bob', 0, 0], ['carol', null, null]]);
  await call('POST', `${base}/round/lemon/judge`, undefined, 409);
  const writes = lemon.writes.length;
  await call('PUT', `${base}/round`, { folderFormat: '{username}', problems: [{ name: 'total', previousName: 'sum' }] });
  assert.equal(lemon.writes.length, writes, 'post-contest renames stay in CodeHub');
  assert.deepEqual(app.ctx.data.contestResults.round.users[app.ctx.data.users.find(u => u.username === 'alice').id].scores, { total: { score: 40, compileState: 0 } });
});

test('fetched results include folders judged before the link, keep unique matches only and follow renames', async t => {
  const { app, call, group, lemon } = await fixture(t);
  await call('POST', '/api/admin/users/import', { text: 'twin1,p,同名,甲组\ntwin2,p,同名,甲组' });
  lemon.remote.history = { name: 'history', tasks: [{ sourceFileName: 'Sum', totalScore: 100 }, { sourceFileName: 'extra', totalScore: 50 }],
    contestants: [person('甲', 30, 5), person('bob', 12.5, -1), person('carol', -1, -1), person('同名', 99, 0), person('丁', 80, 0), person('nobody', 1, 1)] };
  await call('POST', base, { ...past, name: 'h', groups: [group], lemon: { contest: 'history' } });
  const result = await call('POST', `${base}/h/results`);
  assert.deepEqual([result.matched, result.unmatched], [2, 3]);
  assert.deepEqual(lemon.scoped.at(-1), false, 'results are read without the instance filter');
  const stored = app.ctx.data.contestResults.h, id = name => app.ctx.data.users.find(u => u.username === name).id;
  assert.deepEqual(stored.users[id('alice')], { folder: '甲', username: 'alice', realName: '甲', total: 35, scores: { sum: { score: 30, compileState: 0 } } });
  assert.deepEqual([stored.users[id('bob')].total, stored.unmatched], [12.5, ['nobody', '丁', '同名']]);
  // stored results move with a renamed contest and disappear with its link
  await call('PUT', `${base}/h`, { name: 'h2' });
  assert.ok(app.ctx.data.contestResults.h2 && !app.ctx.data.contestResults.h);
  await call('PUT', `${base}/h2`, { lemon: { contest: '' } });
  assert.equal(app.ctx.data.contestResults.h2, undefined);
  await call('POST', `${base}/h2/results`, undefined, 400);
  await call('POST', base, { ...past, name: 'missing', lemon: { contest: 'gone' } }, 502);
  const student = await call('POST', '/api/login', { username: 'alice', password: 'p' });
  await call('POST', `${base}/h2/results`, undefined, 403, student);
});

test('code import needs every deadline to have passed, matches unique eligible contestants and never overwrites', async t => {
  const { app, call, group } = await fixture(t);
  await call('POST', '/api/admin/users/import', { text: 'duplicate1,p,重名,甲组\nduplicate2,p,重名,甲组' });
  const c = await call('POST', base, { ...past, name: 'copy', groups: [group], subFolder: true });
  const route = `${base}/copy/code`;
  const zip = pack([['copy/甲/sum/sum.cpp', '//源\r\n'], ['copy/bob/sum.cpp', '// B'], ['copy/carol/'], ['copy/丁/sum.cpp', 'outside'],
    ['copy/重名/sum.cpp', 'ambiguous'], ['copy/nobody/sum.cpp', 'unknown'], ['copy/甲/other.cpp', 'wrong problem']]);
  const result = await call('POST', route, zip);
  assert.deepEqual([result.matched, result.failed, result.imported, result.failedFiles], [3, 3, 2, 4]);
  const user = app.ctx.data.users.find(u => u.username === 'alice');
  const file = app.ctx.submissionFile(c, 'alice', 'sum'), record = structuredClone(app.ctx.data.submissions.copy[user.id].sum);
  assert.equal(fs.readFileSync(file, 'utf8'), '//源\r\n'); assert.equal(record.time, c.endTime);
  assert.equal((await call('POST', route, zip)).skipped, 2);
  assert.equal((await call('POST', route, pack([['alice/sum.cpp', 'changed']]))).failedFiles, 1);
  assert.deepEqual(app.ctx.data.submissions.copy[user.id].sum, record); assert.equal(fs.readFileSync(file, 'utf8'), '//源\r\n');
  const fresh = await call('POST', base, { ...past, name: 'rollback', groups: [group] });
  const flush = app.ctx.store.flush;
  try {
    app.ctx.store.flush = () => { throw Error('disk unavailable'); };
    await call('POST', `${base}/rollback/code`, zip, 500);
  } finally { app.ctx.store.flush = flush; }
  assert.equal(app.ctx.data.submissions.rollback, undefined); assert.equal(fs.existsSync(app.ctx.contestDir(fresh)), false);
  await call('POST', route, Buffer.from('not a zip'), 400);
  const student = await call('POST', '/api/login', { username: 'alice', password: 'p' });
  await call('POST', route, zip, 403, student);
  await call('POST', base, { ...past, name: 'upcoming', startTime: Date.now() + 60000, endTime: Date.now() + 3600000 });
  await call('POST', `${base}/upcoming/code`, zip, 409);
});

test('tags can be renamed, deleted and applied in bulk; several tags match all or any of them; select-all spans every page', async t => {
  const f = await fixture(t), { call, group, other } = f;
  const evening = await call('POST', tags, { name: '晚练' }), mock = await call('POST', tags, { name: '模拟' });
  await call('POST', tags, { name: ' 晚练 ' }, 409);
  await call('POST', base, { ...past, name: 'Round-01', title: '图论集训', groups: [group], tags: [evening.id, mock.id] });
  await call('POST', base, { ...past, name: 'Round-02', title: '图论集训', groups: [other], tags: [evening.id] });
  await call('POST', base, { ...past, name: 'Open', tags: [mock.id] });
  await call('PUT', tags + '/' + evening.id, { name: '夜场' });
  await call('PUT', `${base}/Open`, { tags: ['missing'] }, 400);
  await f.restart();
  assert.deepEqual((await call('GET', tags)).map(t => [t.name, t.contests]), [['夜场', 2], ['模拟', 2]]);
  const query = params => base + '?' + new URLSearchParams(params);
  const page = await call('GET', query({ q: 'roun 图论 夜', tag: evening.id, group, linked: 'no', pageSize: 1, page: 2 }));
  assert.deepEqual([page.total, page.page, page.contests[0].tags], [1, 1, [evening.id, mock.id]]);
  const both = `${base}?tag=${evening.id}&tag=${mock.id}`;
  assert.equal((await call('GET', both)).total, 1);
  await call('PUT', '/api/admin/settings', { contestTagMatch: 'any' });
  assert.equal((await call('GET', both)).total, 3);
  await call('PUT', '/api/admin/settings', { contestTagMatch: 'some' }, 400);
  assert.deepEqual((await call('GET', both + '&ids=1&pageSize=1')).ids.sort(), ['Open', 'Round-01', 'Round-02']);
  // bulk changes apply to every selected contest or to none
  await call('POST', tags + '/apply', { contests: ['Open', 'nope'], add: [evening.id] }, 404);
  assert.deepEqual(f.app.ctx.contest('Open').tags, [mock.id]);
  await call('POST', tags + '/apply', { contests: ['Open', 'Round-02'], add: [evening.id], remove: [mock.id] });
  assert.deepEqual([f.app.ctx.contest('Open').tags, f.app.ctx.contest('Round-02').tags], [[evening.id], [evening.id]]);
  await call('POST', '/api/admin/contest-presets', { name: 'p', config: { startClock: '08:00', durationMinutes: 60, earlyMinutes: 5, downZipReleaseMinutes: 5,
    passwordReleaseMinutes: 0, strict: true, groups: [], tags: [mock.id, evening.id], subFolder: false, folderFormat: '{name}' } });
  await call('DELETE', tags + '/' + mock.id);
  assert.deepEqual(f.app.ctx.contest('Round-01').tags, [evening.id]);
  assert.deepEqual(f.app.ctx.data.contestPresets[0].config.tags, [evening.id]);
  const student = await call('POST', '/api/login', { username: 'alice', password: 'p' });
  const visible = await call('GET', '/api/contests?tag=' + evening.id, undefined, 200, student);
  assert.deepEqual(visible.contests.map(c => c.id).sort(), ['Open', 'Round-01']);
  assert.equal(visible.tags.find(t => t.id === evening.id).name, '夜场');
  assert.equal(visible.tagMatch, 'any'); // contestants see the same matching rule
  await call('PUT', tags + '/' + evening.id, { name: 'no' }, 403, student);
  await call('POST', tags + '/apply', { contests: ['Open'], remove: [evening.id] }, 403, student);
});

test('statistics use the stored results in contest order, count zeros, skip absences and report contests without results', async t => {
  const { app, call, group, lemon } = await fixture(t);
  lemon.remote.A = { name: 'A', tasks: [{ sourceFileName: 'sum' }], contestants: [person('甲', 100), person('bob', 0), person('carol', -1), person('丁', 100)] };
  lemon.remote.B = { name: 'B', tasks: [{ sourceFileName: 'sum' }], contestants: [person('alice', 20), person('丙', 40)] };
  lemon.remote.C = { name: 'C', tasks: [{ sourceFileName: 'sum' }], contestants: [person('alice', 0), person('bob', 0)] };
  const day = 86400000, order = { A: 0, B: 1, C: 2 };
  for (const name of ['B', 'A', 'C'])
    await call('POST', base, { ...past, startTime: past.startTime + order[name] * day, endTime: past.endTime + order[name] * day, name, groups: [group], lemon: { contest: name } });
  await call('POST', base, { ...past, name: 'unlinked' });
  for (const name of ['A', 'B']) await call('POST', `${base}/${name}/results`);
  const result = await call('GET', '/api/admin/statistics?contest=B&contest=A&contest=C&contest=unlinked&contest=A');
  assert.deepEqual(result.contests.map(c => [c.name, c.linked, !!c.fetchedAt]), [['A', true, true], ['unlinked', false, false], ['B', true, true], ['C', true, false]]);
  assert.equal(result.method, 'z');
  assert.deepEqual(result.rows.map(r => r.username), ['carol', 'alice', 'bob']);
  const [, alice, bob] = result.rows;
  assert.deepEqual(alice.scores, [{ score: 100, z: 1, percent: 100 }, null, { score: 20, z: -1, percent: 50 }, null]);
  assert.deepEqual([alice.total, alice.average, alice.meanZ, alice.meanPercent, alice.variance, alice.deviation], [120, 60, 0, 75, 1600, 40]);
  assert.deepEqual([bob.count, bob.total, bob.scores[2]], [1, 0, null]);
  assert.equal(result.contests[0].unmatched, 1);
  await call('POST', `${base}/C/results`);
  const tied = await call('GET', '/api/admin/statistics?contest=C');
  assert.ok(tied.rows.every(r => r.meanZ === 0 && r.meanPercent === 0 && r.deviation === 0));
  await call('PUT', '/api/admin/settings', { statisticsMethod: 'percent' });
  assert.equal((await call('GET', '/api/admin/statistics?contest=A')).method, 'percent');
  // the stored results stay available when LemonServer is offline
  app.ctx.lemon.client.call = async () => { throw Error('offline'); };
  assert.deepEqual((await call('GET', '/api/admin/statistics?contest=A')).rows.map(r => r.username), ['alice', 'bob']);
  await call('GET', '/api/admin/statistics', undefined, 400);
  await call('GET', '/api/admin/statistics?contest=nope', undefined, 404);
  const student = await call('POST', '/api/login', { username: 'alice', password: 'p' });
  await call('GET', '/api/admin/statistics?contest=A', undefined, 403, student);
});

test('statistics can count one group only, which also sets each contest mean, deviation and top score', async t => {
  const { call, group, other, lemon } = await fixture(t);
  lemon.remote.D = { name: 'D', tasks: [{ sourceFileName: 'sum' }], contestants: [person('alice', 100), person('bob', 50), person('other', 0)] };
  await call('POST', base, { ...past, name: 'D', lemon: { contest: 'D' } });
  await call('POST', `${base}/D/results`);
  const everyone = await call('GET', '/api/admin/statistics?contest=D');
  assert.deepEqual([everyone.group, everyone.rows.map(r => r.username), everyone.contests[0].count, everyone.contests[0].mean], [null, ['alice', 'bob', 'other'], 3, 50]);
  const mine = await call('GET', `/api/admin/statistics?contest=D&group=${group}`);
  assert.deepEqual([mine.group, mine.rows.map(r => r.username)], [group, ['alice', 'bob']]);
  assert.deepEqual([mine.contests[0].count, mine.contests[0].mean, mine.contests[0].deviation, mine.contests[0].max], [2, 75, 25, 100]);
  assert.deepEqual(mine.rows.map(r => r.scores[0]), [{ score: 100, z: 1, percent: 100 }, { score: 50, z: -1, percent: 50 }]);
  const alone = await call('GET', `/api/admin/statistics?contest=D&group=${other}`);
  assert.deepEqual(alone.rows.map(r => [r.username, r.meanZ, r.meanPercent]), [['other', 0, 0]]);
  await call('GET', '/api/admin/statistics?contest=D&group=999', undefined, 404);
  await call('GET', '/api/admin/statistics?contest=D&group=abc', undefined, 404);
});
