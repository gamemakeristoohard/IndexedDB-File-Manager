import { listDatabases, hasDatabaseList, databaseExists, openStore, deleteDatabase, deleteObjectStore } from './idb.js';
import { Volume, detectFormat, joinPath, dirname, basename, splitPath, validateName, uniqueName } from './bfs.js';
import { RawStore, valueToBlob, toJSON } from './raw.js';
import { zipBuilder } from './zip.js';
import { checkFeatures, unseenMissing, markSeen } from './features.js';

const DEFAULT_NAME = 'file_sandbox';
const $ = (sel) => document.querySelector(sel);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  for (const k of kids) if (k != null) n.append(k);
  return n;
};
const icon = (id, cls = '') => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  if (cls) s.setAttribute('class', cls);
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#i-' + id);
  s.append(u);
  return s;
};

// ---------------------------------------------------------------- state ----

const state = {
  dbName: '', storeName: '',
  db: null,
  mode: null, // 'bfs' | 'raw' | 'missing' | 'error'
  vol: null, raw: null,
  cwd: '/',
  entries: [], view: [],
  selected: new Set(), anchor: null, focus: null,
  sort: { key: 'name', dir: 1 },
  filter: '',
  history: [], hIndex: -1,
  clipboard: null, // { op: 'cut'|'copy', paths, db, store }
  dbs: [],
  busy: 0,
};

const isFs = () => state.mode === 'bfs';
const loc = () => `${state.dbName} / ${state.storeName}`;

// ------------------------------------------------------------- helpers ----

export function formatSize(n) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const formatDate = (ms) => (ms ? dateFmt.format(new Date(ms)) : '');

const EXT = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'ico', 'avif'],
  audio: ['mp3', 'ogg', 'wav', 'flac', 'm4a', 'aac', 'opus', 'wma', 'aiff'],
  video: ['mp4', 'webm', 'mov', 'mkv', 'avi', 'wmv', 'flv'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'],
  text: ['txt', 'json', 'ini', 'cfg', 'log', 'xml', 'csv', 'md', 'js', 'css', 'html', 'yml', 'yaml', 'toml', 'lua'],
};
const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp',
  svg: 'image/svg+xml', ico: 'image/x-icon', avif: 'image/avif', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav',
  flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', opus: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
};
const extOf = (name) => (name.includes('.') ? name.split('.').pop().toLowerCase() : '');
const kindOf = (name) => Object.keys(EXT).find((k) => EXT[k].includes(extOf(name))) || 'file';

/**
 * Splits `items` into groups of at most `maxBytes` (by `size(item)`) and
 * `maxCount` items, so each group can be one IndexedDB transaction.
 */
