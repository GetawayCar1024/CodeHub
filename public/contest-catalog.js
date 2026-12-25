'use strict';

// ============================================================ contest list (admin and contestants)

let catalogView;
const newCatalogView = () => ({ session: S.signIn, q: '', tags: new Set(), group: '', linked: '', picked: new Set(), anchor: null });

async function renderCatalog(admin, page) {
  if (!catalogView || catalogView.session !== S.signIn) catalogView = newCatalogView();
  const state = catalogView, root = admin ? '#/admin' : '#/', endpoint = admin ? '/api/admin/contests' : '/api/contests';
  const href = p => p > 1 ? (admin ? '#/admin/page/' : '#/page/') + p : root;
  const main = shell(admin ? 'contests' : null);
  if (!admin) main.classList.add('narrow');
  let tags = [], groups = [], tagMatch = 'all', result, shown = '', serial = 0, timer;
  const count = h('span', { class: 'muted' }), listBox = h('div'), tagBox = h('div', { class: 'tag-filter' });
  const search = h('input', { type: 'search', class: 'search', value: state.q, placeholder: '搜索比赛名、标题、标签或组别', 'aria-label': '搜索比赛',
    oninput: () => { state.q = search.value; clearTimeout(timer); timer = setTimeout(changed, 200); } });
  const choose = (key, label) => h('select', { 'aria-label': label, onchange: e => { state[key] = e.target.value; changed(); } });
  const groupFilter = choose('group', '按组别筛选'), linkFilter = choose('linked', '按 LemonServer 关联筛选');
  const clear = h('button', { class: 'small plain', onclick: () => {
    Object.assign(state, { q: '', group: '', linked: '' }); state.tags.clear(); search.value = ''; drawFilters(); changed();
  } }, '清除筛选');
  const filtered = () => !!(state.q.trim() || state.tags.size || state.group || state.linked);
  const params = extra => {
    const query = new URLSearchParams({ q: state.q, group: state.group, linked: state.linked, ...extra });
    for (const id of state.tags) query.append('tag', id);
    return query;
  };
  function drawFilters() {
    const options = (select, key, label, list) => {
      put(select, h('option', { value: '' }, label), list.map(o => h('option', { value: o.id }, o.name)));
      select.value = state[key];
    };
    for (const id of [...state.tags]) if (!tags.some(t => t.id === id)) state.tags.delete(id);
    options(groupFilter, 'group', '全部组别', [{ id: 'open', name: '不限组别的比赛' }, ...groups]);
    options(linkFilter, 'linked', '全部关联状态', [{ id: 'yes', name: '已关联 LemonServer' }, { id: 'no', name: '未关联 LemonServer' }]);
    put(tagBox, tags.length ? [h('span', { class: 'filter-label' }, '标签'), tags.map(t => h('button', {
      type: 'button', class: 'chip' + (state.tags.has(t.id) ? ' on' : ''), 'aria-pressed': String(state.tags.has(t.id)), 'data-tag-filter': t.id,
      onclick: () => { if (!state.tags.delete(t.id)) state.tags.add(t.id); drawFilters(); changed(); } }, t.name)),
      state.tags.size > 1 ? h('span', { class: 'muted small' }, tagMatch === 'any' ? '满足任一' : '同时满足') : null] : null);
    clear.classList.toggle('hidden', !filtered());
  }
  append(main,
    h('div', { class: 'page-head' }, h('h2', null, '比赛'), count,
      admin ? h('div', { class: 'right' }, h('button', { class: 'primary', onclick: () => go('#/admin/new') }, '新建比赛')) : null),
    h('div', { class: 'filters' }, search,
      h('div', { class: 'filter-row' }, tagBox, h('div', { class: 'grow' }), groupFilter, admin ? linkFilter : null, clear)),
    listBox);

  const selectAll = async () => {
    try {
      const { ids } = await api('GET', endpoint + '?' + params({ ids: 1 }));
      state.picked = new Set(ids); draw(true);
    } catch (error) { fail(error); }
  };
  const clearPicked = () => { state.picked.clear(); state.anchor = null; draw(true); };
  // Shift ranges follow the order of every match, so they also reach back to a click on another page.
  async function pick(id, shift) {
    let order = result.contests.map(c => c.id);
    if (shift && state.anchor !== null && !order.includes(state.anchor)) {
      const query = params({ ids: 1 }).toString();
      try { order = (await api('GET', endpoint + '?' + query)).ids; } catch (error) { return fail(error); }
      if (catalogView !== state || !main.isConnected || params({ ids: 1 }).toString() !== query) return;
    }
    state.anchor = rangeToggle(state.picked, order, state.anchor, id, shift);
    draw(true);
  }
  function draw(force = false) {
    if (!result) return;
    const key = JSON.stringify({ ...result, serverTime: 0 }) + [...state.picked].join('\n');
    if (!force && key === shown) return;
    shown = key;
    const picked = state.picked, list = result.contests;
    count.textContent = `共 ${result.total} 场`;
    const head = admin && result.total ? h('div', { class: 'row list-head' },
      selectAllBox(picked.size, result.total, selectAll, clearPicked, picked.size ? '取消选择' : `选择全部 ${result.total} 场`),
      h('span', { class: picked.size ? '' : 'muted' }, picked.size ? `已选 ${picked.size} 场` : `全选 ${result.total} 场`),
      picked.size ? h('span', { class: 'muted small' }, '点击比赛选择，Shift 连选') : null,
      h('div', { class: 'grow' }),
      picked.size ? [
        h('button', { class: 'small primary', 'data-statistics': '', onclick: () => go(listHash('#/admin/statistics', 'contests', [...picked])) }, '统计成绩'),
        h('button', { class: 'small', 'data-fetch-selected': '', onclick: async () => { await fetchResultsBatch([...picked]); load(true); } }, '获取成绩'),
        h('button', { class: 'small', 'data-tag-selected': '', onclick: () => batchTagsDialog([...picked], tags, () => load(true)) }, '标签…'),
        h('button', { class: 'small plain', onclick: clearPicked }, '取消选择'),
      ] : null) : null;
    const tagName = new Map(tags.map(t => [t.id, t.name]));
    const rows = list.map(c => {
      const linked = admin ? !!c.lemon?.contest : c.linked, open = (admin ? '#/admin/c/' : '#/c/') + enc(c.id);
      const visit = () => c.historyBlocked ? toast('正在参加严格模式比赛，暂时不能查看历史比赛', true) : go(open);
      // While contests are selected a click selects; Shift adds a range and Ctrl/⌘ starts a selection.
      const click = event => admin && (picked.size || event.shiftKey || event.ctrlKey || event.metaKey) ? pick(c.id, event.shiftKey) : visit();
      return h('div', { class: 'row link' + (picked.has(c.id) ? ' picked' : ''), 'data-contest': c.id, 'aria-disabled': !!c.historyBlocked, onclick: click,
        onmousedown: admin ? noShiftSelect : null },
        admin ? h('input', { type: 'checkbox', checked: picked.has(c.id), 'aria-label': '选择 ' + c.name,
          onclick: event => { event.stopPropagation(); pick(c.id, event.shiftKey); } }) : null,
        h('div', { class: 'grow' },
          h('div', { class: 'name' }, h('span', null, c.title),
            admin && c.title !== c.name ? h('span', { class: 'muted small' }, c.name) : null,
            !admin ? h('span', { class: 'muted small' }, c.strict ? '严格模式' : '非严格模式') : null,
            (c.tags || []).filter(id => tagName.has(id)).map(id => h('span', { class: 'tag' }, tagName.get(id)))),
          h('div', { class: 'muted small' }, fmtRange(c.startTime, c.endTime) + (admin ? ` · ${c.problems.length} 题 · ${c.submissions} 份提交` : ''))),
        admin && linked ? h('span', { class: 'badge blue', title: c.lemon.contest }, 'LemonServer') : null,
        h('span', { class: 'badge ' + PHASE_BADGE[c.phase] }, c.historyBlocked ? '暂不可查看' : !admin && c.phase === 'ended' && !c.joinedAt ? '未参加' : PHASE[c.phase]),
        admin ? h('a', { class: 'chev', href: open, title: '打开比赛', 'aria-label': '打开 ' + c.name, onclick: event => event.stopPropagation() }, '›')
          : h('span', { class: 'chev' }, '›'));
    });
    put(listBox, list.length ? h('div', { class: 'group contest-list' }, head, rows)
      : h('div', { class: 'card empty' }, filtered() ? '没有符合条件的比赛' : admin ? '还没有比赛，点“新建比赛”开始' : '当前没有比赛'),
    pager(result.page, result.pages, href));
  }
  async function load(force = false) {
    if (!main.isConnected) return;
    const request = ++serial;
    try {
      const r = await api('GET', endpoint + '?' + params({ page, pageSize: 20 }));
      if (request !== serial || !main.isConnected || state.session !== S.signIn) return;
      if (r.page !== page) return go(href(r.page));
      if (!admin) { tags = r.tags; groups = r.groups; tagMatch = r.tagMatch; drawFilters(); }
      result = r; draw(force);
    } catch (error) { if (request === serial && main.isConnected) put(listBox, h('div', { class: 'card danger-text' }, error.message)); }
  }
  // The selection belongs to the results of the current filters. A typed search still waiting for its
  // pause is included in this reload, so it must not clear a selection made afterwards.
  function changed() {
    clearTimeout(timer);
    if (!main.isConnected) return;
    state.picked.clear(); state.anchor = null; clear.classList.toggle('hidden', !filtered());
    if (page !== 1) go(root); else load(true);
  }
  if (admin) {
    let settings;
    [tags, groups, settings] = await Promise.all([api('GET', '/api/admin/contest-tags'), api('GET', '/api/admin/groups'), api('GET', '/api/admin/settings')]);
    tagMatch = settings.contestTagMatch;
  }
  if (!main.isConnected) return;
  drawFilters(); await load(true);
  if (main.isConnected) every(5000, () => load());
}

