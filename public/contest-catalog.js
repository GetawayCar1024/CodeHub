'use strict';

let catalogView;

async function renderCatalog(admin, page) {
  if (!catalogView || catalogView.session !== S.signIn) catalogView = { session: S.signIn, q: '', tag: '', group: '', linked: '', picked: new Set() };
  const state = catalogView, root = admin ? '#/admin' : '#/', endpoint = admin ? '/api/admin/contests' : '/api/contests';
  const href = p => p > 1 ? (admin ? '#/admin/page/' : '#/page/') + p : root;
  const main = shell(admin ? 'contests' : null);
  if (!admin) main.classList.add('narrow');
  let tags = [], groups = [], result, serial = 0, timer;
  const count = h('span', { class: 'muted' }), entries = h('div'), bulk = h('div');
  const search = h('input', { type: 'search', value: state.q, placeholder: '搜索比赛名、标题、标签或组别', 'aria-label': '搜索比赛',
    oninput: () => { state.q = search.value; clearTimeout(timer); serial++; timer = setTimeout(change, 150); } });
  const filter = (key, label) => h('select', { 'aria-label': label, onchange: e => { state[key] = e.target.value; change(); } });
  const tagFilter = filter('tag', '按标签筛选'), groupFilter = filter('group', '按组别筛选'), linkFilter = filter('linked', '按 LemonServer 关联筛选');
  const options = (select, key, label, choices) => {
    put(select, h('option', { value: '' }, label), choices.map(o => h('option', { value: o.id }, o.name)));
    select.value = state[key];
  };
  const drawFilters = () => {
    options(tagFilter, 'tag', '全部标签', tags);
    options(groupFilter, 'group', '全部组别', [{ id: 'open', name: '不限组别的比赛' }, ...groups]);
    options(linkFilter, 'linked', '所有关联状态', [{ id: 'yes', name: '已关联 LemonServer' }, { id: 'no', name: '未关联 LemonServer' }]);
  };
  append(main, h('div', { class: 'page-head' }, h('h2', null, '比赛'), count, admin ? h('div', { class: 'right' },
    h('button', { onclick: () => manageContestTags(tags, () => { drawFilters(); load(); }) }, '管理标签'),
    h('button', { class: 'primary', onclick: () => go('#/admin/new') }, '新建比赛')) : null),
    h('div', { class: 'toolbar catalog-tools' }, search, tagFilter, groupFilter, linkFilter), bulk, entries);
  function draw() {
    if (!result) return;
    const list = result.contests, picked = state.picked, eligible = list.filter(c => c.lemon?.contest);
    count.textContent = `共 ${result.total} 场`;
    put(bulk, admin ? h('div', { class: 'toolbar' },
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!eligible.length && eligible.every(c => picked.has(c.id)), disabled: !eligible.length,
        onchange: e => { for (const c of eligible) e.target.checked ? picked.add(c.id) : picked.delete(c.id); draw(); } }), '选择本页已关联比赛'),
      picked.size ? h('div', { class: 'bulkbar' }, `已选 ${picked.size} 场`,
        h('button', { class: 'small primary', 'data-statistics': true, onclick: () => go('#/admin/statistics/' + [...picked].map(enc).join('/')) }, '统计成绩'),
        h('button', { class: 'small plain', onclick: () => { picked.clear(); draw(); } }, '取消选择')) : null) : null);
    put(entries, list.length ? h('div', { class: 'group contest-list' }, list.map(c => {
      const linked = admin ? !!c.lemon?.contest : c.linked;
      const visit = () => c.historyBlocked ? toast('正在参加严格模式比赛，暂时不能查看历史比赛', true) : go((admin ? '#/admin/c/' : '#/c/') + enc(c.id));
      return h('div', { class: 'row link', 'data-contest': c.id, 'aria-disabled': !!c.historyBlocked, onclick: visit },
        admin ? h('input', { type: 'checkbox', checked: picked.has(c.id), disabled: !linked, 'aria-label': '选择比赛 ' + c.name,
          onclick: e => e.stopPropagation(), onchange: e => { e.target.checked ? picked.add(c.id) : picked.delete(c.id); draw(); } }) : null,
        h('div', { class: 'grow' }, h('div', { class: 'name' }, h('button', { class: 'catalog-name', onclick: e => { e.stopPropagation(); visit(); } }, c.title),
          admin && c.title !== c.name ? h('span', { class: 'muted small' }, c.name) : null,
          !admin ? h('span', { class: 'muted small' }, c.strict ? '严格模式' : '非严格模式') : null,
          tags.filter(t => c.tags?.includes(t.id)).map(t => h('span', { class: 'badge' }, t.name))),
        h('div', { class: 'muted small' }, fmtRange(c.startTime, c.endTime) + (admin ? ` · ${c.problems.length} 题 · ${c.submissions} 份提交` : ''))),
        admin && linked ? h('span', { class: 'badge blue' }, 'LemonServer') : null,
        h('span', { class: 'badge ' + PHASE_BADGE[c.phase] }, c.archived ? '存档' : c.historyBlocked ? '暂不可查看' : !admin && c.phase === 'ended' && !c.joinedAt ? '未参加' : PHASE[c.phase]),
        h('span', { class: 'chev' }, '›'));
    })) : h('div', { class: 'card empty' }, state.q || state.group || state.tag || state.linked ? '没有符合条件的比赛' : '当前没有比赛'),
    pager(result.page, result.pages, href));
  }
  async function load() {
    if (!main.isConnected) return;
    const request = ++serial, params = new URLSearchParams({ page, pageSize: 20, q: state.q, tag: state.tag, group: state.group, linked: state.linked });
    try {
      const r = await api('GET', endpoint + '?' + params);
      if (request !== serial || !main.isConnected || state.session !== S.signIn) return;
      if (r.page !== page) return go(href(r.page));
      if (!admin) { tags = r.tags; groups = r.groups; drawFilters(); }
      result = r; draw();
    } catch (error) { if (request === serial && main.isConnected) put(entries, h('div', { class: 'card danger-text' }, error.message)); }
  }
  function change() { if (!main.isConnected) return; if (page !== 1) go(root); else load(); }
  if (admin) [tags, groups] = await Promise.all([api('GET', '/api/admin/contest-tags'), api('GET', '/api/admin/groups')]);
  if (!main.isConnected) return;
  drawFilters(); await load();
  if (main.isConnected) every(5000, load);
}