function batches(items, size, maxBytes = 32 * 2 ** 20, maxCount = 2000) {
  const out = [];
  let cur = [], bytes = 0;
  for (const it of items) {
    const n = size(it);
    if (cur.length && (bytes + n > maxBytes || cur.length >= maxCount)) { out.push(cur); cur = []; bytes = 0; }
    cur.push(it);
    bytes += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

function errMsg(e) { return (e && (e.message || e.name)) || String(e); }

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

// -------------------------------------------------------------- toasts ----

function toast(title, { type = '', detail = '', timeout = 4000, progress = false, onCancel, action } = {}) {
  const t = el('div', { className: `toast ${type ? 'toast--' + type : ''}` });
  const close = el('button', { textContent: '×', title: onCancel ? 'Cancel' : 'Close', ariaLabel: onCancel ? 'Cancel' : 'Close' });
  const head = el('div', { className: 'toast__title' }, el('span', { textContent: title }), close);
  const d = el('div', { className: 'toast__detail', textContent: detail });
  const bar = progress ? el('progress', { max: 1, value: 0 }) : null;
  t.append(head, d, bar || '');
  if (action) {
    const b = el('button', { type: 'button', className: 'btn btn--primary toast__action', textContent: action.label });
    b.onclick = () => { api.remove(); action.run(); };
    t.append(b);
  }
  $('#toasts').append(t);
  let timer;
  const api = {
    remove() { clearTimeout(timer); t.remove(); },
    update({ title: tt, detail: dd, value, type: ty }) {
      if (tt != null) head.firstChild.textContent = tt;
      if (dd != null) d.textContent = dd;
      if (value != null && bar) bar.value = value;
      if (ty) t.className = `toast toast--${ty}`;
    },
    finish(title2, opts = {}) { api.update({ title: title2, ...opts }); bar && bar.remove(); onCancel = null; timer = setTimeout(api.remove, opts.timeout || 3500); },
  };
  close.onclick = () => { if (onCancel) onCancel(); api.remove(); };
  if (timeout && !progress) timer = setTimeout(api.remove, timeout);
  return api;
}
const fail = (e, title = 'Something went wrong') => toast(title, { type: 'error', detail: errMsg(e), timeout: 8000 });

// ------------------------------------------------------------- dialogs ----

/**
 * Shows a modal. Resolves with { button, value, checked } or null on cancel.
 * buttons: [{ id, label, kind }]; the last one is the default (Enter).
 */
function ask({ title, message = '', input, checkbox, buttons = [{ id: 'ok', label: 'OK', kind: 'primary' }], validate, cancel: showCancel = true }) {
  const dlg = $('#dialog');
  dlg.replaceChildren();
  const form = el('form', { method: 'dialog' });
  form.append(el('h3', { textContent: title }));
  if (message) form.append(el('p', { textContent: message }));
  let field, check;
  const error = el('div', { className: 'error' });
  if (input) {
    field = el('input', { type: 'text', value: input.value || '', spellcheck: false, autocomplete: 'off' });
    form.append(el('label', {}, input.label || '', field), error);
  }
  if (checkbox) {
    check = el('input', { type: 'checkbox', checked: !!checkbox.checked });
    form.append(el('label', { className: 'check' }, check, ' ' + checkbox.label));
  }
  const actions = el('div', { className: 'actions' });
  const cancel = el('button', { type: 'button', className: 'btn', textContent: 'Cancel' });
  if (showCancel) actions.append(cancel);
  for (const b of buttons) {
    actions.append(el('button', { type: 'submit', value: b.id, className: `btn ${b.kind ? 'btn--' + b.kind : ''}`, textContent: b.label }));
  }
  form.append(actions);
  dlg.append(form);

  const check0 = () => {
    const msg = validate && field ? validate(field.value) : null;
    error.textContent = msg || '';
    actions.querySelectorAll('[type=submit]').forEach((b) => { b.disabled = !!msg; });
    return !msg;
  };
  if (field) field.addEventListener('input', check0);

  return new Promise((resolve) => {
    let result = null;
    cancel.onclick = () => dlg.close();
    form.onsubmit = (ev) => {
      ev.preventDefault();
      if (field && !check0()) return;
      const button = (ev.submitter && ev.submitter.value) || buttons[buttons.length - 1].id;
      result = { button, value: field ? field.value.trim() : undefined, checked: check ? check.checked : undefined };
      dlg.close();
    };
    dlg.onclose = () => resolve(result);
    dlg.showModal();
    if (field) {
      field.focus();
      const sel = input.select;
      field.setSelectionRange(0, sel != null ? sel : field.value.length);
      if (input.validateNow) check0();
    } else actions.lastChild.focus();
  });
}

// ----------------------------------------------------------- databases ----

async function refreshDbs() {
  try {
    state.dbs = await listDatabases();
  } catch (e) { state.dbs = []; fail(e, 'Could not list databases'); }
  renderDbs();
}

function renderDbs() {
  const ul = $('#dblist');
  ul.replaceChildren();
  if (!hasDatabaseList) {
    ul.append(el('li', { className: 'store store--none', textContent: 'This browser cannot list databases. Type a database and store name below.' }));
  } else if (!state.dbs.length) {
    ul.append(el('li', { className: 'store store--none', textContent: 'No databases on this site yet.' }));
  }
  for (const d of state.dbs) {
    const li = el('li');
    const del = el('button', { className: 'icon-btn', title: `Delete database "${d.name}"`, ariaLabel: `Delete database ${d.name}` }, icon('delete'));
    del.onclick = () => removeDatabase(d.name);
    const add = el('button', { className: 'icon-btn', title: `Add a store to "${d.name}"`, ariaLabel: `Add a store to ${d.name}` }, icon('add'));
    add.onclick = () => newSandbox(d.name);
    li.append(el('div', { className: 'db' }, icon('db'), el('span', { className: 'db__name', textContent: d.name, title: d.name }),
      el('span', { className: 'db__ver', textContent: 'v' + d.version }), add, del));
    if (!d.stores.length) li.append(el('div', { className: 'store store--none', textContent: 'no object stores' }));
    for (const s of d.stores) {
      const active = d.name === state.dbName && s === state.storeName;
      const b = el('button', { className: 'store' + (active ? ' store--active' : ''), title: `${d.name} / ${s}` },
        el('span', { className: 'store__name', textContent: s }));
      if (active) b.setAttribute('aria-current', 'true');
      b.onclick = () => { openTarget(d.name, s); $('#app').classList.remove('sidebar-open'); };
      b.oncontextmenu = (ev) => {
        ev.preventDefault();
        showMenu(ev.clientX, ev.clientY, [
          { label: 'Open', icon: 'open', run: () => openTarget(d.name, s) },
          { label: 'Delete this store', icon: 'delete', run: () => removeStore(d.name, s) },
        ]);
      };
      li.append(b);
    }
    ul.append(li);
  }
  const f = $('#openForm');
  f.db.value = state.dbName;
  f.store.value = state.storeName;
}

async function renderStorage() {
  const box = $('#storage');
  if (!navigator.storage || !navigator.storage.estimate) return;
  try {
    const [{ usage = 0, quota = 0 }, persisted] = await Promise.all([
      navigator.storage.estimate(), navigator.storage.persisted ? navigator.storage.persisted() : false]);
    const pct = quota ? Math.min(100, (usage / quota) * 100) : 0;
    box.replaceChildren(
      el('div', { textContent: `${formatSize(usage)} used of ${formatSize(quota)} available to this site` }),
      el('div', { className: 'storage__bar' }, el('div', { style: `width:${pct.toFixed(2)}%` })),
    );
    if (navigator.storage.persist) {
      if (persisted) box.append(el('div', { textContent: 'Storage is persistent: the browser will not clear it on its own.' }));
      else {
        const b = el('button', { className: 'linkbtn', textContent: 'Keep this data persistent' });
        b.title = 'Asks the browser not to clear this site\'s data when space runs low';
        b.onclick = async () => {
          const ok = await navigator.storage.persist();
          toast(ok ? 'Storage is now persistent' : 'The browser declined to make storage persistent', { type: ok ? 'ok' : 'error' });
          renderStorage();
        };
        box.append(b);
      }
    }
  } catch { /* estimate unavailable */ }
}

function closeDb() {
  if (state.db) { state.db.onclose = null; state.db.onversionchange = null; state.db.close(); }
  state.db = null; state.vol = null; state.raw = null;
}

/** Opens a database and store and shows its contents. */
async function openTarget(dbName, storeName, { create = false, path = '/' } = {}) {
  closeDb();
  Object.assign(state, {
    dbName, storeName, mode: null, cwd: '/', entries: [], history: [], hIndex: -1, filter: '',
  });
  state.selected.clear();
  $('#filter').value = '';
  localStorage.setItem('idbfm:last', JSON.stringify({ db: dbName, store: storeName }));
  const url = new URL(location.href);
  url.searchParams.set('db', dbName);
  url.searchParams.set('store', storeName);
  history.replaceState(null, '', url);
  document.title = `${storeName} — IndexedDB File Explorer`;

  try {
    // Opening a database that does not exist would create it, so check first.
    if (!create && !(await databaseExists(dbName))) {
      state.mode = 'missing';
      renderDbs();
      return render();
    }
    state.db = await openStore(dbName, storeName, {
      create,
      onClose: () => {
        if (state.db === null) return;
        state.db = null;
        toast('Database connection closed', { type: 'error', detail: 'Another page changed or deleted this database. Click it in the list to reopen.', timeout: 10000 });
      },
    });
    let format = await detectFormat(state.db, storeName);
    if (format === 'empty' && create) {
      await new Volume(state.db, storeName).init();
      format = 'bfs';
    }
    if (format === 'bfs') {
      state.mode = 'bfs';
      state.vol = new Volume(state.db, storeName);
      state.sort = { key: 'name', dir: 1 };
    } else {
      state.mode = 'raw';
      state.raw = new RawStore(state.db, storeName);
      state.rawInfo = await state.raw.info();
      state.rawEmpty = format === 'empty';
    }
    if (create) await refreshDbs(); else renderDbs();
    if (!(await navigate(path, true)) && path !== '/') await navigate('/', true);
  } catch (e) {
    state.mode = 'error';
    state.error = errMsg(e);
    if (/has no store/.test(state.error) || e.code === 'ENOENT') state.mode = 'missing';
    renderDbs();
    render();
  }
}

async function newSandbox(dbPreset = '') {
  const r = await askTwo('New file system', dbPreset || DEFAULT_NAME, dbPreset ? 'files' : DEFAULT_NAME);
  if (!r) return;
  await openTarget(r.db, r.store, { create: true });
  if (state.mode === 'raw' && !state.rawEmpty) toast('That store already holds other data, so it opened as a key/value list.', { timeout: 7000 });
}

async function askTwo(title, db, store) {
  const a = await ask({
    title, message: 'A database can hold several stores. BrowserFS uses the same name for both by default.',
    input: { label: 'Database name', value: db }, validate: (v) => (v.trim() ? null : 'Enter a name.'),
    buttons: [{ id: 'next', label: 'Next', kind: 'primary' }],
  });
  if (!a) return null;
  const b = await ask({
    title,
    message: `Database: ${a.value}` + (state.dbs.some((d) => d.name === a.value)
      ? '\n\nThis database already exists, so adding a store raises its version. BrowserFS only opens version 1 databases, so use a new database for anything BrowserFS should read.'
      : ''),
    input: { label: 'Store name', value: store === DEFAULT_NAME && a.value !== DEFAULT_NAME ? a.value : store },
    validate: (v) => (v.trim() ? null : 'Enter a name.'),
    buttons: [{ id: 'ok', label: 'Create', kind: 'primary' }],
  });
  return b ? { db: a.value, store: b.value } : null;
}

async function removeDatabase(name) {
  const r = await ask({
    title: `Delete database "${name}"?`,
    message: 'Every store and file in it is deleted for good. Pages that use it (such as a game\'s saves) lose that data.',
    buttons: [{ id: 'del', label: 'Delete database', kind: 'danger' }],
  });
  if (!r) return;
  if (name === state.dbName) closeDb();
  try {
    await deleteDatabase(name);
    toast(`Deleted "${name}"`, { type: 'ok' });
  } catch (e) { fail(e, 'Could not delete the database'); }
  await refreshDbs();
  if (name === state.dbName) { state.mode = 'missing'; render(); }
  renderStorage();
}

async function removeStore(dbName, storeName) {
  const r = await ask({
    title: `Delete store "${storeName}"?`,
    message: `Everything in "${dbName} / ${storeName}" is deleted for good.`,
    buttons: [{ id: 'del', label: 'Delete store', kind: 'danger' }],
  });
  if (!r) return;
  if (dbName === state.dbName) closeDb();
  try {
    await deleteObjectStore(dbName, storeName);
    toast(`Deleted "${storeName}"`, { type: 'ok' });
  } catch (e) { fail(e, 'Could not delete the store'); }
  await refreshDbs();
  if (dbName === state.dbName) {
    if (storeName === state.storeName) { state.mode = 'missing'; render(); } else openTarget(state.dbName, state.storeName, { path: state.cwd });
  }
  renderStorage();
}

// ----------------------------------------------------------- navigation ----

async function navigate(path, push = true) {
  try {
    const entries = await loadEntries(path);
    state.cwd = path;
    state.entries = entries;
    state.selected.clear();
    state.anchor = state.focus = null;
    state.filter = '';
    $('#filter').value = '';
    if (push) {
      state.history = state.history.slice(0, state.hIndex + 1);
      if (state.history[state.hIndex] !== path) state.history.push(path);
      state.hIndex = state.history.length - 1;
    }
    const url = new URL(location.href);
    if (path === '/') url.searchParams.delete('path'); else url.searchParams.set('path', path);
    history.replaceState(null, '', url);
  } catch (e) {
    fail(e, 'Could not open the folder');
    render();
    return false;
  }
  render();
  $('#view').scrollTop = 0;
  return true;
}

async function loadEntries(path) {
  if (isFs()) return state.vol.list(path);
  if (state.mode === 'raw') {
    const items = await state.raw.list();
    return items.map((it, i) => ({ ...it, path: String(i), isDir: false, mtime: 0 }));
  }
  return [];
}

/** Reloads the current folder, keeping the selection where possible. */
async function reload() {
  const keepSel = new Set(state.selected);
  try {
    state.entries = await loadEntries(state.cwd);
  } catch (e) {
    if (isFs() && state.cwd !== '/') return navigate(dirname(state.cwd), false);
    fail(e, 'Could not refresh');
  }
  state.selected = new Set(state.entries.filter((e) => keepSel.has(e.path)).map((e) => e.path));
  render();
  renderStorage();
}

// -------------------------------------------------------------- render ----

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function sortedView() {
  const { key, dir } = state.sort;
  const f = state.filter.toLowerCase();
  const list = f ? state.entries.filter((e) => e.name.toLowerCase().includes(f)) : state.entries.slice();
  list.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    let r = 0;
    if (key === 'size') r = (a.size || 0) - (b.size || 0);
    else if (key === 'mtime') r = (a.mtime || 0) - (b.mtime || 0);
    else if (key === 'type') r = collator.compare(a.type || '', b.type || '');
    return (r || collator.compare(a.name, b.name)) * dir;
  });
  return list;
}