// Opens the contest list filtered by one tag.
function showContestsTagged(id) {
  catalogView = { ...newCatalogView(), tags: new Set([id]) };
  go('#/admin');
}

// ============================================================ tags

async function renderTags() {
  let tags = await api('GET', '/api/admin/contest-tags');
  const main = shell('tags', h('div', { class: 'page-head' }, h('h2', null, '标签')));
  main.classList.add('narrow');
  const name = h('input', { type: 'text', class: 'grow', maxlength: 40, placeholder: '新标签，如：晚练', 'aria-label': '新标签名' });
  const list = h('div', { 'data-tags-page': '' });
  const add = h('form', { class: 'card add-row', onsubmit: async event => {
    event.preventDefault();
    if (!name.value.trim()) return name.focus();
    try { tags.push(await api('POST', '/api/admin/contest-tags', { name: name.value })); name.value = ''; draw(); } catch (error) { fail(error); }
  } }, name, h('button', { type: 'submit', class: 'primary' }, '添加'));
  const tagRow = tag => {
    const el = h('div', { class: 'row', 'data-tag': tag.id });
    const view = () => put(el,
      h('div', { class: 'grow tag-name' }, tag.name),
      h('a', { class: 'small', href: '#/admin', title: '查看这些比赛', onclick: event => { event.preventDefault(); showContestsTagged(tag.id); } }, `${tag.contests} 场比赛`),
      h('button', { class: 'small', onclick: rename }, '改名'),
      h('button', { class: 'small danger', onclick: remove }, '删除'));
    const rename = () => {
      const input = h('input', { type: 'text', class: 'grow', value: tag.name, maxlength: 40, 'aria-label': '标签名称' });
      const save = async () => {
        try { Object.assign(tag, await api('PUT', '/api/admin/contest-tags/' + enc(tag.id), { name: input.value })); view(); } catch (error) { fail(error); input.focus(); }
      };
      input.addEventListener('keydown', event => { if (event.key === 'Enter') save(); if (event.key === 'Escape') view(); });
      put(el, input, h('button', { class: 'small primary', onclick: save }, '保存'), h('button', { class: 'small', onclick: view }, '取消'));
      input.focus(); input.select();
    };
    const remove = async () => {
      const text = tag.contests ? `删除标签“${tag.name}”？${tag.contests} 场比赛会去掉这个标签，比赛本身不变。` : `删除标签“${tag.name}”？`;
      if (!await confirmBox('删除标签', text, '删除', true)) return;
      try { await api('DELETE', '/api/admin/contest-tags/' + enc(tag.id)); tags = tags.filter(t => t !== tag); draw(); } catch (error) { fail(error); }
    };
    view();
    return el;
  };
  const draw = () => put(list, tags.length ? h('div', { class: 'group' }, tags.map(tagRow)) : h('div', { class: 'card empty' }, '还没有标签'));
  append(main, add, h('div', { class: 'section-title' }, '全部标签'), list,
    h('div', { class: 'section-foot' }, '改名对所有比赛生效。在比赛列表中勾选比赛，可以批量添加或移除标签。'));
  draw();
  name.focus();
}