function manageContestTags(tags, changed) {
  const list = h('div', { class: 'group' });
  const name = h('input', { class: 'grow', maxlength: 40, 'aria-label': '新标签名', placeholder: '新标签名' });
  const draw = () => put(list, tags.length ? tags.map(tag => h('div', { class: 'row' }, h('span', { class: 'grow' }, tag.name),
    h('button', { class: 'small', onclick: () => {
      const input = h('input', { class: 'full', value: tag.name, maxlength: 40, 'aria-label': '标签名称' });
      modal('重命名标签', input, [{ label: '取消' }, { label: '保存', primary: true, onClick: async () => {
        Object.assign(tag, await api('PUT', '/api/admin/contest-tags/' + enc(tag.id), { name: input.value }));
        draw(); changed();
      } }]);
    } }, '改名'))) : h('div', { class: 'row muted' }, '暂无标签'));
  const form = h('form', { class: 'flex', onsubmit: async e => {
    e.preventDefault();
    try { tags.push(await api('POST', '/api/admin/contest-tags', { name: name.value })); name.value = ''; draw(); changed(); }
    catch (error) { fail(error); }
  } }, name, h('button', { type: 'submit', class: 'primary' }, '添加标签'));
  draw(); modal('管理比赛标签', h('div', { class: 'stack' }, list, form), [{ label: '完成' }]);
}

function archiveImportDialog(c, reload) {
  const file = h('input', { type: 'file', accept: '.zip', 'aria-label': '存档代码 ZIP' }), report = h('div', { role: 'status' });
  modal('导入存档代码', h('div', { class: 'stack' },
    h('p', null, 'ZIP 内按“选手/题目.cpp”或“选手/题目/题目.cpp”存放，可带一层比赛目录。按本场允许的组别匹配账号、姓名或已知文件夹。已有不同代码会保留。'),
    file, report), [{ label: '关闭' }, { label: '导入', primary: true, onClick: async () => {
      const selected = file.files[0];
      if (!selected || !/\.zip$/i.test(selected.name)) { toast('请选择代码 ZIP', true); return false; }
      const r = await api('POST', `/api/admin/contests/${enc(c.id)}/archive-code`, undefined, { raw: selected });
      put(report, h('b', null, `匹配成功 ${r.matched} 人，失败 ${r.failed} 个选手目录`),
        h('p', null, `导入 ${r.imported} 份代码，相同 ${r.skipped}，失败 ${r.failedFiles}，忽略其他文件 ${r.ignored}。`),
        r.errors.length ? h('div', { class: 'err-list' }, r.errors.map(e => h('div', null, `${e.path}：${e.message}`))) : null);
      file.value = ''; await reload(); return false;
    } }]);
}