// Folders with more than VIRTUAL_MIN entries only build the rows on screen
// (plus a margin), with spacer rows standing in for the rest.
const VIRTUAL_MIN = 300, OVERSCAN = 30;
let rowH = 37;
const isVirtual = () => state.view.length > VIRTUAL_MIN;

function buildRow(e, raw, cut) {
  const kind = e.isDir ? 'dir' : raw ? 'key' : kindOf(e.name);
  const ic = icon(e.isDir ? 'folder' : kind === 'key' ? 'key' : kind === 'file' ? 'file' : kind, e.isDir ? 'dir' : 't-' + kind);
  const tr = el('tr', {},
    el('td', { title: e.name }, el('div', { className: 'name' }, ic, el('span', { textContent: e.name }))),
    el('td', { textContent: e.isDir ? '' : formatSize(e.size) }),
    el('td', { textContent: raw ? e.type : formatDate(e.mtime) }),
  );
  tr.dataset.path = e.path;
  const sel = state.selected.has(e.path);
  if (sel) tr.className = 'sel';
  if (cut && cut.has(e.path)) tr.classList.add('cut');
  if (e.broken) { tr.classList.add('broken'); tr.title = 'This entry\'s data is missing or damaged'; }
  if (isFs()) tr.draggable = true;
  tr.setAttribute('aria-selected', sel);
  return tr;
}

function spacer(h) {
  const tr = el('tr', { className: 'spacer' }, el('td', { colSpan: 3, style: `height:${h}px` }));
  tr.setAttribute('aria-hidden', 'true');
  return tr;
}

function renderRows() {
  const view = state.view, body = $('#rows'), v = $('#view');
  const raw = state.mode === 'raw';
  const cut = state.clipboard && state.clipboard.op === 'cut' && state.clipboard.db === state.dbName
    && state.clipboard.store === state.storeName ? new Set(state.clipboard.paths) : null;
  let start = 0, end = view.length;
  if (isVirtual()) {
    const top = v.scrollTop - $('.files thead').offsetHeight;
    start = Math.max(0, Math.floor(top / rowH) - OVERSCAN);
    end = Math.min(view.length, Math.ceil((top + v.clientHeight) / rowH) + OVERSCAN);
  }
  state.window = [start, end];
  const frag = document.createDocumentFragment();
  if (start > 0) frag.append(spacer(start * rowH));
  for (let i = start; i < end; i++) frag.append(buildRow(view[i], raw, cut));
  if (end < view.length) frag.append(spacer((view.length - end) * rowH));
  body.replaceChildren(frag);
  if (isVirtual()) {
    const first = body.querySelector('tr:not(.spacer)');
    const h = first && first.getBoundingClientRect().height;
    if (h && Math.abs(h - rowH) > 0.5) { rowH = h; renderRows(); }
  }
}

/** Scrolls row `i` of the view into sight. */
function revealRow(i) {
  const v = $('#view');
  if (!isVirtual()) {
    const tr = $('#rows').querySelector(`tr:nth-child(${i + 1})`);
    if (tr) tr.scrollIntoView({ block: 'nearest' });
    return;
  }
  const head = $('.files thead').offsetHeight;
  const top = head + i * rowH;
  if (top - head < v.scrollTop) v.scrollTop = top - head;
  else if (top + rowH > v.scrollTop + v.clientHeight) v.scrollTop = top + rowH - v.clientHeight;
  renderRows();
}