function newTagDialog(onCreated) {
  const name = h('input', { type: 'text', class: 'full', maxlength: 40, 'aria-label': '新标签名', placeholder: '如：晚练' });
  const dialog = modal('新建标签', h('form', { onsubmit: event => { event.preventDefault(); dialog.el.querySelector('.modal-foot .primary').click(); } }, name), [
    { label: '取消' }, { label: '添加', primary: true, onClick: async () => {
      if (!name.value.trim()) { name.focus(); return false; }
      onCreated(await api('POST', '/api/admin/contest-tags', { name: name.value }));
    } },
  ]);
}

function batchTagsDialog(ids, tags, done) {
  if (!tags.length) return toast('还没有标签，请先在“标签”页添加', true);
  let mode = 'add';
  const chosen = new Set(), box = h('div', { class: 'flex' });
  const draw = () => put(box, tags.map(t => h('button', { type: 'button', class: 'chip' + (chosen.has(t.id) ? ' on' : ''), 'aria-pressed': String(chosen.has(t.id)),
    onclick: () => { if (!chosen.delete(t.id)) chosen.add(t.id); draw(); } }, t.name)));
  draw();
  modal(`${ids.length} 场比赛的标签`, h('div', { class: 'stack' }, segmented([['add', '添加'], ['remove', '移除']], mode, v => { mode = v; }), box), [
    { label: '取消' }, { label: '确定', primary: true, onClick: async () => {
      if (!chosen.size) { toast('请选择标签', true); return false; }
      await api('POST', '/api/admin/contest-tags/apply', { contests: ids, [mode]: [...chosen] });
      toast(mode === 'add' ? '已添加标签' : '已移除标签');
      done();
    } },
  ]);
}