async function renderStatistics(ids) {
  const main = shell('contests'), bar = h('div', { class: 'right' }), info = h('p', { class: 'section-foot', role: 'status' }, '正在从 LemonServer 读取成绩…');
  append(main, h('div', { class: 'page-head' }, h('h2', null, '多场成绩统计'), bar), info);
  bar.appendChild(h('a', { class: 'btn', href: '#/admin' }, '返回比赛'));
  let result;
  try { result = await api('POST', '/api/admin/contest-statistics', { ids }); }
  catch (error) { if (main.isConnected) throw error; return; }
  if (!main.isConnected) return;
  const table = h('div', { class: 'table-wrap score-report' }), note = h('div', { class: 'section-foot' });
  let method = 'z', order = 'standard', direction = -1, columns, sorted;
  const format = n => typeof n === 'number' ? Number(n.toFixed(3)) : n;
  const draw = () => {
    const summary = [['username','账号'], ['realName','姓名'], ['count','有分场次'], ['standard','标均'], ['average','总平均分'],
      ['variance','方差'], ['deviation','标准差'], ['total','总分']];
    columns = summary.map(([key, label]) => ({ key, label, value: r => key === 'standard' ? (method === 'z' ? r.meanZ : r.meanPercent) : r[key] }));
    result.contests.forEach((c, i) => {
      for (const [key, label] of [['score','分数'], [method,'标准分']])
        columns.push({ key: `${i}:${label}`, label, group: c.name, value: r => r.scores[i]?.[key] ?? null });
    });
    const col = columns.find(c => c.key === order);
    sorted = [...result.rows].sort((a, b) => {
      const x = col.value(a), y = col.value(b);
      if (x === null || y === null) return (x === null) - (y === null);
      return direction * (typeof x === 'number' ? x - y : x.localeCompare(y, 'zh-CN', { numeric: true })) || a.username.localeCompare(b.username, 'zh-CN', { numeric: true });
    });
    info.textContent = `${ids.length} 场比赛，${sorted.length} 名选手有成绩。` + result.contests.map(c => `${c.name}：${c.count} 人${c.unmatched ? `（另有 ${c.unmatched} 条成绩未唯一匹配）` : ''}`).join('；');
    note.textContent = (method === 'z' ? '标准分 =（个人分 − 该场均分）/ 该场标准差；同分场记 0。' : '标准分 = 100 × 个人分 / 该场最高分；全场零分记 0。') +
      '标均为个人各场标准分的平均值。各项均只计有成绩的场次，零分计入，缺考或未评测显示 —。方差和标准差按个人各场原始分以总体计算。';
    const header = c => h('th', { scope: 'col', 'aria-sort': c.key !== order ? 'none' : direction > 0 ? 'ascending' : 'descending' },
      h('button', { class: 'table-sort', 'data-stat-sort': c.key, onclick: () => {
        direction = order === c.key ? -direction : ['username','realName'].includes(c.key) ? 1 : -1; order = c.key; draw();
      } }, c.label, c.key === order ? direction > 0 ? ' ↑' : ' ↓' : ''));
    put(table, h('table', { class: 'list' }, h('thead', null,
      h('tr', null, h('th', { colspan: summary.length, scope: 'colgroup' }, '选手汇总'), result.contests.map(c => h('th', { colspan: 2, scope: 'colgroup', title: c.title }, c.name))),
      h('tr', null, columns.map(header))), h('tbody', null, sorted.map(r => h('tr', null, columns.map(c =>
        h('td', { class: c.key === order ? 'ordered' : '' }, format(c.value(r)) ?? '—')))))));
  };
  const mode = h('select', { 'aria-label': '标准分算法', onchange: e => { method = e.target.value; draw(); } },
    h('option', { value: 'z' }, 'Z 分数'), h('option', { value: 'percent' }, '最高分折百'));
  bar.prepend(h('button', { 'data-export-statistics': true, onclick: async () => {
    try {
      const { tableText } = await import('./table-text.js');
      const lines = [columns.map(c => c.group ? `${c.group} ${c.label}` : c.label), ...sorted.map(r => columns.map(c => format(c.value(r))))];
      downloadBlob(new Blob([tableText(lines)], { type: 'text/csv;charset=utf-8' }), `比赛成绩-${method}.csv`);
    } catch (error) { fail(error); }
  } }, '导出 CSV'));
  append(main, h('div', { class: 'toolbar' }, h('label', { class: 'flex' }, '标准分算法', mode)), table, note); draw();
}