function render() {
  const raw = state.mode === 'raw';
  state.view = sortedView();

  // header
  const heads = document.querySelectorAll('.files th');
  heads[0].textContent = raw ? 'Key' : 'Name';
  heads[2].textContent = raw ? 'Type' : 'Modified';
  heads[2].dataset.sort = raw ? 'type' : 'mtime';
  heads.forEach((th) => {
    if (th.dataset.sort === state.sort.key) th.setAttribute('aria-sort', state.sort.dir > 0 ? 'ascending' : 'descending');
    else th.removeAttribute('aria-sort');
  });

  renderRows();

  // empty state
  const empty = $('#empty');
  empty.replaceChildren();
  let show = !state.view.length;
  if (state.mode === 'missing') {
    empty.append(el('strong', { textContent: 'Nothing here yet' }),
      el('div', { textContent: `There is no store "${state.storeName}" in database "${state.dbName}".` }),
      button('Create it as a file system', 'btn btn--primary', () => openTarget(state.dbName, state.storeName, { create: true })));
    show = true;
  } else if (state.mode === 'error') {
    empty.append(el('strong', { textContent: 'Could not open this store' }), el('div', { textContent: state.error }),
      button('Try again', 'btn', () => openTarget(state.dbName, state.storeName)));
    show = true;
  } else if (raw && state.rawEmpty && !state.entries.length) {
    empty.append(el('strong', { textContent: 'This store is empty' }),
      el('div', { textContent: 'Set it up as a BrowserFS-compatible file system to use folders.' }),
      button('Set up as a file system', 'btn btn--primary', async () => {
        try { await new Volume(state.db, state.storeName).init(); openTarget(state.dbName, state.storeName); } catch (e) { fail(e); }
      }));
  } else if (show) {
    empty.append(el('strong', { textContent: state.filter ? 'No matches' : 'This folder is empty' }),
      el('div', { textContent: state.filter ? `Nothing here matches "${state.filter}".` : 'Drop files here, or use the upload button.' }));
  }
  empty.hidden = !show;

  renderCrumbs();
  renderToolbar();
  renderStatus();
}

const button = (text, className, onclick) => el('button', { type: 'button', textContent: text, className, onclick });

function renderCrumbs() {
  const nav = $('#crumbs');
  nav.replaceChildren();
  const root = el('button', { textContent: state.storeName || '—', title: loc() });
  root.dataset.path = '/';
  root.onclick = () => navigate('/');
  nav.append(root);
  if (isFs()) {
    const parts = splitPath(state.cwd);
    parts.forEach((p, i) => {
      const b = el('button', { textContent: p });
      b.dataset.path = joinPath(...parts.slice(0, i + 1));
      b.onclick = () => navigate(b.dataset.path);
      nav.append(el('span', { className: 'sep', textContent: '›' }), b);
    });
  }
  const tag = { bfs: 'BrowserFS file system', raw: 'Key/value store', missing: 'Not found', error: 'Error' }[state.mode];
  if (tag) nav.append(el('span', { className: 'tag', textContent: tag, title: loc() }));
}

function renderToolbar() {
  const n = state.selected.size;
  const open = state.mode === 'bfs' || state.mode === 'raw';
  const keyPathStore = state.mode === 'raw' && state.rawInfo && state.rawInfo.keyPath !== null;
  const can = {
    back: state.hIndex > 0, forward: state.hIndex < state.history.length - 1,
    up: isFs() && state.cwd !== '/', refresh: open,
    upload: open && !keyPathStore, paste: isFs() && !!state.clipboard && state.clipboard.db === state.dbName && state.clipboard.store === state.storeName,
    rename: n === 1 && !keyPathStore,
  };
  document.querySelectorAll('.toolbar [data-action]').forEach((b) => {
    const a = b.dataset.action;
    if (a === 'toggleSidebar') return;
    let ok = open;
    if (a in can) ok = can[a];
    if (b.dataset.fs !== undefined && !isFs()) ok = false;
    if (b.dataset.sel === '+' && !n) ok = false;
    b.disabled = !ok;
  });
}

function renderStatus() {
  const st = $('#status');
  const sel = state.view.filter((e) => state.selected.has(e.path));
  const parts = [];
  if (state.mode === 'bfs' || state.mode === 'raw') {
    parts.push(`${state.view.length} ${state.mode === 'raw' ? 'keys' : 'items'}${state.filter ? ` (of ${state.entries.length})` : ''}`);
    if (sel.length) parts.push(`${sel.length} selected, ${formatSize(sel.reduce((s, e) => s + (e.size || 0), 0))}`);
    if (state.clipboard && isFs()) parts.push(`${state.clipboard.paths.length} on clipboard to ${state.clipboard.op === 'cut' ? 'move' : 'copy'}`);
  }
  st.replaceChildren(...parts.map((t) => el('span', { textContent: t })), el('span', { textContent: loc(), style: 'margin-left:auto' }));
}

// ----------------------------------------------------------- selection ----

function selectedEntries() { return state.view.filter((e) => state.selected.has(e.path)); }

function setSelection(paths, focus) {
  state.selected = new Set(paths);
  if (focus !== undefined) state.focus = focus;
  const rows = $('#rows').children;
  for (const tr of rows) {
    const on = state.selected.has(tr.dataset.path);
    tr.classList.toggle('sel', on);
    tr.setAttribute('aria-selected', on);
  }
  renderToolbar();
  renderStatus();
}

function clickRow(path, ev) {
  const idx = state.view.findIndex((e) => e.path === path);
  if (ev.shiftKey && state.anchor != null) {
    const a = state.view.findIndex((e) => e.path === state.anchor);
    const [lo, hi] = a < idx ? [a, idx] : [idx, a];
    const range = state.view.slice(lo, hi + 1).map((e) => e.path);
    setSelection(ev.ctrlKey || ev.metaKey ? [...state.selected, ...range] : range, path);
    return;
  }
  if (ev.ctrlKey || ev.metaKey) {
    const s = new Set(state.selected);
    s.has(path) ? s.delete(path) : s.add(path);
    state.anchor = path;
    setSelection(s, path);
    return;
  }
  state.anchor = path;
  setSelection([path], path);
}

function moveFocus(delta, extend) {
  if (!state.view.length) return;
  let i = state.view.findIndex((e) => e.path === state.focus);
  i = i < 0 ? (delta > 0 ? 0 : state.view.length - 1) : Math.max(0, Math.min(state.view.length - 1, i + delta));
  const path = state.view[i].path;
  if (extend && state.anchor != null) clickRow(path, { shiftKey: true });
  else { state.anchor = path; setSelection([path], path); }
  revealRow(i);
}

// ------------------------------------------------------------- actions ----

async function openEntry(e) {
  if (e.isDir) return navigate(e.path);
  return preview(e);
}

async function readEntry(e) {
  if (isFs()) {
    const bytes = await state.vol.readFile(e.path);
    return new Blob([bytes], { type: MIME[extOf(e.name)] || 'application/octet-stream' });
  }
  return valueToBlob(await state.raw.get(e.key));
}

async function preview(e) {
  let blob;
  try { blob = await readEntry(e); } catch (err) { return fail(err, 'Could not read the file'); }
  const dlg = $('#preview');
  const body = el('div', { className: 'preview__body' });
  const dl = el('button', { className: 'icon-btn', title: 'Download', ariaLabel: 'Download' }, icon('download'));
  dl.onclick = () => saveBlob(blob, downloadName(e, blob));
  const close = el('button', { className: 'icon-btn', title: 'Close', ariaLabel: 'Close', textContent: '×', style: 'font-size:22px' });
  close.onclick = () => dlg.close();
  dlg.replaceChildren(el('div', { className: 'preview__head' },
    el('h3', { textContent: e.name, title: e.name }), el('span', { textContent: formatSize(blob.size), style: 'color:var(--fg-2);font-size:12px' }), dl, close), body);

  let url;
  const kind = isFs() ? kindOf(e.name) : '';
  const mime = blob.type;
  if ((kind === 'image' || mime.startsWith('image/')) && blob.size < 64 * 2 ** 20) {
    url = URL.createObjectURL(blob);
    body.append(el('img', { src: url, alt: e.name }));
  } else if (kind === 'audio' || mime.startsWith('audio/')) {
    url = URL.createObjectURL(blob);
    body.append(el('audio', { src: url, controls: true }));
  } else if (kind === 'video' || mime.startsWith('video/')) {
    url = URL.createObjectURL(blob);
    body.append(el('video', { src: url, controls: true }));
  } else {
    const head = new Uint8Array(await blob.slice(0, 512 * 1024).arrayBuffer());
    let text = null;
    if (!head.subarray(0, 8000).includes(0)) {
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(head); } catch { /* binary */ }
      if (text == null && head.length === 512 * 1024) {
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(head.subarray(0, head.length - 4), { stream: true }); } catch { /* binary */ }
      }
    }
    if (text != null) {
      if (blob.size > head.length) text += `\n\n… (${formatSize(blob.size - head.length)} more not shown)`;
      body.append(el('pre', { textContent: text }));
    } else body.append(el('pre', { textContent: hexDump(head.subarray(0, 4096)) + (blob.size > 4096 ? `\n… (${formatSize(blob.size - 4096)} more)` : '') }));
  }
  dlg.onclose = () => { if (url) URL.revokeObjectURL(url); body.replaceChildren(); };
  dlg.showModal();
}