// ============================================================ presets

const presetFolderText = format => ({ '{name}': '文件夹：姓名', '{username}': '文件夹：用户名' })[format] || '文件夹：' + format;
const durationText = minutes => minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时` + (minutes % 60 ? ` ${minutes % 60} 分钟` : '');

async function renderPresets() {
  let [presets, groups, tags] = await Promise.all([api('GET', '/api/admin/contest-presets'), api('GET', '/api/admin/groups'), api('GET', '/api/admin/contest-tags')]);
  const main = shell('presets', h('div', { class: 'page-head' }, h('h2', null, '预设'),
    h('div', { class: 'right' }, h('button', { class: 'primary', 'data-new-preset': '', onclick: () => go('#/admin/presets/new') }, '新建预设'))));
  main.classList.add('narrow');
  const list = h('div', { 'data-presets-page': '' });
  const names = (ids, all) => ids.map(id => all.find(x => x.id === id)?.name ?? '（已删除）');
  const presetRow = preset => {
    const el = h('div', { class: 'row preset-row', 'data-preset': preset.id });
    const view = () => {
      const cfg = preset.config;
      const timing = [`${cfg.startClock} 开始`, durationText(cfg.durationMinutes), `提前 ${cfg.earlyMinutes} 分钟进入`,
        cfg.downZipReleaseMinutes !== undefined ? `题包提前 ${cfg.downZipReleaseMinutes} 分钟` : null,
        cfg.passwordReleaseMinutes !== undefined ? `密码提前 ${cfg.passwordReleaseMinutes} 分钟` : null].filter(Boolean);
      const other = [cfg.strict ? '严格模式' : '非严格模式', cfg.groups.length ? names(cfg.groups, groups).join('、') : '不限组别',
        cfg.tags?.length ? '标签：' + names(cfg.tags, tags).join('、') : null, presetFolderText(cfg.folderFormat), cfg.subFolder ? '子文件夹' : null].filter(Boolean);
      put(el, h('div', { class: 'grow' }, h('div', { class: 'name' }, preset.name),
        h('div', { class: 'muted small' }, timing.join(' · ')), h('div', { class: 'muted small' }, other.join(' · '))),
      h('button', { class: 'small', 'data-edit-preset': preset.id, onclick: () => go('#/admin/presets/' + enc(preset.id)) }, '编辑'),
      h('button', { class: 'small', onclick: rename }, '改名'),
      h('button', { class: 'small danger', onclick: remove }, '删除'));
    };
    const rename = () => {
      const input = h('input', { type: 'text', class: 'grow', value: preset.name, maxlength: 64, 'aria-label': '预设名称' });
      const save = async () => {
        try { preset = Object.assign(preset, await api('PUT', '/api/admin/contest-presets/' + enc(preset.id), { name: input.value })); view(); } catch (error) { fail(error); input.focus(); }
      };
      input.addEventListener('keydown', event => { if (event.key === 'Enter') save(); if (event.key === 'Escape') view(); });
      put(el, input, h('button', { class: 'small primary', onclick: save }, '保存'), h('button', { class: 'small', onclick: view }, '取消'));
      input.focus(); input.select();
    };
    const remove = async () => {
      if (!await confirmBox('删除预设', `删除预设“${preset.name}”？用它创建的比赛不受影响。`, '删除', true)) return;
      try { await api('DELETE', '/api/admin/contest-presets/' + enc(preset.id)); presets = presets.filter(p => p.id !== preset.id); draw(); } catch (error) { fail(error); }
    };
    view();
    return el;
  };
  const draw = () => put(list, presets.length ? h('div', { class: 'group' }, presets.map(presetRow))
    : h('div', { class: 'card empty' }, '还没有预设。点“新建预设”，或在新建、编辑比赛时点“存为预设”。'));
  append(main, list, h('div', { class: 'section-foot' }, '新建或编辑比赛时可以载入预设；预设不含题目、题包和 LemonServer 设置。'));
  draw();
}

// The settings of one preset, laid out like the contest editor. `id` is null for a new preset.
async function renderPresetForm(id) {
  const formHash = location.hash, adminSession = S.signIn;
  const [presets, groups, tags] = await Promise.all([api('GET', '/api/admin/contest-presets'), api('GET', '/api/admin/groups'), api('GET', '/api/admin/contest-tags')]);
  if (location.hash !== formHash || S.signIn !== adminSession) return;
  const preset = id === null ? null : presets.find(p => p.id === id);
  if (id !== null && !preset) throw Object.assign(Error('预设不存在'), { status: 404 });
  const cfg = preset?.config ?? {};
  const f = {
    name: preset?.name ?? '', startClock: cfg.startClock ?? '08:00', durationMinutes: cfg.durationMinutes ?? 240,
    earlyMinutes: cfg.earlyMinutes ?? 30, downZipReleaseMinutes: cfg.downZipReleaseMinutes ?? cfg.earlyMinutes ?? 30,
    passwordReleaseMinutes: cfg.passwordReleaseMinutes ?? 0, strict: cfg.strict ?? true,
    groups: (cfg.groups ?? []).filter(g => groups.some(x => x.id === g)), tags: (cfg.tags ?? []).filter(t => tags.some(x => x.id === t)),
    subFolder: cfg.subFolder ?? false, folderFormat: cfg.folderFormat ?? '{name}',
  };
  const lostGroups = (cfg.groups ?? []).length - f.groups.length;
  let saving = false;
  const main = shell('presets', h('div', { class: 'page-head' },
    h('h2', null, preset ? '编辑预设' : '新建预设'),
    h('div', { class: 'right' },
      h('button', { onclick: () => go('#/admin/presets') }, '取消'),
      h('button', { class: 'primary', 'data-save-preset-form': '', onclick: () => save() }, '保存'))));
  main.classList.add('narrow');
  if (lostGroups) main.appendChild(h('div', { class: 'card warn-text small', style: { marginBottom: '16px' } },
    `预设中有 ${lostGroups} 个参赛分组已删除，已去掉。${f.groups.length ? '' : '保存后将不限组别，'}请检查后保存。`));
  const minuteInput = (key, label, attrs = {}) => h('input', { type: 'number', name: key, 'aria-label': label, min: 0, max: 10080, step: 1,
    value: f[key], oninput: e => { f[key] = e.target.value === '' ? '' : Number(e.target.value); }, ...attrs });
  const nameInput = h('input', { type: 'text', class: 'full', name: 'presetName', maxlength: 64, value: f.name, placeholder: '如：上午模拟赛', oninput: e => { f.name = e.target.value; } });
  const clockInput = h('input', { type: 'time', name: 'startClock', 'aria-label': '开赛时刻', value: f.startClock, onchange: e => { f.startClock = e.target.value; } });
  const durationHint = h('span', { class: 'muted' });
  const showDuration = () => { durationHint.textContent = Number.isInteger(f.durationMinutes) && f.durationMinutes > 0 ? `分钟（${durationText(f.durationMinutes)}）` : '分钟'; };
  const durationInput = minuteInput('durationMinutes', '比赛时长', { min: 1, max: null, oninput: e => { f.durationMinutes = e.target.value === '' ? '' : Number(e.target.value); showDuration(); } });
  showDuration();
  append(main, h('div', { class: 'section-title' }, '基本'),
    h('div', { class: 'group' },
      row('预设名称', nameInput),
      row('开赛时刻', clockInput),
      row('比赛时长', durationInput, durationHint),
      row('严格模式', switchEl(f.strict, value => { f.strict = value; })),
      row('提前进入', minuteInput('earlyMinutes', '提前进入时间'), h('span', { class: 'muted' }, '分钟（开赛前）'))),
    h('div', { class: 'section-foot' }, '载入预设时，开赛时刻用于该场比赛的日期'));

  const tagBox = h('div', { class: 'flex' });
  const drawTags = () => put(tagBox, tags.map(t => h('button', { type: 'button', class: 'chip' + (f.tags.includes(t.id) ? ' on' : ''),
    'aria-pressed': String(f.tags.includes(t.id)), onclick: () => { f.tags = f.tags.includes(t.id) ? f.tags.filter(x => x !== t.id) : [...f.tags, t.id]; drawTags(); } }, t.name)),
    h('button', { type: 'button', class: 'chip add', 'data-new-tag': '', onclick: () => newTagDialog(tag => { tags.push(tag); f.tags.push(tag.id); drawTags(); }) }, '＋ 新标签'));
  drawTags();
  append(main, h('div', { class: 'section-title' }, '标签'), h('div', { class: 'card' }, tagBox));

  const groupBox = h('div', { class: 'flex' });
  const drawGroups = () => put(groupBox, groups.length ? groups.map(g => h('button', { type: 'button', class: 'chip' + (f.groups.includes(g.id) ? ' on' : ''),
    'aria-pressed': String(f.groups.includes(g.id)), onclick: () => { f.groups = f.groups.includes(g.id) ? f.groups.filter(x => x !== g.id) : [...f.groups, g.id]; drawGroups(); previewFolders(); } }, g.name))
    : h('span', { class: 'muted' }, '暂无分组'));
  drawGroups();
  append(main, h('div', { class: 'section-title' }, '参赛分组'), h('div', { class: 'card' }, groupBox),
    h('div', { class: 'section-foot' }, '不选则所有用户都可参加'));

  append(main, h('div', { class: 'section-title' }, '试题包'),
    h('div', { class: 'group' },
      row('down.zip 公开', minuteInput('downZipReleaseMinutes', 'down.zip 公开时间'), h('span', { class: 'muted' }, '分钟（开赛前）')),
      row('密码公布', minuteInput('passwordReleaseMinutes', '密码公布时间'), h('span', { class: 'muted' }, '分钟（开赛前）'))),
    h('div', { class: 'section-foot' }, '0 为开赛时，不得早于提前进入；题包和密码本身在比赛中设置'));

  const named = { '{name}': '姓名', '{username}': '用户名' };
  let customFolder = named[f.folderFormat] ? '' : f.folderFormat;
  const examples = h('div', { class: 'folder-examples', 'aria-live': 'polite' });
  const folderInput = h('input', { type: 'text', class: 'full mono', name: 'folderFormat', 'aria-label': '自定义文件夹名格式', placeholder: '如 te{id:3}st',
    value: customFolder, oninput: e => { customFolder = f.folderFormat = e.target.value; previewFolders(); } });
  const customRow = row('格式', folderInput);
  customRow.classList.toggle('hidden', !!named[f.folderFormat]);
  const folderMode = segmented([['{name}', '姓名'], ['{username}', '用户名'], ['custom', '自定义']], named[f.folderFormat] ? f.folderFormat : 'custom', v => {
    f.folderFormat = v === 'custom' ? customFolder : v;
    customRow.classList.toggle('hidden', v !== 'custom');
    if (v === 'custom') folderInput.focus();
    previewFolders();
  });
  let previewTimer, previewSerial = 0;
  const previewFolders = (delay = 200) => {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      if (!examples.isConnected) return;
      const serial = ++previewSerial;
      let r;
      try { r = await api('POST', '/api/admin/folder-format/preview', { format: f.folderFormat, groups: f.groups, contest: null }, { noRedirect: true }); } catch { return; }
      if (serial !== previewSerial || !examples.isConnected) return;
      put(examples, r.examples.length ? h('span', { class: 'mono' }, r.examples.join('、') + '…') : null,
        r.capacity ? h('span', { class: 'muted' }, `最多 ${r.capacity} 个编号，可参赛 ${r.eligible} 人`) : null,
        r.error ? h('span', { class: 'danger-text' }, r.error) : null);
    }, delay);
  };
  append(main, h('div', { class: 'section-title' }, '存储'),
    h('div', { class: 'group' },
      row('子文件夹', switchEl(f.subFolder, value => { f.subFolder = value; })),
      row('文件夹名', folderMode), customRow, row('示例', examples)),
    h('div', { class: 'section-foot' }, '预设不含题目、题包、解压密码和 LemonServer 设置'));
  previewFolders(0);

  if (preset) {
    append(main, h('div', { class: 'section-title' }, '危险操作'),
      h('div', { class: 'group' }, h('div', { class: 'row' }, h('div', { class: 'grow' }, '删除预设'),
        h('button', { class: 'danger', onclick: async () => {
          if (!await confirmBox('删除预设', `删除预设“${preset.name}”？用它创建的比赛不受影响。`, '删除', true)) return;
          try { await api('DELETE', '/api/admin/contest-presets/' + enc(preset.id)); toast('已删除'); go('#/admin/presets'); } catch (error) { fail(error); }
        } }, '删除'))));
  }

  async function save() {
    if (saving) return;
    if (!f.name.trim()) { nameInput.focus(); return toast('请填写预设名称', true); }
    if (!/^\d\d:\d\d$/.test(f.startClock)) { clockInput.focus(); return toast('请填写开赛时刻', true); }
    if (!Number.isInteger(f.durationMinutes) || f.durationMinutes < 1) { durationInput.focus(); return toast('比赛时长须为正整数分钟', true); }
    const minutes = [f.earlyMinutes, f.downZipReleaseMinutes, f.passwordReleaseMinutes];
    if (minutes.some(value => value === '' || !Number.isInteger(value) || value < 0 || value > 10080))
      return toast('进入和公开时间须填写 0–10080 的整数分钟数', true);
    if (f.earlyMinutes < f.downZipReleaseMinutes || f.downZipReleaseMinutes < f.passwordReleaseMinutes)
      return toast('须满足：提前进入 ≥ down.zip 公开 ≥ 密码公布（开赛前分钟数）', true);
    const { name, ...config } = f;
    saving = true;
    try {
      const body = { name: name.trim(), config };
      if (preset) await api('PUT', '/api/admin/contest-presets/' + enc(preset.id), body);
      else await api('POST', '/api/admin/contest-presets', body);
      toast('已保存');
      go('#/admin/presets');
    } catch (error) { fail(error); } finally { saving = false; }
  }
  nameInput.focus();
}

// ============================================================ LemonServer results and code

// Reads the results of several contests one by one; closing the dialog stops after the current one.
async function fetchResultsBatch(ids) {
  const status = h('p', { role: 'status' }), errors = h('div', { class: 'err-list' });
  const dialog = modal('获取成绩', h('div', { class: 'stack' }, status, errors), [{ label: '关闭' }]);
  let done = 0, unlinked = 0;
  const failed = [];
  for (const [i, id] of ids.entries()) {
    if (!dialog.el.isConnected) break;
    status.textContent = `正在获取 ${i + 1} / ${ids.length}：${id}`;
    try { await api('POST', `/api/admin/contests/${enc(id)}/results`); done++; }
    catch (error) { if (error.status === 400) unlinked++; else failed.push(error.message); }
  }
  status.textContent = `已获取 ${done} 场` + (unlinked ? `，${unlinked} 场未关联 LemonServer` : '') + (failed.length ? `，${failed.length} 场失败` : '');
  put(errors, failed.map(text => h('div', null, text)));
  return done;
}

function importCodeDialog(c, reload) {
  const file = h('input', { type: 'file', accept: '.zip', class: 'hidden', 'aria-label': '代码 ZIP' });
  const chosen = h('span', { class: 'muted' }, '未选择文件');
  file.addEventListener('change', () => { chosen.textContent = file.files[0]?.name || '未选择文件'; });
  const report = h('div', { role: 'status' });
  modal('导入代码', h('div', { class: 'stack' },
    h('p', { class: 'muted small' }, '按“选手/题目.cpp”存放，可多一层比赛或题目文件夹；按本场选手的账号、姓名或文件夹名匹配。已有的不同代码不会被覆盖。'),
    h('div', { class: 'flex' }, h('button', { type: 'button', onclick: () => file.click() }, '选择 ZIP'), chosen, file), report), [
    { label: '关闭' }, { label: '导入', primary: true, onClick: async () => {
      const selected = file.files[0];
      if (!selected || !/\.zip$/i.test(selected.name)) { toast('请选择 ZIP 文件', true); return false; }
      const r = await api('POST', `/api/admin/contests/${enc(c.id)}/code`, undefined, { raw: selected });
      put(report, h('p', null, h('b', null, `匹配 ${r.matched} 人`), r.failed ? `，${r.failed} 个文件夹未匹配` : ''),
        h('p', { class: 'muted small' }, `导入 ${r.imported} 份，已存在 ${r.skipped} 份，失败 ${r.failedFiles} 份` + (r.ignored ? `，忽略 ${r.ignored} 个其他文件` : '')),
        r.errors.length ? h('div', { class: 'err-list' }, r.errors.map(e => h('div', null, `${e.path}：${e.message}`))) : null);
      file.value = ''; chosen.textContent = '未选择文件';
      await reload();
      return false;
    } }]);
}

// ============================================================ statistics of several contests

// `group` (a group ID, or '' for everyone) is part of the address: #/admin/statistics?contests=a,b&group=3
async function renderStatistics(ids, group = '') {
  const main = shell('contests');
  const back = h('a', { class: 'btn', href: '#/admin' }, '返回比赛');
  if (!ids.length) {
    append(main, h('div', { class: 'page-head' }, h('h2', null, '成绩统计'), h('div', { class: 'right' }, back)),
      h('div', { class: 'card empty' }, '在比赛列表中勾选比赛后点“统计成绩”'));
    return;
  }
  const groups = await api('GET', '/api/admin/groups');
  if (!groups.some(g => String(g.id) === group)) group = ''; // e.g. deleted since: count everyone
  const query = () => ids.map(id => 'contest=' + enc(id)).join('&') + (group ? '&group=' + enc(group) : '');
  let result = await api('GET', '/api/admin/statistics?' + query());
  if (!main.isConnected) return;
  let method = result.method, order = 'standard', direction = -1, columns = [], sorted = [], serial = 0;
  const sub = h('span', { class: 'muted' }), notices = h('div'), table = h('div', { class: 'table-wrap score-report' }), note = h('div', { class: 'section-foot' });
  const refresh = h('button', { 'data-refresh-results': '', onclick: async () => {
    refresh.disabled = true;
    try { await fetchResultsBatch(result.contests.filter(c => c.linked).map(c => c.id)); await reload(); } finally { refresh.disabled = false; }
  } }, '更新成绩');
  const reload = async () => {
    const request = ++serial, next = await api('GET', '/api/admin/statistics?' + query());
    if (request === serial && main.isConnected) { result = next; draw(); }
  };
  const groupName = () => groups.find(g => String(g.id) === group)?.name;
  const exportCsv = h('button', { 'data-export-statistics': '', onclick: async () => {
    try {
      const { tableText } = await import('./table-text.js');
      const lines = [columns.map(c => c.group ? `${c.group} ${c.label}` : c.label), ...sorted.map(r => columns.map(c => round(c.value(r))))];
      downloadBlob(new Blob([tableText(lines)], { type: 'text/csv;charset=utf-8' }),
        `成绩统计-${group ? groupName() + '-' : ''}${method === 'z' ? 'Z分数' : '最高分折百'}.csv`);
    } catch (error) { fail(error); }
  } }, '导出 CSV');
  // Changing whom to count keeps the chosen method and order; the address follows without reloading the page.
  const who = h('select', { 'aria-label': '统计对象', 'data-stat-group': '', onchange: async () => {
    group = who.value;
    history.replaceState(null, '', listHash('#/admin/statistics', 'contests', ids) + (group ? '&group=' + enc(group) : ''));
    try { await reload(); } catch (error) { fail(error); }
  } }, h('option', { value: '' }, '所有人'), groups.map(g => h('option', { value: g.id, selected: String(g.id) === group }, g.name)));
  const mode = h('div');
  append(main, h('div', { class: 'page-head' }, h('h2', null, '成绩统计'), sub, h('div', { class: 'right' }, refresh, exportCsv, back)),
    h('div', { class: 'toolbar' }, h('span', { class: 'muted' }, '统计对象'), who, h('span', { class: 'muted toolbar-gap' }, '标准分'), mode), notices, table, note);
  const round = n => typeof n === 'number' ? Number(n.toFixed(3)) : n;
  function draw() {
    const withResults = result.contests.filter(c => c.fetchedAt);
    sub.textContent = `${result.contests.length} 场比赛 · ${result.rows.length} 名选手`;
    const unlinked = result.contests.filter(c => !c.linked), missing = result.contests.filter(c => c.linked && !c.fetchedAt);
    put(notices,
      missing.length ? h('div', { class: 'notice' }, `${missing.length} 场尚未获取成绩：${missing.map(c => c.name).join('、')}`,
        h('button', { class: 'small', onclick: async () => { await fetchResultsBatch(missing.map(c => c.id)); await reload(); } }, '获取')) : null,
      unlinked.length ? h('div', { class: 'notice muted' }, `${unlinked.length} 场未关联 LemonServer，不计入：${unlinked.map(c => c.name).join('、')}`) : null);
    put(mode, segmented([['z', 'Z 分数'], ['percent', '最高分折百']], method, v => { method = v; draw(); }));
    const summary = [['username', '账号'], ['realName', '姓名'], ['count', '场次'], ['standard', '标均'], ['average', '平均分'],
      ['deviation', '标准差'], ['variance', '方差'], ['total', '总分']];
    columns = summary.map(([key, label]) => ({ key, label, value: r => key === 'standard' ? (method === 'z' ? r.meanZ : r.meanPercent) : r[key] }));
    result.contests.forEach((c, i) => {
      if (!c.fetchedAt) return;
      for (const [key, label] of [['score', '分数'], [method, '标准分']])
        columns.push({ key: `${i}:${key}`, label, group: c.name, value: r => r.scores[i]?.[key] ?? null });
    });
    if (!columns.some(c => c.key === order)) { order = 'standard'; direction = -1; }
    const col = columns.find(c => c.key === order);
    sorted = [...result.rows].sort((a, b) => {
      const x = col.value(a), y = col.value(b);
      if (x === null || y === null) return (x === null) - (y === null);
      return direction * (typeof x === 'number' ? x - y : x.localeCompare(y, 'zh-CN', { numeric: true })) || a.username.localeCompare(b.username, 'zh-CN', { numeric: true });
    });
    note.textContent = (method === 'z' ? 'Z 分数 =（得分 − 该场平均分）÷ 该场标准差' : '最高分折百 = 得分 ÷ 该场最高分 × 100') +
      '；标均为各场标准分的平均。只计有成绩的场次，缺考不计。' + (group ? '各场的平均分、标准差和最高分只按该分组计算。' : '');
    if (!withResults.length || !result.rows.length) {
      put(table, h('div', { class: 'empty' }, withResults.length && group ? `${groupName()}在所选比赛中没有成绩` : '所选比赛还没有成绩'));
      return;
    }
    const header = c => h('th', { scope: 'col', class: c.group ? '' : 'sum', 'aria-sort': c.key !== order ? 'none' : direction > 0 ? 'ascending' : 'descending' },
      h('button', { class: 'table-sort', 'data-stat-sort': c.key, onclick: () => {
        direction = order === c.key ? -direction : ['username', 'realName'].includes(c.key) ? 1 : -1; order = c.key; draw();
      } }, c.label, h('span', { class: 'sort-icon' + (c.key === order ? direction > 0 ? ' asc' : ' desc' : ''), 'aria-hidden': 'true' }, h('i', { class: 'up' }), h('i', { class: 'down' }))));
    put(table, h('table', { class: 'list' },
      h('thead', null,
        h('tr', { class: 'groups' }, h('th', { colspan: summary.length, scope: 'colgroup', class: 'sum' }, '汇总'),
          withResults.map(c => h('th', { colspan: 2, scope: 'colgroup', title: `${c.title} · ${c.count} 人 · 成绩更新于 ${fmtShort(c.fetchedAt)}` }, c.name))),
        h('tr', null, columns.map(header))),
      h('tbody', null, sorted.map(r => h('tr', null, columns.map((c, i) =>
        h('td', { class: [i < 2 ? 'text' : '', c.key === order ? 'ordered' : '', i === summary.length - 1 ? 'edge' : ''].filter(Boolean).join(' ') },
          round(c.value(r)) ?? '—')))))));
  }
  draw();
}
