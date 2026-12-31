// Browser regressions: login layout, contest editing and timed material publication.
// Uses an installed Chromium browser (CHROME_BIN can override auto-detection).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { promises as fs, existsSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { contestFolders } from '../src/folder-names.js';
import { createZip } from '../src/zip.js';

const browserPath = process.env.CHROME_BIN || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(existsSync);
assert.ok(browserPath, 'Install Chromium or set CHROME_BIN to run the browser regression');
const home = await fs.mkdtemp(path.join(os.tmpdir(), 'codehub-layout-'));
const app = createApp({ dataDir: path.join(home, 'data'), log() {} });
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${app.server.address().port}`;
const portProbe = net.createServer();
await new Promise(resolve => portProbe.listen(0, '127.0.0.1', resolve));
const port = portProbe.address().port;
await new Promise(resolve => portProbe.close(resolve));
const browser = spawn(browserPath, ['--headless', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(home, 'browser')}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let browserError = '';
browser.stderr.on('data', data => { browserError = (browserError + data).slice(-8192); });
browser.on('error', error => { browserError += error.message; });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const alphaCode = '// 测试😀\r\n' + Array.from({ length: 48 }, (_, i) => `\t// line ${i + 1}`).join('\r\n') + '\r\n\r\n';
let socket, send;
try {
  let targets;
  for (let i = 0; i < 300 && !targets?.some(t => t.type === 'page'); i++) {
    if (browser.exitCode !== null || browser.signalCode !== null) break;
    targets = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1000) }).then(r => r.json()).catch(() => null);
    if (!targets?.some(t => t.type === 'page')) await delay(100);
  }
  assert.ok(targets?.some(t => t.type === 'page'), `Chromium did not start (${browserPath}; exit ${browser.exitCode}; signal ${browser.signalCode}):\n${browserError}`);
  socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
  let id = 0;
  const requests = new Map();
  socket.addEventListener('message', event => {
    const response = JSON.parse(event.data), request = requests.get(response.id);
    if (!request) return;
    requests.delete(response.id);
    if (response.error) request.reject(new Error(JSON.stringify(response.error))); else request.resolve(response.result);
  });
  send = (method, params = {}) => new Promise((resolve, reject) => { requests.set(++id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const wait = async expression => {
    for (let i = 0; i < 240; i++) { if (await evaluate(expression)) return; await delay(50); }
    const page = await evaluate(`location.hash + '\\n' + (document.querySelector('main')?.innerText || document.body.innerText).slice(0, 1500)`).catch(() => '');
    throw new Error('Browser condition timed out: ' + expression + '\n--- page ---\n' + page);
  };
  // A real mouse click in the middle of the element; modifiers: 2 Ctrl, 8 Shift.
  const press = async (selector, modifiers = 0) => {
    const at = await evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', buttons: 1, clickCount: 1, modifiers });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', buttons: 0, clickCount: 1, modifiers });
  };
  const copyFromViewer = async mode => {
    await wait('!!document.querySelector(".overlay .editor pre")');
    const lastLine = await evaluate(`(() => {
      const pre=document.querySelector('.overlay .editor pre'), gutter=document.querySelector('.overlay .gutter');
      pre.scrollTop=pre.scrollHeight;pre.dispatchEvent(new Event('scroll'));
      const text=gutter.firstChild,range=document.createRange();range.setStart(text,text.textContent.lastIndexOf('\\n')+1);range.setEnd(text,text.length);
      const line=range.getBoundingClientRect(),box=gutter.getBoundingClientRect();return {bottom:line.bottom,visibleBottom:box.bottom,top:line.top,visibleTop:box.top};
    })()`);
    assert.ok(lastLine.bottom <= lastLine.visibleBottom + 1 && lastLine.top >= lastLine.visibleTop - 1, `the trailing empty line must be fully visible: ${JSON.stringify(lastLine)}`);
    assert.ok(await evaluate(`[...document.querySelectorAll('.overlay button')].some(button=>button.textContent==='复制代码')`), 'the code viewer must have a copy button');
    await evaluate(`(() => {
      window.clipboardOriginal ||= {descriptor:Object.getOwnPropertyDescriptor(navigator,'clipboard'),exec:document.execCommand};
      window.copiedCode=null;
      const mode=${JSON.stringify(mode)};
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:mode==='insecure'?undefined:{writeText:async text=>{if(mode!=='modern')throw new Error('permission denied');window.copiedCode=text;}}});
      document.execCommand=command=>{if(mode==='failed')return false;if(command==='copy'){window.copiedCode=document.activeElement.value;return true;}return false;};
      [...document.querySelectorAll('.overlay button')].find(button=>button.textContent==='复制代码').click();
    })()`);
    if (mode === 'failed') {
      await wait(`document.querySelector('.toasts').textContent.includes('复制失败')`);
      assert.equal(await evaluate('window.copiedCode'), null);
    } else {
      await wait('window.copiedCode !== null');
      assert.equal((await evaluate('window.copiedCode')).replace(/\r\n/g, '\n'), alphaCode.replace(/\r\n/g, '\n'));
    }
    assert.equal(await evaluate(`document.querySelector('.overlay .editor pre').textContent`), alphaCode);
    assert.ok(await evaluate(`!!document.querySelector('.overlay')`), 'copying must keep the viewer open');
    assert.equal(await evaluate(`document.querySelectorAll('textarea[data-clipboard-copy]').length`), 0);
    await wait(`[...document.querySelectorAll('.overlay button')].some(button=>button.textContent==='复制代码' && !button.disabled)`);
  };
  await send('Page.enable');
  await send('Page.navigate', { url: origin + '/#/login' });
  for (let i = 0; i < 100 && !await evaluate('!!document.querySelector(".login")'); i++) await delay(50);
  assert.ok(await evaluate('!!document.querySelector(".login")'));
  for (const [width, height] of [[1366, 768], [1280, 720], [1024, 600], [800, 450], [390, 844]]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    const dimensions = await evaluate(`(() => { const d=document.documentElement; const f=document.querySelector('.footer').getBoundingClientRect(); return {viewport: innerHeight, scroll: d.scrollHeight, width: d.scrollWidth, footerBottom:f.bottom}; })()`);
    assert.ok(dimensions.scroll <= height + 1, `${width}x${height}: unexpected vertical scrollbar: ${JSON.stringify(dimensions)}`);
    assert.ok(dimensions.width <= width + 1, `${width}x${height}: unexpected horizontal scrollbar`);
    assert.ok(dimensions.footerBottom <= height + 1, 'footer must fit the viewport');
    console.log(`PASS login fits ${width}x${height}`);
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 800, height: 240, deviceScaleFactor: 1, mobile: false });
  const small = await evaluate(`(() => {const login=document.querySelector('.login');const button=login.querySelector('button.primary');button.scrollIntoView();const r=button.getBoundingClientRect();return {height:document.documentElement.scrollHeight, buttonTop:r.top, buttonBottom:r.bottom, position:getComputedStyle(button).position};})()`);
  assert.ok(small.height > 240, 'short windows must scroll instead of clipping the form');
  assert.ok(small.buttonTop >= 0 && small.buttonBottom <= 241, 'login button must remain reachable');
  console.log('PASS short login viewport stays scrollable and usable');
  for (const manual of [false, true]) {
    await evaluate(`S.status.manual=${manual};renderLogin()`);
    const gaps = await evaluate(`(() => {const items=[...document.querySelectorAll('.login .stack > *')].map(el=>el.getBoundingClientRect());return items.slice(1).map((r,i)=>Math.round((r.top-items[i].bottom)*10)/10);})()`);
    assert.ok(gaps.every(gap => Math.abs(gap - gaps[0]) < 0.6), `login fields and button must be evenly spaced: ${gaps}`);
  }
  await evaluate('S.status.manual=false;renderLogin()');
  console.log('PASS login fields and button are evenly spaced');
  await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 600, deviceScaleFactor: 1, mobile: false });
  await evaluate(`document.querySelector('.login input[type=text]').value='admin';document.querySelector('.login input[type=password]').value='123456';document.querySelector('form.login').requestSubmit()`);
  for (let i = 0; i < 200 && !await evaluate('!!document.querySelector(".user-btn")'); i++) await delay(25);
  assert.equal(await evaluate('document.querySelector("#app").classList.contains("login-page")'), false, 'signed-in pages must not inherit login layout');
  // Keep the whole row under the pointer and retain capture while crossing multiple rows.
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const dragId = await evaluate(`(async()=> (await api('POST','/api/admin/contests',{name:'ui-drag',startTime:Date.now()+3600000,endTime:Date.now()+7200000,problems:['one','two','three','four'].map(name=>({name}))})).id)()`);
  await evaluate(`location.hash='#/admin/c/${dragId}/edit'`);
  await wait('document.querySelectorAll(".prow").length === 4');
  const grab = async index => {
    const pos = await evaluate(`(()=>{document.querySelector('.problem-rows').scrollIntoView({block:'center'});window.draggedRow=document.querySelectorAll('.prow')[${index}];const r=window.draggedRow.getBoundingClientRect(),h=window.draggedRow.querySelector('.drag-handle').getBoundingClientRect();return {x:h.left+h.width/2,y:h.top+h.height/2,top:r.top,height:r.height};})()`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', buttons: 1, clickCount: 1 });
    return pos;
  };
  const firstGrab = await grab(0);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: firstGrab.x, y: firstGrab.y + 15, button: 'left', buttons: 1 });
  assert.ok(Math.abs(await evaluate('window.draggedRow.getBoundingClientRect().top') - firstGrab.top - 15) < 2, 'the entire dragged row must follow the pointer, even before crossing another row');
  const bottom = await evaluate(`(()=>{const r=document.querySelector('.problem-rows').getBoundingClientRect();return r.bottom-2;})()`);
  for (let step = 1; step <= 16; step++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: firstGrab.x, y: firstGrab.y + (bottom - firstGrab.y) * step / 16, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: firstGrab.x, y: bottom, button: 'left', buttons: 0, clickCount: 1 });
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.prow')].map(row=>row.querySelector('input').value)`), ['two', 'three', 'four', 'one']);
  assert.equal(await evaluate(`!!document.querySelector('.sorting,.prow.dragging')`), false, 'finishing a drag must clear its visual state');
  assert.equal(await evaluate(`getComputedStyle(window.draggedRow).opacity`), '1', 'the row must not stay grey after dropping');
  const secondGrab = await grab(3), top = await evaluate(`document.querySelector('.problem-rows').getBoundingClientRect().top + 2`);
  for (let step = 1; step <= 16; step++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: secondGrab.x, y: secondGrab.y + (top - secondGrab.y) * step / 16, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: secondGrab.x, y: top, button: 'left', buttons: 0, clickCount: 1 });
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.prow')].map(row=>row.querySelector('input').value)`), ['one', 'two', 'three', 'four'], 'a second drag must work immediately without an extra click');
  const canceled = await grab(0);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: canceled.x, y: bottom, button: 'left', buttons: 1 });
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))`);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: canceled.x, y: bottom, button: 'left', buttons: 0, clickCount: 1 });
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.prow')].map(row=>row.querySelector('input').value)`), ['one', 'two', 'three', 'four'], 'canceling a drag must restore the original order');
  assert.equal(await evaluate(`!!document.querySelector('.sorting,.prow.dragging,.prow-placeholder')`), false);
  await evaluate(`document.querySelector('.page-head button.primary').click()`);
  await wait(`location.hash === '#/admin/c/${dragId}'`);
  assert.deepEqual(app.ctx.contest(dragId).problems.map(problem => problem.name), ['one', 'two', 'three', 'four']);
  await evaluate(`api('DELETE','/api/admin/contests/${dragId}')`);
  console.log('PASS whole-row dragging, multi-row moves and immediate re-grabbing');
  await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 600, deviceScaleFactor: 1, mobile: false });
  const contestId = await evaluate(`(async () => {
    const call=async (url,body)=>{const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-CodeHub':'1'},body:JSON.stringify(body)});if(!r.ok)throw new Error('Fixture HTTP '+r.status);return r.json();};
    await call('/api/admin/users/import',{text:'alice,test-password'});
    return (await call('/api/admin/contests',{name:'ui-rename',startTime:Date.now()+3600000,endTime:Date.now()+7200000,problems:[{name:'alpha'},{name:'beta'}]})).id;
  })()`);
  const contest = app.ctx.contest(contestId), user = app.ctx.data.users.find(u => u.username === 'alice');
  const submissions = { alpha: { time: Date.now(), size: Buffer.byteLength(alphaCode), count: 2, lang: 'C++' }, beta: { time: Date.now(), size: 6, count: 1, lang: 'C++' } };
  app.ctx.data.submissions[contestId] = { [user.id]: submissions };
  await fs.mkdir(path.dirname(app.ctx.submissionFile(contest, 'alice', 'alpha')), { recursive: true });
  await fs.writeFile(app.ctx.submissionFile(contest, 'alice', 'alpha'), alphaCode);
  await fs.writeFile(app.ctx.submissionFile(contest, 'alice', 'beta'), 'beta!\n');
  await evaluate(`location.hash='#/admin/c/${contestId}/edit'`);
  for (let i = 0; i < 200 && !await evaluate('document.querySelectorAll(".prow").length === 2'); i++) await delay(25);
  await evaluate(`(() => {
    const rows=document.querySelectorAll('.prow');
    for(const [i,name] of ['new-alpha','new-beta'].entries()){const input=rows[i].querySelector('input');input.value=name;input.dispatchEvent(new Event('input',{bubbles:true}));}
  })()`);
  // Drag the second row's handle above the first one with real mouse input.
  const dragPoints = await evaluate(`(() => {
    document.querySelector('.problem-rows').scrollIntoView({block:'center'});
    const [a,b]=[...document.querySelectorAll('.prow')].map(row=>row.getBoundingClientRect());
    const handle=document.querySelectorAll('.prow .drag-handle')[1].getBoundingClientRect();
    return {x:handle.left+handle.width/2,y:handle.top+handle.height/2,targetY:a.top+2};
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragPoints.x, y: dragPoints.y, button: 'left', buttons: 1, clickCount: 1 });
  for (const y of [dragPoints.y - 10, dragPoints.targetY + 6, dragPoints.targetY])
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragPoints.x, y, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragPoints.x, y: dragPoints.targetY, button: 'left', buttons: 0, clickCount: 1 });
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.prow')].map(row=>[row.querySelector('.idx').textContent,row.querySelectorAll('input')[0].value,row.querySelectorAll('input')[1].value])`),
    [['1', 'new-beta', ''], ['2', 'new-alpha', '']], 'dragging must reorder rows without bringing back the old names as display titles');
  // Keyboard on the handle moves the row too; move it down and back up again.
  await evaluate(`document.querySelectorAll('.prow .drag-handle')[0].dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))`);
  await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}))`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.prow')].map(row=>row.querySelector('input').value)`), ['new-beta', 'new-alpha']);
  await evaluate(`document.querySelector('.page-head button.primary').click()`);
  for (let i = 0; i < 200 && contest.problems[0].name !== 'new-beta'; i++) await delay(25);
  assert.deepEqual(contest.problems.map(p => p.name), ['new-beta', 'new-alpha']);
  assert.equal(await fs.readFile(app.ctx.submissionFile(contest, 'alice', 'new-alpha'), 'utf8'), alphaCode);
  assert.equal(await fs.readFile(app.ctx.submissionFile(contest, 'alice', 'new-beta'), 'utf8'), 'beta!\n');
  assert.equal(app.ctx.data.submissions[contestId][user.id]['new-alpha'].count, 2);
  assert.deepEqual(contest.problems.map(p => p.title), ['new-beta', 'new-alpha'], 'renamed problems without a custom title must not keep the old name');
  console.log('PASS contest editor renames the corresponding submissions after reordering');
  for (let i = 0; i < 200 && !await evaluate(`location.hash === '#/admin/c/${contestId}' && !!document.querySelector('.user-btn')`); i++) await delay(25);

  await evaluate(`api('POST','/api/admin/users/import',{text:'bob,test-password,Anna\\ncharlie,test-password,Mike'})`);
  const extraUsers = app.ctx.data.users.filter(item => ['bob', 'charlie'].includes(item.username));
  const originalName = user.realName, originalRemote = app.ctx.lemon.rt(contest).remote;
  const originalStatus = app.ctx.lemon.status.bind(app.ctx.lemon);
  user.realName = 'Zoe';
  for (const extra of extraUsers) app.ctx.data.submissions[contestId][extra.id] = {
    'new-beta': { time: Date.now(), size: 6, count: 1, lang: 'C++' },
    'new-alpha': { time: Date.now(), size: 7, count: 1, lang: 'C++' },
  };
  // Real board API, with only the external judging response replaced by a deterministic fixture
  // (LemonServer names contestants by their folders).
  const folders = contestFolders(app.ctx.data, contest).names;
  app.ctx.lemon.rt(contest).remote = {
    tasks: contest.problems.map(problem => ({ sourceFileName: problem.name, totalScore: 100 })),
    contestants: [user, ...extraUsers].map(item => ({ name: folders.get(String(item.id)), tasks: (item.username === 'alice' ? [90, 10] : item.username === 'bob' ? [50, 90] : [null, null]).map(score => ({ score, judged: score !== null, compileState: 0 })) })),
  };
  app.ctx.lemon.status = async value => value.id === contestId ? { linked: true, syncing: true, configured: true, reachable: true, contest: 'fixture', history: [], link: '#' } : originalStatus(value);
  await evaluate('route()');
  await wait('!!document.querySelector("[data-sort=total]")');
  const order = () => evaluate(`[...document.querySelectorAll('tbody tr[data-user]')].map(row=>row.dataset.user)`);
  const icon = key => evaluate(`document.querySelector('[data-sort="${key}"] .sort-icon').className`);
  assert.equal(await icon('username'), 'sort-icon asc');
  assert.equal(await icon('total'), 'sort-icon');
  await evaluate(`document.querySelector('[data-sort=total]').click()`);
  assert.deepEqual(await order(), ['bob', 'alice', 'charlie']);
  assert.equal(await icon('total'), 'sort-icon desc');
  assert.equal(await icon('username'), 'sort-icon');
  await evaluate(`document.querySelector('[data-sort="problem:new-beta"]').click()`);
  assert.deepEqual(await order(), ['alice', 'bob', 'charlie']);
  await evaluate(`document.querySelector('[data-sort="problem:new-beta"]').click()`);
  assert.deepEqual(await order(), ['bob', 'alice', 'charlie']);
  await evaluate(`document.querySelector('[data-sort=realName]').click()`);
  assert.deepEqual(await order(), ['bob', 'charlie', 'alice']);
  await evaluate(`document.querySelector('[data-sort=username]').click()`);
  assert.deepEqual(await order(), ['alice', 'bob', 'charlie']);
  const cell = `[data-cell="${user.id}|new-alpha"]`;
  assert.equal(await evaluate(`!!document.querySelector('.selected, [aria-selected]') || [...document.querySelectorAll('.page-head button')].some(button=>button.textContent==='查看代码')`), false, 'the board has no cell selection');
  await evaluate(`document.querySelector(${JSON.stringify(cell)}).click()`);
  await wait('!!document.querySelector(".overlay .editor pre")');
  await evaluate(`document.querySelector('.overlay .modal-head button').click()`);
  user.realName = originalName; app.ctx.lemon.status = originalStatus; app.ctx.lemon.rt(contest).remote = originalRemote;
  app.ctx.data.users = app.ctx.data.users.filter(item => !extraUsers.includes(item));
  for (const extra of extraUsers) delete app.ctx.data.submissions[contestId][extra.id];
  await evaluate('route()');
  console.log('PASS board score/name ordering, sort indicators and click-to-view');

  await wait(`!!document.querySelector('[data-extend="${user.id}"]')`);
  for (const minutes of [15, 10]) {
    await evaluate(`document.querySelector('[data-extend="${user.id}"]').click()`);
    await wait(`!!document.querySelector('.overlay input[aria-label="延时分钟数"]')`);
    await evaluate(`document.querySelector('.overlay input[aria-label="延时分钟数"]').value=${minutes};[...document.querySelectorAll('.overlay button')].find(button=>button.textContent==='保存延时').click()`);
    await wait('!document.querySelector(".overlay")');
    assert.equal(contest.extraMinutes[user.id] || 0, minutes, 'the entered value replaces the previous extra time');
  }
  await evaluate(`api('POST','/api/admin/users/import',{text:'dora,test-password,Dora\\nerin,test-password,Erin'})`);
  await evaluate('route()');
  const dora = app.ctx.data.users.find(item => item.username === 'dora'), erin = app.ctx.data.users.find(item => item.username === 'erin');
  await wait(`!!document.querySelector('[data-pick="${dora.id}"]') && !!document.querySelector('[data-pick="${erin.id}"]')`);
  assert.equal(await evaluate(`document.querySelector('[data-show-absent]').checked`), true, 'contestants who did not join are shown by default');
  // Shift+click picks every contestant between the two clicks, in the order shown
  const pickOrder = await evaluate(`[...document.querySelectorAll('[data-pick]:not(:disabled)')].map(box=>box.dataset.pick)`);
  assert.ok(pickOrder.length >= 3, 'three contestants can be given extra time');
  await press(`[data-pick="${pickOrder[0]}"]`);
  await press(`[data-pick="${pickOrder[2]}"]`, 8);
  await wait(`document.querySelectorAll('[data-pick]:checked').length===3 && document.querySelector('.bulkbar')?.textContent.includes('已选 3 人')`);
  await evaluate(`[...document.querySelectorAll('.bulkbar button')].find(button=>button.textContent==='取消选择').click()`);
  await wait(`!document.querySelector('[data-pick]:checked')`);
  await evaluate(`document.querySelector('[data-pick-all]').click()`);
  await wait('!!document.querySelector("[data-extend-selected]")');
  await evaluate(`document.querySelector('[data-extend-selected]').click()`);
  await wait(`!!document.querySelector('.overlay input[aria-label="延时分钟数"]')`);
  await evaluate(`document.querySelector('.overlay input[aria-label="延时分钟数"]').value=7;[...document.querySelectorAll('.overlay button')].find(button=>button.textContent==='保存延时').click()`);
  await wait('!document.querySelector(".overlay")');
  assert.deepEqual([contest.extraMinutes[user.id], contest.extraMinutes[dora.id]], [7, 7]);
  await evaluate(`document.querySelector('[data-show-absent]').click()`);
  await wait(`!document.querySelector('tr[data-user="dora"]')`);
  assert.ok(await evaluate(`!!document.querySelector('tr[data-user="alice"]')`), 'joined contestants stay visible');
  await evaluate(`document.querySelector('[data-show-absent]').click()`);
  await wait(`!!document.querySelector('tr[data-user="dora"]')`);
  app.ctx.data.users = app.ctx.data.users.filter(item => item !== dora && item !== erin);
  delete contest.extraMinutes[user.id]; delete contest.extraMinutes[dora.id]; delete contest.extraMinutes[erin.id];
  await evaluate('route()');
  console.log('PASS extra-time controls set values directly, with Shift ranges and in bulk, and the board can hide absent contestants');

  await evaluate(`adminSource({id:${JSON.stringify(contestId)}},{id:${user.id},username:'alice'},{name:'new-alpha'})`);
  await copyFromViewer('modern');
  await copyFromViewer('denied');
  await evaluate(`document.querySelector('.overlay .modal-head button').click()`);
  console.log('PASS admin code copy uses the clipboard and falls back when permission is denied');

  await evaluate(`location.hash='#/admin/c/${contestId}/edit'`);
  await wait('!!document.querySelector("input[name=downZipReleaseMinutes]")');
  await evaluate(`(() => {const input=document.querySelector('input[name=downZipReleaseMinutes]');input.value='31';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.page-head button.primary').click();})()`);
  await wait('document.querySelector(".toasts").textContent.includes("须满足")');
  assert.equal(contest.downZipReleaseMinutes, 30, 'invalid order must not save');
  await evaluate(`(() => {
    for(const [name,value] of Object.entries({earlyMinutes:30,downZipReleaseMinutes:20,passwordReleaseMinutes:10,downZipPassword:'ui-release-secret'})) {
      const input=document.querySelector('input[name='+name+']');input.value=String(value);input.dispatchEvent(new Event('input',{bubbles:true}));
    }
    pickFile=async()=>new File(['PK-ui-material'], 'down.zip', {type:'application/zip'});
    [...document.querySelectorAll('button')].find(button=>button.textContent==='上传').click();
  })()`);
  await wait('document.querySelector("main").textContent.includes("保存后上传")');
  assert.equal(contest.downZip, null, 'choosing a file must not upload under the old schedule');
  await evaluate(`document.querySelector('.page-head button.primary').click()`);
  for (let i = 0; i < 240 && !contest.downZip; i++) await delay(25);
  assert.ok(contest.downZip, 'the chosen file must upload after saving');
  assert.deepEqual([contest.downZipReleaseMinutes, contest.passwordReleaseMinutes], [20, 10]);
  assert.equal(await fs.readFile(app.ctx.downZipFile(contest), 'utf8'), 'PK-ui-material');
  await wait(`location.hash === '#/admin/c/${contestId}' && !!document.querySelector('.user-btn')`);
  console.log('PASS material settings reject invalid order and save before uploading');

  const contestsBeforeCreate = app.ctx.data.contests.length;
  await evaluate(`location.hash='#/admin/new'`);
  await wait('!!document.querySelector(".prow input")');
  await evaluate(`(() => {
    const set=(input,value)=>{input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));};
    set(document.querySelector('input[placeholder^="作为文件夹名"]'),'ui-create-release');
    set(document.querySelector('.prow input'),'sum');
    set(document.querySelector('input[name=downZipReleaseMinutes]'),'20');
    set(document.querySelector('input[name=passwordReleaseMinutes]'),'10');
    set(document.querySelector('input[name=downZipPassword]'),'new-secret');
    [...document.querySelectorAll('button')].find(button=>button.textContent==='上传').click();
  })()`);
  await wait('document.querySelector("main").textContent.includes("保存后上传")');
  assert.equal(app.ctx.data.contests.length, contestsBeforeCreate, 'choosing a file must not create a contest');
  await evaluate(`(() => {
    const original=window.fetch;
    window.fetch=async (...args)=>{
      if(typeof args[0]==='string' && args[0].includes('/downzip?')) {
        window.fetch=original;
        return new Response(JSON.stringify({error:'fixture upload failure'}),{status:503,headers:{'Content-Type':'application/json'}});
      }
      return original(...args);
    };
    document.querySelector('.page-head button.primary').click();
  })()`);
  await wait('document.querySelector(".toasts").textContent.includes("fixture upload failure")');
  const createdContest = app.ctx.data.contests.find(c => c.name === 'ui-create-release');
  assert.ok(createdContest);
  assert.equal(createdContest.downZip, null);
  await evaluate(`document.querySelector('.page-head button.primary').click()`);
  await wait(`location.hash === '#/admin/c/${createdContest.id}'`);
  assert.equal(app.ctx.data.contests.length, contestsBeforeCreate + 1, 'retry must not create a duplicate contest');
  assert.ok(createdContest.downZip, 'the prepared file must upload when the save is retried');
  console.log('PASS new contest can prepare a ZIP/password and retry a failed upload');

  // A request of the admin that is answered (401) only after the next user signed in must not sign that user out.
  await evaluate(`(()=>{const original=window.fetch;window.fetch=(url,options)=>{if(String(url).includes('/api/admin/settings')){window.fetch=original;
    return new Promise(resolve=>{window.releaseLateAnswer=()=>resolve(new Response('{"error":"请先登录"}',{status:401,headers:{'Content-Type':'application/json'}}));});}
    return original(url,options);};api('GET','/api/admin/settings').catch(()=>{});})()`);
  await evaluate(`document.querySelector('.user-btn').click();[...document.querySelectorAll('.menu .item')].find(e=>e.textContent.includes('退出登录')).click()`);
  for (let i = 0; i < 200 && !await evaluate('!!document.querySelector(".login")'); i++) await delay(25);
  assert.equal(await evaluate('document.querySelector("#app").classList.contains("login-page")'), true);
  assert.ok(await evaluate('document.documentElement.scrollHeight <= 601'));
  console.log('PASS login/logout restores the correct page layout');

  contest.startTime = Date.now() + 25 * 60000;
  contest.endTime = contest.startTime + 3600000;
  await evaluate(`document.querySelector('.login input[type=text]').value='alice';document.querySelector('.login input[type=password]').value='test-password';document.querySelector('form.login').requestSubmit()`);
  await wait('!!document.querySelector(".user-btn") && !document.querySelector(".login")');
  await evaluate('window.releaseLateAnswer()');
  await delay(150);
  assert.equal(await evaluate('S.status.user?.username'), 'alice', 'a late answer to the previous user keeps the next one signed in');
  assert.ok(await evaluate('!document.querySelector(".login")'));
  await evaluate(`location.hash='#/c/${contestId}'`);
  await wait('!!document.querySelector("[data-material=downzip]")');
  assert.ok(await evaluate('!!document.querySelector("[data-problems-pending]")'));
  assert.equal(await evaluate(`document.body.textContent.includes('new-alpha') || !!document.querySelector('.problem .title')`), false);
  assert.ok(await evaluate(`document.querySelector('[data-material=downzip]').textContent.includes('待下发')`));
  assert.ok(await evaluate(`document.querySelector('[data-material=password]').textContent.includes('待公布')`));
  assert.equal(await evaluate(`!!document.querySelector('[data-material=downzip] a') || document.body.textContent.includes('ui-release-secret')`), false);
  // No reload or click: the open page must pick up both releases while still before the start.
  contest.startTime = Date.now() + 20 * 60000 + 1800;
  await wait('!!document.querySelector("[data-material=downzip] a")');
  assert.ok(await evaluate(`document.querySelector('[data-material=password]').textContent.includes('待公布')`));
  assert.ok(await evaluate('!!document.querySelector("[data-problems-pending]")'));
  contest.startTime = Date.now() + 10 * 60000 + 1800;
  await wait(`document.querySelector('[data-material=password]').textContent === 'ui-release-secret'`);
  assert.equal(await evaluate(`document.querySelector('.countdown .lbl').textContent`), '距离开始');
  await wait('document.querySelectorAll(".problem .title").length === 2');
  assert.equal(await evaluate('!!document.querySelector("[data-problems-pending]")'), false);
  await evaluate(`(() => {const card=[...document.querySelectorAll('.problem')].find(item=>item.querySelector('.title').textContent.includes('new-alpha'));[...card.querySelectorAll('button')].find(button=>button.textContent==='查看代码').click();})()`);
  await copyFromViewer('insecure');
  await copyFromViewer('failed');
  await evaluate(`document.querySelector('.overlay .modal-head button').click()`);
  console.log('PASS contestant code copy supports HTTP fallback and reports failure without losing the code');

  contest.startTime = Date.now() + 15 * 60000;
  contest.downZipPassword = '';
  await evaluate(`[...document.querySelectorAll('button')].find(button=>button.textContent==='刷新页面').click()`);
  await wait('!!document.querySelector("[data-problems-pending]")');
  assert.equal(await evaluate(`document.querySelector('[data-material=password]').textContent`), '未设置密码');
  contest.startTime = Date.now() + 10 * 60000 + 1800;
  await wait('document.querySelectorAll(".problem .title").length === 2');
  assert.equal(await evaluate(`document.querySelector('[data-material=password]').textContent`), '未设置密码');
  console.log('PASS problem names release automatically on the password schedule, even with no password');
  contest.downZip = null; contest.downZipPassword = '';
  await wait(`document.querySelector('[data-material=downzip]').textContent === '未设置 down.zip' && document.querySelector('[data-material=password]').textContent === '未设置密码'`);
  console.log('PASS separate pending/unset messages and automatic pre-start release');
  contest.startTime = Date.now() - 3600000; contest.endTime = Date.now() - 1000;
  contest.downZipPassword = 'history-password';
  app.ctx.lemon.publicResultsLink = async () => 'https://results.example/#/contest/public/results';
  await evaluate(`[...document.querySelectorAll('button')].find(button=>button.textContent==='刷新页面').click()`);
  await wait(`document.querySelector('.countdown .time').textContent==='已结束'`);
  assert.ok(await evaluate(`[...document.querySelectorAll('.problem .actions .primary')].every(button=>button.disabled)`));
  assert.equal(await evaluate(`document.querySelector('[data-material=password]').textContent`), 'history-password');
  assert.ok(await evaluate(`[...document.querySelectorAll('a')].some(a=>a.textContent==='查看 LemonServer 结果'&&a.href.startsWith('https://results.example/'))`));
  assert.ok(await evaluate(`[...document.querySelectorAll('.problem button')].some(button=>button.textContent==='查看代码'&&!button.disabled)`));
  contest.extraMinutes[user.id] = 15;
  await evaluate(`[...document.querySelectorAll('button')].find(button=>button.textContent==='刷新页面').click()`);
  await wait(`document.querySelector('.countdown .lbl').textContent==='距离结束'`);
  assert.ok(await evaluate(`document.body.textContent.includes('已增加 15 分钟')`));
  console.log('PASS read-only history, public results link and extended contestant countdown');

  delete contest.extraMinutes[user.id];
  (app.ctx.data.finished[contestId] ??= {})[user.id] = Date.now() - 10000;
  await evaluate(`route()`);
  await wait(`document.querySelector('.countdown .time')?.textContent==='已结束'`);
  assert.equal(await evaluate('!!document.querySelector(".finished-note")'), false);
  assert.ok(await evaluate(`parseFloat(getComputedStyle(document.querySelector('.countdown .time')).fontSize)>=28`));

  let adminCookie = '';
  const adminApi = async (method, endpoint, body) => {
    const response = await fetch(origin + endpoint, { method, headers: { 'Content-Type': 'application/json', 'X-CodeHub': '1', Cookie: adminCookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (response.headers.has('set-cookie')) adminCookie = response.headers.get('set-cookie').split(';')[0];
    const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value;
  };
  await adminApi('POST', '/api/login', { username: 'admin', password: '123456' });
  const entry = await adminApi('POST', '/api/admin/contests', { name: 'ui-entry', title: '确认参赛测试', startTime: Date.now() + 600000, endTime: Date.now() + 4200000, problems: [{ name: 'hidden-task' }], downZipPassword: 'do-not-show-before-joining' });
  await evaluate(`location.hash='#/c/${entry.id}'`);
  await wait(`!!document.querySelector('[data-join-confirmation="${entry.id}"]')`);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'));
  await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 600, deviceScaleFactor: 1, mobile: false });
  assert.ok(await evaluate(`document.querySelector('.join-confirmation').textContent.includes('严格模式') && document.querySelector('.join-confirmation').textContent.includes('60 分钟')`));
  assert.equal(await evaluate(`document.body.textContent.includes('do-not-show-before-joining') || document.body.textContent.includes('hidden-task')`), false);
  await evaluate(`document.querySelector('[data-decline-contest]').click()`);
  await wait(`location.hash==='#/' && !!document.querySelector('.contest-list')`);
  assert.equal(app.ctx.data.participants[entry.id], undefined);
  await evaluate(`location.hash='#/c/${entry.id}'`);
  await wait(`!!document.querySelector('[data-join-contest]')`);
  await evaluate(`document.querySelector('[data-join-contest]').click()`);
  await wait(`!!document.querySelector('.countdown')`);
  assert.deepEqual(await fs.readdir(path.join(app.ctx.contestDir(entry), 'alice')), []);
  await evaluate(`location.hash='#/c/${contestId}'`);
  await wait(`document.querySelector('main')?.textContent.includes('暂时不能查看历史比赛')`);
  assert.equal(await evaluate(`!!document.querySelector('.problem,.pwd,.editor')`), false);

  const casual = await adminApi('POST', '/api/admin/contests', { name: 'ui-casual', strict: false, startTime: Date.now() + 600000, endTime: Date.now() + 4200000, problems: [{ name: 'a' }] });
  await evaluate(`location.hash='#/c/${casual.id}'`);
  await wait(`!!document.querySelector('[data-join-contest]')`);
  assert.ok(await evaluate(`document.querySelector('.join-confirmation').textContent.includes('非严格模式')`));
  await evaluate(`document.querySelector('[data-join-contest]').click()`);
  await wait(`!!document.querySelector('.countdown')`);
  assert.ok(app.ctx.data.participants[entry.id][user.id] && app.ctx.data.participants[casual.id][user.id]);
  app.ctx.contest(entry.id).startTime = Date.now() - 1000;
  await evaluate(`api('POST','/api/contests/${entry.id}/finish')`);
  await evaluate(`location.hash='#/c/${contestId}'`);
  await wait(`document.querySelector('.countdown .time')?.textContent==='已结束'`);
  await evaluate('logout()');
  await wait('!!document.querySelector(".login")');
  await send('Page.reload');
  await wait('!!document.querySelector(".login")');
  await evaluate(`document.querySelector('.login input[type=text]').value='alice';document.querySelector('.login input[type=password]').value='test-password';document.querySelector('form.login').requestSubmit()`);
  await wait(`location.hash==='#/c/${contestId}' && document.querySelector('.countdown .time')?.textContent==='已结束'`);
  assert.equal(await evaluate(`(()=>{sessionStorage.setItem('codehub.loginReturn','https://example.org/');return loginReturn();})()`), '#/');
  console.log('PASS history end label, entry confirmation, multiple contests, strict history protection and refreshed login return');

  await evaluate('logout()'); await wait('!!document.querySelector(".login")');
  await evaluate(`document.querySelector('.login input[type=text]').value='admin';document.querySelector('.login input[type=password]').value='123456';document.querySelector('form.login').requestSubmit()`);
  await wait('!!document.querySelector(".user-btn")');
  await adminApi('POST', '/api/admin/users/import', { text: 'export-a,password,甲,导出一组\nexport-b,password,乙,导出二组' });
  await evaluate(`location.hash='#/admin/users'`); await wait('!!document.querySelector("[data-export-users]")');
  await evaluate(`window.clickLink=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(!this.download)return window.clickLink.call(this);}`);
  const exportUser = app.ctx.data.users.find(item => item.username === 'export-a');
  const exportGroup = app.ctx.data.groups.find(item => item.name === '导出二组');
  await evaluate(`(()=>{const row=[...document.querySelectorAll('tbody tr')].find(row=>row.textContent.includes('export-a'));row.querySelector('input').click();const filter=document.querySelector('.toolbar select');filter.value=${JSON.stringify(String(exportGroup.id))};filter.dispatchEvent(new Event('change'));const oldFetch=window.fetch;window.fetch=(url,...args)=>{if(String(url).includes('/users/export'))window.exportedUserUrl=new URL(url,location.href).href;return oldFetch(url,...args);};document.querySelector('[data-export-users]').click();})()`);
  await wait('!!document.querySelector("select[aria-label=导出文件类型]")');
  await evaluate(`document.querySelector('select[aria-label=导出文件类型]').value='json';[...document.querySelectorAll('.overlay button')].find(button=>button.textContent==='下载').click()`);
  let exported = new URL(await evaluate('window.exportedUserUrl'));
  assert.equal(exported.searchParams.get('ids'), String(exportUser.id)); assert.equal(exported.searchParams.get('format'), 'json'); assert.equal(exported.searchParams.get('group'), null);
  await wait(`!document.querySelector('.bulkbar') && !document.querySelector('.overlay')`);
  await evaluate(`document.querySelector('[data-export-users]').click()`);
  await wait('!!document.querySelector("select[aria-label=导出文件类型]")');
  await evaluate(`[...document.querySelectorAll('.overlay button')].find(button=>button.textContent==='下载').click()`);
  exported = new URL(await evaluate('window.exportedUserUrl'));
  assert.equal(exported.searchParams.get('group'), String(exportGroup.id)); assert.equal(exported.searchParams.get('ids'), null);
  await wait(`!document.querySelector('.overlay')`);
  await evaluate(`document.querySelector('tbody input[type=checkbox]').click();[...document.querySelectorAll('.bulkbar button')].find(b=>b.textContent==='加入分组').click();`);
  await evaluate(`document.querySelector('.overlay .chip').click();const userFetch=window.fetch;window.fetch=(url,...args)=>{if(url==='/api/admin/users/batch'){window.fetch=userFetch;return Promise.resolve(new Response('{"error":"fixture"}',{status:503,headers:{'Content-Type':'application/json'}}))}return userFetch(url,...args)};document.querySelector('.overlay .modal-foot .primary').click();`);
  await wait(`document.querySelector('.toasts')?.textContent.includes('fixture') && !!document.querySelector('.bulkbar')`);
  await evaluate(`document.querySelector('.overlay .modal-foot .primary').click()`);
  await wait(`!document.querySelector('.overlay') && !document.querySelector('.bulkbar') && !document.querySelector('tbody input:checked')`);
  // Shift+click selects the listed users between two clicks; on a selected user it clears that range again
  await evaluate(`(()=>{const filter=document.querySelector('.toolbar select');filter.value='';filter.dispatchEvent(new Event('change'));})()`);
  await wait(`document.querySelectorAll('tbody input[type=checkbox]').length>=3`);
  await press('tbody tr:nth-child(1) input[type=checkbox]');
  await press('tbody tr:nth-child(3) input[type=checkbox]', 8);
  await wait(`document.querySelectorAll('tbody input:checked').length===3 && document.querySelector('.bulkbar')?.textContent.includes('已选 3 人')`);
  await press('tbody tr:nth-child(2) input[type=checkbox]', 8);
  await wait(`document.querySelectorAll('tbody input:checked').length===1 && document.querySelector('tbody tr:nth-child(1) input').checked`);
  await evaluate(`[...document.querySelectorAll('.bulkbar button')].find(button=>button.textContent==='取消选择').click()`);
  await wait(`!document.querySelector('.bulkbar')`);
  console.log('PASS completed batch operations clear users; failed operations keep the selection for retry; Shift selects ranges');
  await evaluate(`location.hash='#/admin/c/${contestId}/edit'`); await wait('document.querySelectorAll(".prow").length===2');
  assert.equal(await evaluate(`(()=>{const row=[...document.querySelectorAll('.row')].find(row=>row.querySelector('.label')?.textContent==='子文件夹');return row.querySelector('input').disabled;})()`), false);
  console.log('PASS user export selection/group precedence, format picker and editable submission layout');
  const strictInput = `([...document.querySelectorAll('.row')].find(row=>row.querySelector('.label')?.textContent==='严格模式').querySelector('input'))`;
  await evaluate(`${strictInput}.click();document.querySelector('.page-head button.primary').click()`);
  await wait(`location.hash==='#/admin/c/${contestId}'`);
  assert.equal(contest.strict, false);
  await evaluate(`location.hash='#/admin/c/${contestId}/edit'`); await wait('document.querySelectorAll(".prow").length===2');
  assert.equal(await evaluate(`${strictInput}.checked`), false);
  await evaluate(`(()=>{const transfer=new DataTransfer();transfer.items.add(new File(['PK-drop'], 'dropped.zip'));document.querySelector('main').dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,bubbles:true,cancelable:true}));})()`);
  await wait(`document.body.textContent.includes('dropped.zip') && document.body.textContent.includes('保存后上传')`);
  await evaluate(`document.querySelector('.page-head button.primary').click()`); await wait(`location.hash==='#/admin/c/${contestId}'`);
  assert.equal(await fs.readFile(app.ctx.downZipFile(contest), 'utf8'), 'PK-drop');
  await evaluate(`location.hash='#/admin/c/${contestId}/edit'`); await wait('document.querySelectorAll(".prow").length===2');
  await evaluate(`(()=>{const transfer=new DataTransfer();transfer.items.add(new File(['PK-paste'], 'pasted.zip'));document.querySelector('main').dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));})()`);
  await wait(`document.body.textContent.includes('pasted.zip')`);
  await evaluate(`document.querySelector('.page-head button.primary').click()`); await wait(`location.hash==='#/admin/c/${contestId}'`);
  assert.equal(await fs.readFile(app.ctx.downZipFile(contest), 'utf8'), 'PK-paste');
  const cohort = await adminApi('POST', '/api/admin/groups', { name: '榜单筛选组' });
  await adminApi('PUT', `/api/admin/users/${user.id}`, { groups: [cohort.id] });
  await evaluate('route()'); await wait('!!document.querySelector("select[aria-label=榜单分组]")');
  await evaluate(`(()=>{const select=document.querySelector('select[aria-label=榜单分组]');select.value=${JSON.stringify(String(cohort.id))};select.dispatchEvent(new Event('change'));})()`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('tr[data-user]')].map(row=>row.dataset.user)`), ['alice']);
  console.log('PASS strict-mode persistence, dropped/pasted down.zip and group-filtered standings');
  await evaluate(`location.hash='#/admin/c/${contestId}/edit'`); await wait('document.querySelectorAll(".prow").length===2');
  await wait(`document.querySelector('.folder-examples')?.textContent.length > 0`);
  await evaluate(`[...document.querySelectorAll('.segmented button')].find(button=>button.textContent==='自定义').click()`);
  await evaluate(`(()=>{const input=document.querySelector('input[name=folderFormat]');input.value='te{id:3}st';input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await wait(`document.querySelector('.folder-examples').textContent.includes('te001st')`);
  await evaluate(`(()=>{const input=document.querySelector('input[name=folderFormat]');input.value='te{id:0}st';input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await wait(`document.querySelector('.folder-examples .danger-text')?.textContent.includes('1–9')`);
  await evaluate(`(()=>{const input=document.querySelector('input[name=folderFormat]');input.value='te{id:3}st';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.page-head button.primary').click();})()`);
  await wait(`location.hash==='#/admin/c/${contestId}'`);
  assert.equal(contest.folderFormat, 'te{id:3}st');
  assert.ok(Object.keys(contest.folderNumbers).length > 0, 'the numbers of the contestants are stored');
  await wait(`[...document.querySelectorAll('[data-folder]')].some(element => /^te00[1-9]st$/.test(element.textContent))`);
  console.log('PASS custom folder name format with live examples, validation and stored numbers on the board');

  const setField = (selector, value, event = 'input') => evaluate(`(() => {
    const el=document.querySelector(${JSON.stringify(selector)});
    el.value=${JSON.stringify(value)}; el.dispatchEvent(new Event(${JSON.stringify(event)},{bubbles:true}));
  })()`);
  const clickText = (selector, text) => evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(el=>el.textContent.trim()===${JSON.stringify(text)}).click()`);
  const chipOn = text => evaluate(`[...document.querySelectorAll('button.chip')].find(el=>el.textContent===${JSON.stringify(text)})?.classList.contains('on')`);
  const editorName = 'input[placeholder^="作为文件夹名"]';
  const presetSelect = 'select[aria-label="比赛配置预设"]';
  const remoteNames = ['source-round', 'target-round'];
  app.ctx.data.settings.lemon = { url: 'http://fixture.invalid', publicUrl: '', apiKey: 'fixture' };
  app.ctx.lemon.client.call = async (method, endpoint) => {
    if (method === 'GET' && endpoint === '/api/contests') return { contests: remoteNames.map(name => ({ name })) };
    return { tasks: [], contestants: [] };
  };
  const presetTag = await adminApi('POST', '/api/admin/contest-tags', { name: '夜场' });
  const late = new Date(); late.setDate(late.getDate() + 3); late.setHours(23, 30, 0, 0);
  const source = await adminApi('POST', '/api/admin/contests', { name: 'ui-preset-source', startTime: +late, endTime: +late + 100 * 60000,
    earlyMinutes: 10, strict: false, subFolder: true, folderFormat: 'S{id:3}', groups: [cohort.id], tags: [presetTag.id], problems: [{ name: 'old' }, { name: 'new-alpha' }],
    downZipReleaseMinutes: 8, passwordReleaseMinutes: 4, downZipPassword: 'source-material', lemon: { contest: 'source-round', interval: 10 } });
  await evaluate(`location.hash='#/admin/c/${source.id}/edit'`);
  await wait(`document.querySelector('${editorName}')?.value==='ui-preset-source'`);
  await setField('input[name=earlyMinutes]', '12'); // unsaved: the preset takes the form as shown
  await evaluate(`document.querySelector('[data-save-preset]').click()`);
  await setField('.overlay input[aria-label="预设名称"]', '跨日晚场');
  await evaluate(`document.querySelector('.overlay .modal-foot .primary').click()`);
  await wait(`!document.querySelector('.overlay') && document.querySelector('.preset-controls [role=status]')?.textContent.includes('已存为预设')`);
  const [preset] = await adminApi('GET', '/api/admin/contest-presets');
  assert.deepEqual(preset.config, { startClock: '23:30', durationMinutes: 100, earlyMinutes: 12, downZipReleaseMinutes: 8, passwordReleaseMinutes: 4,
    strict: false, groups: [cohort.id], tags: [presetTag.id], subFolder: true, folderFormat: 'S{id:3}' });
  assert.equal(app.ctx.contest(source.id).earlyMinutes, 10, 'saving the draft as a preset must not save its contest');
  const loadPreset = async () => {
    await setField(presetSelect, preset.id, 'change');
    await evaluate(`document.querySelector('[data-load-preset]').click()`);
    await wait(`document.querySelector('.preset-controls [role=status]')?.textContent.includes('已载入')`);
  };

  await evaluate(`location.hash='#/admin/new'`);
  await wait(`document.querySelector('${editorName}')?.value==='' && !!document.querySelector('option[value="target-round"]')`);
  const targetDay = new Date(late); targetDay.setDate(targetDay.getDate() + 3);
  const targetDate = await evaluate(`toLocalInput(${+targetDay}).split('T')[0]`);
  await setField(editorName, 'ui-preset-target');
  await setField('input[placeholder="留空则同比赛名"]', '目标比赛');
  await setField('.prow input', 'own-task');
  await setField('input[type=datetime-local]', targetDate + 'T08:00', 'change');
  await setField('input[name=downZipPassword]', 'target-material');
  await setField('input[name=downZipReleaseMinutes]', '2'); await setField('input[name=passwordReleaseMinutes]', '1');
  await evaluate(`const remoteSelect=document.querySelector('option[value="target-round"]').parentElement;
    remoteSelect.value='target-round'; remoteSelect.dispatchEvent(new Event('change',{bubbles:true}));
    const drop=new DataTransfer(); drop.items.add(new File(['PK-preset-target'],'target.zip'));
    document.querySelector('main').dispatchEvent(new DragEvent('drop',{dataTransfer:drop,bubbles:true,cancelable:true}));`);
  await loadPreset();
  assert.equal(app.ctx.contest('ui-preset-target'), undefined, 'loading only changes the unsaved form');
  assert.equal(await evaluate(`document.querySelector('input[type=datetime-local]').value`), targetDate + 'T23:30');
  assert.deepEqual(await evaluate(`['earlyMinutes','downZipReleaseMinutes','passwordReleaseMinutes'].map(n=>document.querySelector('input[name='+n+']').value)`), ['12', '8', '4']);
  assert.equal(await evaluate(`${strictInput}.checked`), false);
  assert.equal(await evaluate('document.querySelector("input[name=folderFormat]").value'), 'S{id:3}');
  assert.deepEqual([await chipOn(cohort.name), await chipOn('夜场')], [true, true]);
  assert.equal(await evaluate(`remoteSelect.value`), 'target-round');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.prow input.mono')].map(i=>i.value)`), ['own-task'], 'presets never replace the problems');
  await evaluate(`document.querySelector('.page-head button.primary').click()`);
  await wait(`location.hash==='#/admin/c/ui-preset-target' && !document.querySelector('[data-load-preset]')`);
  const target = app.ctx.contest('ui-preset-target');
  assert.deepEqual([target.startTime, target.endTime], [+targetDay, +targetDay + 100 * 60000]);
  assert.deepEqual(target.problems.map(p => p.name), ['own-task']);
  assert.deepEqual([target.strict, target.groups, target.tags, target.subFolder, target.folderFormat], [false, [cohort.id], [presetTag.id], true, 'S{id:3}']);
  assert.deepEqual([target.title, target.downZip.name, target.downZipPassword, target.earlyMinutes, target.downZipReleaseMinutes, target.passwordReleaseMinutes,
    target.lemon.contest, target.lemon.interval], ['目标比赛', 'target.zip', 'target-material', 12, 8, 4, 'target-round', null]);
  assert.equal(await fs.readFile(app.ctx.downZipFile(target), 'utf8'), 'PK-preset-target');

  const originalTimes = [contest.startTime, contest.endTime];
  const originalProblems = structuredClone(contest.problems), originalSubs = structuredClone(app.ctx.data.submissions[contest.id]);
  await evaluate(`location.hash='#/admin/c/${contestId}/edit'`);
  await wait(`document.querySelector('${editorName}')?.value===${JSON.stringify(contestId)}`);
  await loadPreset();
  assert.ok(await evaluate(`document.querySelector('.preset-controls [role=status]').textContent.includes('起止时间不变')`));
  assert.deepEqual(contest.problems, originalProblems, 'loading does not autosave an existing contest either');
  await evaluate(`document.querySelector('.page-head button.primary').click()`);
  await wait(`location.hash==='#/admin/c/${contestId}' && !document.querySelector('[data-load-preset]')`);
  assert.deepEqual([contest.startTime, contest.endTime, contest.problems, contest.earlyMinutes], [...originalTimes, originalProblems, 12]);
  assert.deepEqual(app.ctx.data.submissions[contest.id], originalSubs);
  assert.equal(await fs.readFile(app.ctx.submissionFile(contest, 'alice', 'new-alpha'), 'utf8'), alphaCode);
  assert.equal(await fs.readFile(app.ctx.downZipFile(contest), 'utf8'), 'PK-paste');
  await evaluate(`location.hash='#/admin/presets'`);
  await wait(`!!document.querySelector('[data-preset="${preset.id}"]')`);
  assert.match(await evaluate(`document.querySelector('[data-preset="${preset.id}"]').textContent`), /23:30 开始 · 1 小时 40 分钟 · 提前 12 分钟进入 · 题包提前 8 分钟 · 密码提前 4 分钟/);
  await evaluate(`[...document.querySelectorAll('[data-preset="${preset.id}"] button')].find(b=>b.textContent==='改名').click()`);
  await setField('input[aria-label=预设名称]', '晚场模板'); await clickText(`[data-preset="${preset.id}"] button`, '保存');
  await wait(`document.querySelector('[data-preset="${preset.id}"] .name')?.textContent==='晚场模板'`);
  assert.equal(app.ctx.data.contestPresets[0].name, '晚场模板');
  // edit the settings on their own page, like a contest
  await evaluate(`document.querySelector('[data-edit-preset="${preset.id}"]').click()`);
  await wait(`location.hash==='#/admin/presets/${preset.id}' && document.querySelector('input[name=presetName]')?.value==='晚场模板'`);
  assert.equal(await evaluate(`document.querySelector('input[name=startClock]').value`), '23:30');
  assert.equal(await evaluate(`(()=>{const look=s=>{const c=getComputedStyle(document.querySelector(s));return [c.height,c.backgroundColor,c.borderRadius,c.borderTopWidth,c.borderTopColor,c.fontSize,c.paddingLeft].join('|');};
    return look('input[name=startClock]')===look('input[name=durationMinutes]');})()`), true, 'the start time field looks like the other fields');
  await setField('input[name=startClock]', '19:00', 'change'); await setField('input[name=durationMinutes]', '150');
  await setField('input[name=folderFormat]', 'P{id:2}');
  await evaluate(`document.querySelector('[data-save-preset-form]').click()`);
  await wait(`location.hash==='#/admin/presets' && !!document.querySelector('[data-preset="${preset.id}"]')`);
  assert.deepEqual([app.ctx.data.contestPresets[0].config.startClock, app.ctx.data.contestPresets[0].config.durationMinutes, app.ctx.data.contestPresets[0].config.folderFormat],
    ['19:00', 150, 'P{id:2}']);
  // and add one directly on the presets page
  await evaluate(`document.querySelector('[data-new-preset]').click()`);
  await wait(`location.hash==='#/admin/presets/new' && !!document.querySelector('input[name=presetName]')`);
  await setField('input[name=presetName]', '页面新建');
  await evaluate(`document.querySelector('[data-save-preset-form]').click()`);
  await wait(`location.hash==='#/admin/presets' && document.querySelectorAll('[data-preset]').length===2`);
  const added = app.ctx.data.contestPresets.find(p => p.name === '页面新建');
  assert.deepEqual([added.config.startClock, added.config.durationMinutes, added.config.strict, added.config.groups], ['08:00', 240, true, []]);
  for (const id of [preset.id, added.id]) {
    await clickText(`[data-preset="${id}"] button`, '删除'); await clickText('.overlay .modal-foot button', '删除');
    await wait(`!document.querySelector('[data-preset="${id}"]')`);
  }
  assert.deepEqual(app.ctx.data.contestPresets, []);
  console.log('PASS presets keep times, release times, groups and tags from the unsaved form, never problems or materials, and can be edited, added, renamed and deleted');

  // Contests that are over: the link only reads results; code ZIPs, stored results, tags, search and statistics.
  app.ctx.lemon.client.call = async (method, endpoint) => {
    assert.equal(method, 'GET', 'linking a past contest, importing and reading results never change LemonServer');
    const names = ['history-A', 'history-B'];
    if (endpoint === '/api/contests') return { contests: names.map(name => ({ name, archived: true })) };
    const score = endpoint.endsWith('history-A') ? 40 : 80;
    return { name: endpoint.split('/').at(-1), archived: true, tasks: [{ sourceFileName: 'sum', totalScore: 100 }],
      contestants: [{ name: 'alice', totalScore: score, tasks: [{ judged: true, score }] }, { name: 'export-a', totalScore: 0, tasks: [{ judged: true, score: 0 }] }] };
  };
  await evaluate(`location.hash='#/admin/tags'`); await wait('!!document.querySelector("[data-tags-page]")');
  await setField('input[aria-label=新标签名]', '练习'); await clickText('form.add-row button', '添加');
  const tag = await (async () => { for (let i = 0; i < 100; i++) { const found = app.ctx.data.contestTags.find(t => t.name === '练习'); if (found) return found; await delay(25); } })();
  await wait(`!!document.querySelector('[data-tag="${tag.id}"]')`);
  await clickText(`[data-tag="${tag.id}"] button`, '改名'); await setField('input[aria-label=标签名称]', '夜练');
  await clickText(`[data-tag="${tag.id}"] button`, '保存');
  await wait(`document.querySelector('[data-tag="${tag.id}"] .tag-name')?.textContent==='夜练'`);
  await evaluate(`location.hash='#/admin/new'`); await wait(`!!document.querySelector('${editorName}')`);
  await clickText('button.chip', '夜练');
  await setField(editorName, 'ui-past-a'); await setField('input[placeholder="留空则同比赛名"]', '校队 A');
  await setField('.prow input', 'sum');
  await setField('input[type=datetime-local]', '2020-03-03T08:00', 'change');
  await evaluate(`const editTimes=document.querySelectorAll('input[type=datetime-local]');editTimes[1].value='2020-03-03T12:00';editTimes[1].dispatchEvent(new Event('change'));`);
  await wait(`!!document.querySelector('option[value="history-A"]')`);
  assert.ok(await evaluate(`[...document.querySelectorAll('.row')].find(r=>r.querySelector('.label')?.textContent==='评测').classList.contains('hidden')`), 'judging settings do not apply after the end');
  await evaluate(`const choice=document.querySelector('option[value="history-A"]').parentElement;choice.value='history-A';choice.dispatchEvent(new Event('change'));document.querySelector('.page-head .primary').click()`);
  await wait(`!!document.querySelector('[data-import-code]')`);
  const past = app.ctx.contest('ui-past-a');
  assert.deepEqual([app.ctx.data.lemonState[past.id].resultsOnly, past.tags], [true, [tag.id]]);
  assert.equal(await evaluate(`[...document.querySelectorAll('button')].some(b=>b.textContent==='立即评测')`), false);
  assert.ok(await evaluate(`document.querySelector('.lemon-card').textContent.includes('尚未获取成绩')`));
  const uploaded = createZip([{ name: 'alice/sum.cpp', data: Buffer.from('// recovered code') }, { name: 'missing/sum.cpp', data: Buffer.from('// unmatched') }]);
  await evaluate(`document.querySelector('[data-import-code]').click();const uploads=new DataTransfer();uploads.items.add(new File([Uint8Array.from(atob('${uploaded.toString('base64')}'),ch=>ch.charCodeAt(0))],'sources.zip'));const input=document.querySelector('.overlay input[type=file]');input.files=uploads.files;input.dispatchEvent(new Event('change'));`);
  await clickText('.overlay .modal-foot button', '导入');
  await wait(`document.querySelector('.overlay [role=status]')?.textContent.includes('匹配 1 人，1 个文件夹未匹配')`);
  assert.equal(await fs.readFile(app.ctx.submissionFile(past, 'alice', 'sum'), 'utf8'), '// recovered code');
  await clickText('.overlay .modal-foot button', '关闭');
  await evaluate(`document.querySelector('[data-fetch-results]').click()`);
  await wait(`document.querySelector('[data-results]')?.textContent.includes('2 人')`);
  assert.equal(await evaluate(`document.querySelector('[data-cell$="|sum"] .cell-score')?.textContent`), '40');
  await adminApi('POST', '/api/admin/contests', { name: 'ui-past-b', title: '校队 B', startTime: past.startTime + 86400000, endTime: past.endTime + 86400000,
    problems: past.problems, tags: [tag.id], lemon: { contest: 'history-B' } });
  await evaluate(`location.hash='#/admin'`); await wait(`!!document.querySelector('[data-tag-filter="${tag.id}"]')`);
  await setField('select[aria-label="按 LemonServer 关联筛选"]', 'yes', 'change');
  // typing and filtering at once, then selecting: the search still waiting for its pause must not clear the selection
  await evaluate(`(async()=>{const s=document.querySelector('input[aria-label=搜索比赛]');s.value='past 校队';s.dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('[data-tag-filter="${tag.id}"]').click();
    for(let i=0;i<150&&document.querySelectorAll('.contest-list [data-contest]').length!==2;i++)await new Promise(r=>setTimeout(r,10));
    document.querySelector('.contest-list [data-contest] input').click();})()`);
  await delay(350);
  // the header box selects every result; with some selected it clears them
  await wait(`document.querySelector('.list-head input').indeterminate && document.querySelectorAll('.contest-list [data-contest]').length===2`);
  await evaluate(`document.querySelector('.list-head input').click()`);
  await wait(`!document.querySelector('.contest-list [data-contest] input:checked') && !document.querySelector('[data-statistics]')`);
  await evaluate(`document.querySelector('.list-head input').click()`);
  await wait(`document.querySelectorAll('.contest-list [data-contest] input:checked').length===2 && !!document.querySelector('[data-statistics]')`);
  await evaluate(`document.querySelector('[data-fetch-selected]').click()`);
  await wait(`document.querySelector('.overlay [role=status]')?.textContent.startsWith('已获取 2 场')`);
  await clickText('.overlay .modal-foot button', '关闭');
  await wait(`!document.querySelector('.overlay') && !!document.querySelector('[data-statistics]')`);
  await evaluate(`document.querySelector('[data-statistics]').click()`);
  await wait(`document.querySelectorAll('.score-report tbody tr').length===2`);
  assert.match(await evaluate('location.hash'), /^#\/admin\/statistics\?contests=ui-past-[ab],ui-past-[ab]$/);
  assert.equal(await evaluate(`document.querySelector('.score-report tbody td').textContent`), 'alice');
  await evaluate(`document.querySelector('[data-stat-sort=standard]').click()`);
  assert.equal(await evaluate(`document.querySelector('.score-report tbody td').textContent`), 'export-a');
  await clickText('.segmented button', '最高分折百');
  await evaluate(`const makeUrl=URL.createObjectURL.bind(URL);URL.createObjectURL=blob=>{window.csvContents=blob.text();return makeUrl(blob)};document.querySelector('[data-export-statistics]').click()`);
  await wait(`!!window.csvContents`);
  const text = await evaluate('window.csvContents');
  assert.match(text, /ui-past-a 标准分/); assert.match(text.split('\r\n')[1], /^export-a,/);
  // whom to count: everyone by default, or one group; the address keeps it, the method and order stay
  const exportOne = app.ctx.data.groups.find(item => item.name === '导出一组');
  assert.equal(await evaluate(`document.querySelector('select[aria-label=统计对象]').value`), '');
  await setField('select[aria-label=统计对象]', String(exportOne.id), 'change');
  await wait(`document.querySelectorAll('.score-report tbody tr').length===1`);
  assert.equal(await evaluate(`document.querySelector('.score-report tbody td').textContent`), 'export-a');
  assert.match(await evaluate('location.hash'), new RegExp(`^#/admin/statistics\\?contests=[^&]+&group=${exportOne.id}$`));
  assert.equal(await evaluate(`document.querySelector('.segmented button.on').textContent`), '最高分折百');
  await evaluate('route()');
  await wait(`document.querySelector('select[aria-label=统计对象]')?.value===${JSON.stringify(String(exportOne.id))} && document.querySelectorAll('.score-report tbody tr').length===1`);
  await setField('select[aria-label=统计对象]', '', 'change');
  await wait(`document.querySelectorAll('.score-report tbody tr').length===2 && !location.hash.includes('group=')`);
  // bulk tags on the selection
  await evaluate(`location.hash='#/admin'`);
  await wait(`!!document.querySelector('[data-tag-selected]')`);
  await evaluate(`document.querySelector('[data-tag-selected]').click()`);
  await clickText('.overlay .segmented button', '移除'); await clickText('.overlay button.chip', '夜练');
  await clickText('.overlay .modal-foot button', '确定');
  await wait(`!document.querySelector('.overlay')`);
  assert.deepEqual([app.ctx.contest('ui-past-a').tags, app.ctx.contest('ui-past-b').tags], [[], []]);
  console.log('PASS past contests import code and fetch results read-only; tags page, multi-tag search, select-all, bulk tags and statistics by group');

  // While contests are selected a click selects instead of opening; Shift selects a range, also from a click on
  // another page; Ctrl starts a selection and the arrow still opens the contest.
  for (let i = 1; i <= 22; i++) await adminApi('POST', '/api/admin/contests', { name: 'range-' + String(i).padStart(2, '0'),
    startTime: Date.UTC(2021, 0, i, 8), endTime: Date.UTC(2021, 0, i, 12), problems: [{ name: 'sum' }] });
  const pickedNames = () => evaluate('[...catalogView.picked].sort()');
  await evaluate(`location.hash='#/admin'`); await wait('!!document.querySelector(".filters")');
  await clickText('.filter-row button', '清除筛选'); // the filters of the checks above are still set
  await wait(`!!document.querySelector('.contest-list .list-head') && !document.querySelector('.contest-list .list-head input:checked, .contest-list .list-head input:indeterminate')`);
  await setField('input[aria-label=搜索比赛]', 'range-');
  await wait(`document.querySelectorAll('.contest-list [data-contest]').length===20 && document.querySelector('.page-head .muted').textContent==='共 22 场'`);
  await press('[data-contest="range-22"] .grow', 2);
  await wait(`document.querySelector('.list-head')?.textContent.includes('已选 1 场')`);
  await press('[data-contest="range-20"] .grow');
  await press('[data-contest="range-17"] .grow', 8);
  await wait(`document.querySelector('.list-head')?.textContent.includes('已选 5 场')`);
  assert.equal(await evaluate('location.hash'), '#/admin', 'selecting never opens a contest');
  assert.deepEqual(await pickedNames(), ['range-17', 'range-18', 'range-19', 'range-20', 'range-22']);
  await press('[data-contest="range-21"] a.chev');
  await wait(`location.hash==='#/admin/c/range-21' && !!document.querySelector('.board-tools')`);
  await evaluate(`location.hash='#/admin'`);
  await wait(`document.querySelector('.list-head')?.textContent.includes('已选 5 场')`);
  await clickText('.list-head button', '取消选择');
  await wait(`document.querySelector('.list-head')?.textContent.includes('全选 22 场')`);
  await press('[data-contest="range-05"] input');
  await evaluate(`location.hash='#/admin/page/2'`);
  await wait(`document.querySelectorAll('.contest-list [data-contest]').length===2 && !!document.querySelector('[data-contest="range-01"]')`);
  await press('[data-contest="range-01"] input', 8);
  await wait(`document.querySelector('.list-head')?.textContent.includes('已选 5 场')`);
  assert.deepEqual(await pickedNames(), ['range-01', 'range-02', 'range-03', 'range-04', 'range-05']);
  await clickText('.list-head button', '取消选择');
  console.log('PASS selecting contests: clicks select while selecting, Shift ranges across pages, Ctrl starts and the arrow opens');
} finally {
  if (send) await Promise.race([send('Browser.close').catch(() => {}), delay(500)]);
  socket?.close(); browser.kill(); app.stop();
  app.server.closeAllConnections();
  await new Promise(resolve => app.server.close(resolve));
  await delay(200);
  await fs.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