function hexDump(u8) {
  const lines = [];
  for (let i = 0; i < u8.length; i += 16) {
    const row = u8.subarray(i, i + 16);
    const hex = [...row].map((b) => b.toString(16).padStart(2, '0')).join(' ').padEnd(47);
    const asc = [...row].map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
    lines.push(`${i.toString(16).padStart(8, '0')}  ${hex}  ${asc}`);
  }
  return lines.join('\n') || '(empty)';
}

function downloadName(e, blob) {
  if (isFs()) return e.name;
  const safe = e.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 120) || 'value';
  if (extOf(safe)) return safe;
  return safe + (blob.type === 'application/json' ? '.json' : blob.type === 'text/plain' ? '.txt' : '');
}

// ZIPs at least this big offer to stream straight to a file on disk.
const settings = { diskZipMin: 512 * 2 ** 20, memoryZipWarn: 2 * 2 ** 30 };
const canSaveToDisk = () => typeof window.showSaveFilePicker === 'function';

/** Collects the archive in memory, then downloads it as one Blob. */
function memorySink(name) {
  const parts = [];
  return {
    write: async (p) => { parts.push(...p); },
    close: async () => saveBlob(new Blob(parts, { type: 'application/zip' }), name),
    abort: async () => { parts.length = 0; },
    label: 'ZIP ready',
  };
}

/** Writes the archive to a file the user picked, as it is built. */
async function diskSink(handle) {
  const w = await handle.createWritable();
  return {
    write: async (p) => { for (const part of p) await w.write(part); },
    close: () => w.close(),
    abort: () => w.abort().catch(() => {}),
    label: `Saved ${handle.name}`,
  };
}

/** Picks where a ZIP of `total` bytes goes: memory, or a file on disk. */
async function chooseSink(name, total) {
  if (total >= settings.diskZipMin && canSaveToDisk()) {
    const r = await ask({
      title: `Save this ${formatSize(total)} ZIP to disk?`,
      message: 'Large ZIPs can be written straight to a file while they are built, so they never have to fit in memory.',
      buttons: [{ id: 'memory', label: 'Download normally' }, { id: 'disk', label: 'Choose where to save', kind: 'primary' }],
    });
    if (!r) return null;
    if (r.button === 'disk') {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: name,
          types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }],
        });
        return diskSink(handle);
      } catch (e) {
        if (e.name === 'AbortError') return null;
        throw e;
      }
    }
  } else if (total >= settings.memoryZipWarn) {
    const r = await ask({
      title: `This ZIP is ${formatSize(total)}`,
      message: 'This browser has to hold the whole ZIP in memory before saving it, and may run out. Chrome and Edge can save large ZIPs straight to disk instead.',
      buttons: [{ id: 'go', label: 'Download anyway', kind: 'primary' }],
    });
    if (!r) return null;
  }
  return memorySink(name);
}

async function download() {
  const sel = selectedEntries();
  if (!sel.length) return;
  if (sel.length === 1 && !sel[0].isDir) {
    try { const blob = await readEntry(sel[0]); saveBlob(blob, downloadName(sel[0], blob)); } catch (e) { fail(e, 'Download failed'); }
    return;
  }
  const base = sel.length === 1 ? sel[0].name : (isFs() && state.cwd !== '/' ? basename(state.cwd) : state.storeName);
  let sink = null, zip = null, t = null, cancelled = false;
  try {
    // What goes in, grouped so each group is read in one transaction.
    let groups, total;
    if (isFs()) {
      const items = await state.vol.tree(sel.map((e) => e.path));
      total = items.reduce((s, i) => s + (i.isDir ? 0 : i.size), 0);
      groups = batches(items, (i) => (i.isDir ? 0 : i.size));
    } else {
      total = sel.reduce((s, e) => s + (e.size || 0), 0);
      groups = batches(sel, (e) => e.size || 0, 32 * 2 ** 20, 200);
    }
    sink = await chooseSink(`${base}.zip`, total);
    if (!sink) return;

    t = toast('Preparing ZIP…', { progress: true, onCancel: () => { cancelled = true; } });
    zip = zipBuilder();
    const used = new Set();
    const read = isFs()
      ? async (g) => {
        const data = await state.vol.readData(g.filter((i) => !i.isDir).map((i) => i.id));
        let j = 0;
        return g.map((it) => ({ name: it.rel, data: it.isDir ? null : data[j++], mtime: it.mtime }));
      }
      : async (g) => Promise.all(g.map(async (e) => {
        const blob = await readEntry(e);
        return { name: downloadName(e, blob), data: new Uint8Array(await blob.arrayBuffer()), mtime: Date.now() };
      }));

    let done = 0;
    let next = groups.length ? read(groups[0]) : null;
    for (let g = 0; g < groups.length; g++) {
      const files = await next;
      if (cancelled) break;
      next = g + 1 < groups.length ? read(groups[g + 1]) : null; // read ahead while zipping
      if (next) next.catch(() => {});
      if (!isFs()) {
        for (const f of files) {
          while (used.has(f.name)) f.name = '_' + f.name;
          used.add(f.name);
        }
      }
      const bytes = files.reduce((s, f) => s + (f.data ? f.data.byteLength : 0), 0);
      await sink.write(await zip.add(files)); // checksums are computed in the worker
      done += bytes;
      t.update({ value: total ? done / total : (g + 1) / groups.length, detail: files[files.length - 1].name });
    }
    if (cancelled) { await sink.abort(); return; }
    await sink.write(await zip.end());
    t.update({ detail: 'Saving…' });
    await sink.close();
    t.finish(sink.label, { type: 'ok', detail: `${zip.count} entries, ${formatSize(done)}` });
  } catch (e) {
    if (sink) await sink.abort();
    if (t) t.remove();
    fail(e, 'Download failed');
  } finally {
    if (zip) zip.close();
  }
}

async function mkdir() {
  const taken = Object.fromEntries(state.entries.map((e) => [e.name, 1]));
  const r = await ask({
    title: 'New folder', input: { label: 'Name', value: uniqueName('New folder', taken) },
    validate: (v) => validateName(v) || (taken[v.trim()] ? 'That name is taken here.' : null),
    buttons: [{ id: 'ok', label: 'Create', kind: 'primary' }],
  });
  if (!r) return;
  try {
    await state.vol.mkdir(joinPath(state.cwd, r.value));
    await reload();
    const p = joinPath(state.cwd, r.value);
    state.anchor = p;
    setSelection([p], p);
  } catch (e) { fail(e, 'Could not create the folder'); }
}

async function rename() {
  const [e] = selectedEntries();
  if (!e) return;
  const taken = Object.fromEntries(state.entries.filter((x) => x !== e).map((x) => [x.name, 1]));
  const dot = e.isDir ? -1 : e.name.lastIndexOf('.');
  const r = await ask({
    title: `Rename ${e.isDir ? 'folder' : isFs() ? 'file' : 'key'}`,
    input: { label: 'New name', value: e.name, select: dot > 0 ? dot : undefined },
    validate: (v) => (isFs() ? validateName(v) : (v.trim() ? null : 'Enter a key.')) || (taken[v.trim()] ? 'That name is taken here.' : null),
    buttons: [{ id: 'ok', label: 'Rename', kind: 'primary' }],
  });
  if (!r || r.value === e.name) return;
  try {
    if (isFs()) {
      await state.vol.rename(e.path, r.value);
      state.selected = new Set([joinPath(state.cwd, r.value)]);
    } else {
      await state.raw.rename(e.key, r.value);
    }
    await reload();
  } catch (err) { fail(err, 'Could not rename'); }
}

async function remove() {
  const sel = selectedEntries();
  if (!sel.length) return;
  const dirs = sel.filter((e) => e.isDir).length;
  const what = sel.length === 1 ? `"${sel[0].name}"` : `${sel.length} items`;
  const r = await ask({
    title: `Delete ${what}?`,
    message: (dirs ? 'Folders are deleted with everything inside them. ' : '') + 'This cannot be undone.',
    buttons: [{ id: 'del', label: 'Delete', kind: 'danger' }],
  });
  if (!r) return;
  try {
    if (isFs()) await state.vol.remove(sel.map((e) => e.path));
    else await state.raw.remove(sel.map((e) => e.key));
    if (state.clipboard) state.clipboard.paths = state.clipboard.paths.filter((p) => !sel.some((e) => p === e.path || p.startsWith(e.path + '/')));
    if (state.clipboard && !state.clipboard.paths.length) state.clipboard = null;
    state.selected.clear();
    await reload();
    toast(`Deleted ${what}`, { type: 'ok' });
  } catch (e) { fail(e, 'Could not delete'); }
}

function toClipboard(op) {
  const sel = selectedEntries();
  if (!sel.length) return;
  state.clipboard = { op, paths: sel.map((e) => e.path), db: state.dbName, store: state.storeName };
  render();
}

async function paste(dest = state.cwd) {
  const c = state.clipboard;
  if (!c || !isFs() || c.db !== state.dbName || c.store !== state.storeName) return;
  if (await transfer(c.paths, dest, c.op === 'copy') && c.op === 'cut') state.clipboard = null;
  render();
}

async function transfer(paths, dest, copy) {
  try {
    await state.vol.transfer(paths, dest, { copy });
    await reload();
    toast(`${copy ? 'Copied' : 'Moved'} ${paths.length === 1 ? `"${basename(paths[0])}"` : `${paths.length} items`}`, { type: 'ok', detail: `to ${dest === '/' ? state.storeName : basename(dest)}` });
    return true;
  } catch (e) { fail(e, copy ? 'Copy failed' : 'Move failed'); return false; }
}

// -------------------------------------------------------------- upload ----

/** Reads dropped folders recursively. Returns [{ file, rel }]. */
async function filesFromDrop(dt) {
  const out = [];
  const entries = [...dt.items].filter((i) => i.kind === 'file').map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
  if (!entries.length || entries.some((e) => !e)) return [...dt.files].map((file) => ({ file, rel: file.name }));
  const walk = async (entry, prefix) => {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ file, rel: prefix + entry.name });
    } else if (entry.isDirectory) {
      out.push({ dir: true, rel: prefix + entry.name });
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const child of batch) await walk(child, prefix + entry.name + '/');
      }
    }
  };
  for (const e of entries) await walk(e, '');
  return out;
}

async function upload(items) {
  if (!items.length) return;
  if (state.mode === 'raw') return uploadRaw(items.filter((i) => i.file));
  if (!isFs()) return;
  const base = state.cwd;
  const files = items.filter((i) => i.file);

  // ask once about files that already exist (one read transaction)
  const kinds = await state.vol.kinds(files.map((it) => joinPath(base, it.rel)));
  const conflicts = files.filter((_, i) => kinds[i] === 'file');
  let overwrite = false, skip = new Set();
  if (conflicts.length) {
    const r = await ask({
      title: conflicts.length === 1 ? `"${conflicts[0].rel}" already exists` : `${conflicts.length} files already exist`,
      message: conflicts.slice(0, 6).map((c) => c.rel).join('\n') + (conflicts.length > 6 ? `\n…and ${conflicts.length - 6} more` : ''),
      buttons: [{ id: 'skip', label: 'Skip them' }, { id: 'replace', label: 'Replace', kind: 'primary' }],
    });
    if (!r) return;
    overwrite = r.button === 'replace';
    if (!overwrite) skip = new Set(conflicts);
  }

  let cancelled = false;
  const work = items.filter((it) => !skip.has(it));
  const total = work.reduce((s, it) => s + (it.file ? it.file.size : 0), 0) || 1;
  const nFiles = work.filter((it) => it.file).length;
  const t = toast(`Uploading ${nFiles} file${nFiles === 1 ? '' : 's'}`, { progress: true, onCancel: () => { cancelled = true; } });
  // Each group is read into memory and written in one transaction; the next
  // group is read from disk while the current one is being written.
  const groups = batches(work, (it) => (it.file ? it.file.size : 0));
  const read = (g) => Promise.all(g.map(async (it) => ({
    path: joinPath(base, it.rel),
    data: it.file ? await it.file.arrayBuffer() : null,
    mtime: it.file ? it.file.lastModified : 0,
  })));
  let done = 0, count = 0;
  const errors = [];
  try {
    let next = groups.length ? read(groups[0]) : null;
    for (let g = 0; g < groups.length && !cancelled; g++) {
      let ready;
      try { ready = await next; } catch (e) { errors.push(`Could not read the files: ${errMsg(e)}`); break; }
      next = g + 1 < groups.length ? read(groups[g + 1]) : null;
      next && next.catch(() => {});
      t.update({ detail: groups[g][groups[g].length - 1].rel });
      try {
        const errs = await state.vol.writeMany(ready, { overwrite });
        const failed = new Set(errs.map((e) => e.path));
        for (const e of errs) errors.push(`${e.path.slice(base.length).replace(/^\//, '')}: ${errMsg(e.error)}`);
        count += ready.filter((r) => r.data && !failed.has(r.path)).length;
      } catch (e) { errors.push(errMsg(e)); break; } // storage error (e.g. quota): stop
      done += groups[g].reduce((s, it) => s + (it.file ? it.file.size : 0), 0);
      t.update({ value: done / total });
    }
  } finally {
    await reload();
  }
  if (errors.length) {
    t.remove();
    fail(errors.slice(0, 20).join('\n') + (errors.length > 20 ? `\n…and ${errors.length - 20} more` : ''),
      count ? `Uploaded ${count}, ${errors.length} failed` : 'Upload failed');
  } else t.finish(cancelled ? `Upload cancelled after ${count} files` : `Uploaded ${count} file${count === 1 ? '' : 's'}`, { type: cancelled ? '' : 'ok', detail: '' });
}

async function uploadRaw(items) {
  const existing = new Set(state.entries.map((e) => e.name));
  const clash = items.filter((i) => existing.has(i.file.name));
  if (clash.length) {
    const r = await ask({
      title: `${clash.length} key${clash.length === 1 ? '' : 's'} already exist`,
      message: 'Uploading replaces the values stored under these keys.',
      buttons: [{ id: 'replace', label: 'Replace', kind: 'primary' }],
    });
    if (!r) return;
  }
  const t = toast(`Storing ${items.length} value${items.length === 1 ? '' : 's'}`, { progress: true });
  try {
    let i = 0;
    for (const it of items) {
      await state.raw.put(it.file.name, await it.file.arrayBuffer());
      t.update({ value: ++i / items.length, detail: it.file.name });
    }
    t.finish(`Stored ${i} value${i === 1 ? '' : 's'}`, { type: 'ok' });
  } catch (e) { t.remove(); fail(e, 'Upload failed'); }
  await reload();
}

// ----------------------------------------------------------- context menu ----

function showMenu(x, y, items) {
  const m = $('#ctx');
  m.replaceChildren();
  for (const it of items) {
    if (it === '-') { m.append(el('hr')); continue; }
    const b = el('button', { type: 'button', disabled: !!it.disabled, role: 'menuitem' }, icon(it.icon), el('span', { textContent: it.label }), it.key ? el('kbd', { textContent: it.key }) : null);
    b.onclick = () => { hideMenu(); it.run(); };
    m.append(el('li', {}, b));
  }
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 4) + 'px';
  m.style.top = Math.min(y, innerHeight - r.height - 4) + 'px';
  const first = m.querySelector('button:not(:disabled)');
  if (first) first.focus();
}
function hideMenu() { $('#ctx').hidden = true; }

function rowMenu(x, y) {
  const sel = selectedEntries();
  const n = sel.length;
  const fs = isFs();
  showMenu(x, y, [
    { label: n === 1 && sel[0].isDir ? 'Open' : 'Preview', icon: 'open', disabled: n !== 1, run: () => openEntry(sel[0]), key: 'Enter' },
    { label: n > 1 || (n === 1 && sel[0].isDir) ? 'Download as ZIP' : 'Download', icon: 'download', run: download },
    '-',
    { label: 'Rename', icon: 'rename', disabled: n !== 1 || (state.mode === 'raw' && state.rawInfo.keyPath !== null), run: rename, key: 'F2' },
    ...(fs ? [
      { label: 'Cut', icon: 'cut', run: () => toClipboard('cut'), key: 'Ctrl+X' },
      { label: 'Copy', icon: 'copy', run: () => toClipboard('copy'), key: 'Ctrl+C' },
      { label: 'Paste into folder', icon: 'paste', disabled: !(n === 1 && sel[0].isDir && state.clipboard), run: () => paste(sel[0].path) },
    ] : []),
    '-',
    { label: 'Delete', icon: 'delete', run: remove, key: 'Del' },
  ]);
}

function backgroundMenu(x, y) {
  const fs = isFs();
  if (state.mode !== 'bfs' && state.mode !== 'raw') return;
  showMenu(x, y, [
    ...(fs ? [{ label: 'New folder', icon: 'newfolder', run: mkdir }] : []),
    { label: 'Upload files', icon: 'upload', run: () => $('#fileInput').click(), disabled: state.mode === 'raw' && state.rawInfo.keyPath !== null },
    ...(fs ? [
      { label: 'Upload a folder', icon: 'uploadfolder', run: () => $('#folderInput').click() },
      { label: 'Paste', icon: 'paste', disabled: !state.clipboard, run: () => paste(), key: 'Ctrl+V' },
    ] : []),
    '-',
    { label: 'Download everything as ZIP', icon: 'download', disabled: !state.entries.length, run: () => { setSelection(state.view.map((e) => e.path)); download(); } },
    { label: 'Refresh', icon: 'refresh', run: reload, key: 'F5' },
  ]);
}

// -------------------------------------------------------------- wiring ----

const actions = {
  toggleSidebar: () => $('#app').classList.toggle('sidebar-open'),
  refreshDbs: async () => { await refreshDbs(); renderStorage(); },
  newSandbox: () => newSandbox(),
  back: () => { if (state.hIndex > 0) navigate(state.history[--state.hIndex], false); },
  forward: () => { if (state.hIndex < state.history.length - 1) navigate(state.history[++state.hIndex], false); },
  up: () => { if (isFs() && state.cwd !== '/') navigate(dirname(state.cwd)); },
  refresh: () => reload(),
  mkdir, rename, download, remove,
  upload: () => $('#fileInput').click(),
  uploadFolder: () => $('#folderInput').click(),
  cut: () => toClipboard('cut'),
  copy: () => toClipboard('copy'),
  paste: () => paste(),
};

function wire() {
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-action]');
    if (b && !b.disabled && actions[b.dataset.action]) actions[b.dataset.action]();
    if (!ev.target.closest('#ctx')) hideMenu();
    if (!ev.target.closest('#sidebar, [data-action=toggleSidebar]')) $('#app').classList.remove('sidebar-open');
  });

  $('#openForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    openTarget(f.db.value.trim(), f.store.value.trim());
  });

  document.querySelector('.files thead').addEventListener('click', (ev) => {
    const th = ev.target.closest('th');
    if (!th) return;
    const key = th.dataset.sort;
    state.sort = { key, dir: state.sort.key === key ? -state.sort.dir : 1 };
    render();
  });

  $('#filter').addEventListener('input', (ev) => { state.filter = ev.target.value; render(); });

  const rows = $('#rows');
  rows.addEventListener('click', (ev) => {
    const tr = ev.target.closest('tr[data-path]');
    if (tr) clickRow(tr.dataset.path, ev);
  });
  rows.addEventListener('dblclick', (ev) => {
    const tr = ev.target.closest('tr[data-path]');
    const e = tr && state.view.find((x) => x.path === tr.dataset.path);
    if (e) openEntry(e);
  });
  $('#view').addEventListener('click', (ev) => {
    if (!ev.target.closest('tr[data-path], button') && !ev.ctrlKey && !ev.metaKey) setSelection([]);
  });
  $('#view').addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    const tr = ev.target.closest('tbody tr[data-path]');
    if (tr) {
      if (!state.selected.has(tr.dataset.path)) { state.anchor = tr.dataset.path; setSelection([tr.dataset.path], tr.dataset.path); }
      rowMenu(ev.clientX, ev.clientY);
    } else { setSelection([]); backgroundMenu(ev.clientX, ev.clientY); }
  });

  // keyboard
  document.addEventListener('keydown', (ev) => {
    if (!$('#ctx').hidden) {
      if (ev.key === 'Escape') { hideMenu(); ev.preventDefault(); }
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        const bs = [...$('#ctx').querySelectorAll('button:not(:disabled)')];
        const i = bs.indexOf(document.activeElement);
        bs[(i + (ev.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length].focus();
        ev.preventDefault();
      }
      return;
    }
    if (document.querySelector('dialog[open]')) return;
    const typing = ev.target.matches('input, textarea');
    const mod = ev.ctrlKey || ev.metaKey;
    if (ev.altKey && ev.key === 'ArrowLeft') { actions.back(); ev.preventDefault(); return; }
    if (ev.altKey && ev.key === 'ArrowRight') { actions.forward(); ev.preventDefault(); return; }
    if (ev.key === 'F5') { reload(); ev.preventDefault(); return; }
    if (typing) return;
    const fs = isFs();
    switch (true) {
      case ev.key === 'ArrowDown': moveFocus(1, ev.shiftKey); break;
      case ev.key === 'ArrowUp': moveFocus(-1, ev.shiftKey); break;
      case ev.key === 'Home': moveFocus(-1e9, ev.shiftKey); break;
      case ev.key === 'End': moveFocus(1e9, ev.shiftKey); break;
      case ev.key === 'Enter': { const s = selectedEntries(); if (s.length === 1) openEntry(s[0]); break; }
      case ev.key === 'Backspace': actions.up(); break;
      case ev.key === 'Delete': if (state.selected.size) remove(); break;
      case ev.key === 'F2': if (state.selected.size === 1) rename(); break;
      case ev.key === 'Escape': setSelection([]); break;
      case mod && ev.key.toLowerCase() === 'a': setSelection(state.view.map((e) => e.path)); break;
      case mod && fs && ev.key.toLowerCase() === 'c': toClipboard('copy'); break;
      case mod && fs && ev.key.toLowerCase() === 'x': toClipboard('cut'); break;
      case mod && fs && ev.key.toLowerCase() === 'v': paste(); break;
      default: return;
    }
    ev.preventDefault();
  });

  // file inputs
  $('#fileInput').addEventListener('change', (ev) => {
    upload([...ev.target.files].map((file) => ({ file, rel: file.name })));
    ev.target.value = '';
  });
  $('#folderInput').addEventListener('change', (ev) => {
    upload([...ev.target.files].map((file) => ({ file, rel: file.webkitRelativePath || file.name })));
    ev.target.value = '';
  });

  // drag and drop: files from the desktop, and rows onto folders to move them
  const view = $('#view'), zone = $('#dropzone');
  let depth = 0, dragging = null;
  const external = (ev) => ev.dataTransfer && [...ev.dataTransfer.types].includes('Files');
  view.addEventListener('dragstart', (ev) => {
    const tr = ev.target.closest('tr[data-path]');
    if (!tr || !isFs()) return;
    if (!state.selected.has(tr.dataset.path)) setSelection([tr.dataset.path], tr.dataset.path);
    dragging = [...state.selected];
    ev.dataTransfer.effectAllowed = 'copyMove';
    ev.dataTransfer.setData('text/plain', dragging.map(basename).join('\n'));
  });
  view.addEventListener('dragend', () => { dragging = null; clearDropTarget(); });
  const dropTarget = (ev) => {
    const t = ev.target.closest('tbody tr[data-path], .crumbs button');
    if (!t) return null;
    const e = state.entries.find((x) => x.path === t.dataset.path);
    return (t.matches('.crumbs button') || (e && e.isDir)) && !dragging.includes(t.dataset.path) ? t : null;
  };
  const clearDropTarget = () => document.querySelectorAll('.droptarget').forEach((n) => { n.classList.remove('droptarget'); n.style.outline = ''; });
  const onOver = (ev) => {
    if (dragging) {
      clearDropTarget();
      const t = dropTarget(ev);
      if (t) { ev.preventDefault(); ev.dataTransfer.dropEffect = ev.ctrlKey || ev.altKey ? 'copy' : 'move'; t.classList.add('droptarget'); t.style.outline = '2px solid var(--accent)'; }
      return;
    }
    if (external(ev) && (state.mode === 'bfs' || state.mode === 'raw')) { ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy'; }
  };
  const onDrop = async (ev) => {
    if (dragging) {
      const t = dropTarget(ev);
      const paths = dragging;
      dragging = null;
      clearDropTarget();
      if (t) { ev.preventDefault(); await transfer(paths, t.dataset.path, ev.ctrlKey || ev.altKey); }
      return;
    }
    if (!external(ev)) return;
    ev.preventDefault();
    depth = 0; zone.hidden = true;
    try { upload(await filesFromDrop(ev.dataTransfer)); } catch (e) { fail(e, 'Could not read the dropped files'); }
  };
  for (const target of [view, $('#crumbs')]) {
    target.addEventListener('dragover', onOver);
    target.addEventListener('drop', onDrop);
  }
  view.addEventListener('dragenter', (ev) => { if (!dragging && external(ev) && (state.mode === 'bfs' || state.mode === 'raw')) { depth++; zone.hidden = false; } });
  view.addEventListener('dragleave', () => { if (!dragging && --depth <= 0) { depth = 0; zone.hidden = true; } });

  let frame = 0;
  const onScroll = () => {
    if (!isVirtual() || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const [s0, e0] = state.window;
      const top = view.scrollTop - $('.files thead').offsetHeight;
      const need0 = Math.floor(top / rowH), need1 = Math.ceil((top + view.clientHeight) / rowH);
      if (need0 < s0 + 5 && s0 > 0 || need1 > e0 - 5 && e0 < state.view.length) renderRows();
    });
  };
  view.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', () => { hideMenu(); if (isVirtual()) renderRows(); });
  window.addEventListener('blur', hideMenu);
}

// ------------------------------------------------- browser features ----

const features = checkFeatures();

function featureNotice() {
  const missing = features.filter((f) => !f.ok);
  return ask({
    title: missing.length === 1 ? '1 feature is not available in this browser' : `${missing.length} features are not available in this browser`,
    message: missing.map((f) => `• ${f.name}: ${f.missing}`).join('\n\n')
      + '\n\nEverything works in current versions of Chrome and Edge.',
    buttons: [{ id: 'ok', label: 'Got it', kind: 'primary' }],
    cancel: false,
  });
}

function setUpFeatures() {
  const missing = features.filter((f) => !f.ok);
  const note = $('#featureNote');
  if (!missing.length) { note.hidden = true; return; }
  const b = el('button', { type: 'button', className: 'linkbtn',
    textContent: `${missing.length} feature${missing.length === 1 ? ' is' : 's are'} not available in this browser` });
  b.onclick = () => featureNotice();
  note.replaceChildren(b);
  note.hidden = false;
  // Show the notice once, and again only if a different feature goes missing.
  if (unseenMissing(features).length) {
    setTimeout(async () => {
      if (document.querySelector('dialog[open]')) return;
      markSeen(features); // recorded when shown, so it survives a quick reload
      featureNotice();
    }, 300);
  }
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.addEventListener('message', (ev) => {
    if (ev.data && ev.data.type === 'updated') {
      toast('A new version of the file explorer is ready', {
        timeout: 0, detail: 'Reload to use it.', action: { label: 'Reload', run: () => location.reload() },
      });
    }
  });
  navigator.serviceWorker.register('sw.js').catch(() => { /* offline use is optional */ });
}

// ---------------------------------------------------------------- start ----

async function start() {
  wire();
  if (!('indexedDB' in window)) {
    document.body.textContent = 'This browser does not support IndexedDB.';
    return;
  }
  const q = new URLSearchParams(location.search);
  let last = {};
  try { last = JSON.parse(localStorage.getItem('idbfm:last')) || {}; } catch { /* ignore */ }
  const db = q.get('db') || last.db || DEFAULT_NAME;
  const store = q.get('store') || (q.get('db') ? q.get('db') : last.store) || DEFAULT_NAME;
  setUpFeatures();
  registerServiceWorker();
  const listing = refreshDbs(); // fills the sidebar in parallel
  renderStorage();
  await openTarget(db, store, { path: q.get('path') || '/' });
  await listing;
}

start();

// for tests and the console
window.fileManager = { state, settings, features, openTarget, refreshDbs, toJSON };
