// End-to-end tests: real BrowserFS and the file explorer must read each other's
// data. Run with `node tests/run.mjs` (needs Playwright with Chromium).
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

const server = http.createServer(async (req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root)) { res.writeHead(403).end(); return; }
  try {
    const body = await fs.readFile(p.endsWith('/') ? p + 'index.html' : p);
    res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;

let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) failures++; };

const browser = await chromium.launch();
const page = await browser.newPage({ acceptDownloads: true });
page.on('pageerror', (e) => { console.log('page error:', e.message); failures++; });

try {
  // 1. BrowserFS writes a sandbox.
  await page.goto(`${base}/tests/fixtures/browserfs.html`);
  await page.evaluate(async () => {
    await mount('file_sandbox');
    const f = fs();
    f.mkdirSync('/saves'); f.mkdirSync('/saves/slot1');
    f.writeFileSync('/saves/slot1/data.bin', BrowserFS.BFSRequire('buffer').Buffer.from([1, 2, 3, 4]));
    f.writeFileSync('/settings.json', '{"volume":5}');
    f.writeFileSync('/ünïcødé.txt', 'hi');
    await settle();
  });

  // 2. The file explorer opens it.
  await page.goto(`${base}/index.html`);
  await page.waitForSelector('#rows tr');
  const names = async () => page.$$eval('#rows tr', (rs) => rs.map((r) => r.querySelector('.name span').textContent));
  check(JSON.stringify(await names()) === JSON.stringify(['saves', 'settings.json', 'ünïcødé.txt']), 'lists the BrowserFS root (folders first)');
  check(await page.textContent('.crumbs .tag') === 'BrowserFS file system', 'detects the BrowserFS format');

  await page.dblclick('#rows tr:has-text("saves")');
  await page.waitForSelector('#rows tr:has-text("slot1")');
  await page.dblclick('#rows tr:has-text("slot1")');
  await page.waitForSelector('#rows tr:has-text("data.bin")');
  check((await page.textContent('#rows tr td:nth-child(2)')).trim() === '4 B', 'shows file size');

  // 3. Upload, mkdir, rename, copy, move, delete.
  await page.setInputFiles('#fileInput', [{ name: 'new.txt', mimeType: 'text/plain', buffer: Buffer.from('uploaded!') }]);
  await page.waitForSelector('#rows tr:has-text("new.txt")');
  check(true, 'uploads a file');

  await page.setInputFiles('#fileInput', [{ name: 'new.txt', mimeType: 'text/plain', buffer: Buffer.from('replaced') }]);
  await page.click('dialog .btn--primary'); // Replace
  await page.waitForSelector('.toast--ok:has-text("Uploaded 1 file")');
  check(true, 'replaces an existing file after asking');

  await page.click('[data-action=mkdir]');
  await page.fill('dialog input[type=text]', 'sub');
  await page.click('dialog .btn--primary');
  await page.waitForSelector('#rows tr:has-text("sub")');
  check(true, 'creates a folder');

  await page.click('#rows tr:has-text("data.bin")');
  await page.keyboard.press('F2');
  await page.fill('dialog input[type=text]', 'renamed.bin');
  await page.click('dialog .btn--primary');
  await page.waitForSelector('#rows tr:has-text("renamed.bin")');
  check(true, 'renames a file');

  await page.click('#rows tr:has-text("renamed.bin")');
  await page.keyboard.press('Control+c');
  await page.dblclick('#rows tr:has-text("sub")');
  await page.waitForSelector('#empty:not([hidden])');
  await page.keyboard.press('Control+v');
  await page.waitForSelector('#rows tr:has-text("renamed.bin")');
  check(true, 'copies a file into a folder');

  await page.keyboard.press('Backspace');
  await page.waitForSelector('#rows tr:has-text("sub")');
  await page.click('#rows tr:has-text("new.txt")');
  await page.keyboard.press('Control+x');
  await page.click('.crumbs button[data-path="/"]');
  await page.waitForSelector('#rows tr:has-text("settings.json")');
  await page.keyboard.press('Control+v');
  await page.waitForSelector('#rows tr:has-text("new.txt")');
  check(true, 'moves a file with cut and paste');

  // Download a folder as ZIP.
  await page.click('#rows tr:has-text("saves")');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-action=download]')]);
  const zipPath = await dl.path();
  const zip = await fs.readFile(zipPath);
  check(dl.suggestedFilename() === 'saves.zip' && zip.readUInt32LE(0) === 0x04034b50, 'downloads a folder as a ZIP');
  check(zip.includes(Buffer.from('saves/slot1/sub/renamed.bin')), 'ZIP holds nested paths');

  // 4. BrowserFS reads everything back.
  await page.goto(`${base}/tests/fixtures/browserfs.html`);
  const seen = await page.evaluate(async () => {
    await mount('file_sandbox');
    const f = fs();
    return {
      root: f.readdirSync('/').sort(),
      slot: f.readdirSync('/saves/slot1').sort(),
      copy: Array.from(f.readFileSync('/saves/slot1/sub/renamed.bin')),
      orig: Array.from(f.readFileSync('/saves/slot1/renamed.bin')),
      moved: f.readFileSync('/new.txt', 'utf8'),
      size: f.statSync('/new.txt').size,
      uni: f.readFileSync('/ünïcødé.txt', 'utf8'),
      isDir: f.statSync('/saves/slot1/sub').isDirectory(),
    };
  });
  check(JSON.stringify(seen.root) === JSON.stringify(['new.txt', 'saves', 'settings.json', 'ünïcødé.txt']), 'BrowserFS sees the moved file at the root');
  check(JSON.stringify(seen.slot) === JSON.stringify(['renamed.bin', 'sub']), 'BrowserFS sees the renamed file and new folder');
  check(JSON.stringify(seen.copy) === '[1,2,3,4]' && JSON.stringify(seen.orig) === '[1,2,3,4]', 'BrowserFS reads the copy and the original');
  check(seen.moved === 'replaced' && seen.size === 8, 'BrowserFS reads the replaced upload with the right size');
  check(seen.uni === 'hi' && seen.isDir, 'BrowserFS reads Unicode names and new folders');

  // 5. Recursive delete, and nothing is left behind in the store.
  await page.goto(`${base}/index.html`);
  await page.waitForSelector('#rows tr:has-text("saves")');
  await page.click('#rows tr:has-text("saves")');
  await page.keyboard.press('Delete');
  await page.click('dialog .btn--danger');
  await page.waitForSelector('.toast--ok:has-text("Deleted")');
  const keys = await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('file_sandbox');
    r.onsuccess = () => { const q = r.result.transaction('file_sandbox').objectStore('file_sandbox').count(); q.onsuccess = () => { r.result.close(); res(q.result); }; };
  }));
  // root inode + root listing + 3 files x (inode + data) = 8
  check(keys === 8, `deleting a folder removes all its records (${keys} records left, expected 8)`);

  // 5b. Large folder: batched upload, virtual scrolling, BrowserFS reads it all.
  await page.dblclick('#rows tr:has-text("dest")').catch(() => {});
  const many = Array.from({ length: 450 }, (_, i) => ({ name: `save${String(i).padStart(3, '0')}.dat`, mimeType: 'application/octet-stream', buffer: Buffer.from(`file ${i}`) }));
  await page.setInputFiles('#fileInput', many);
  await page.waitForSelector('.toast--ok:has-text("Uploaded 450")');
  const rendered = await page.$$eval('#rows tr[data-path]', (r) => r.length);
  check(rendered < 200, `renders only the visible rows of a 453-item folder (${rendered} rows built)`);
  await page.evaluate(() => { const v = document.querySelector('#view'); v.scrollTop = v.scrollHeight; v.dispatchEvent(new Event('scroll')); });
  await page.waitForSelector('#rows tr:has-text("save449.dat")');
  check(true, 'scrolling to the end shows the last row');
  await page.click('#rows tr:has-text("save449.dat")');
  await page.keyboard.press('Home');
  await page.waitForSelector('#rows tr.sel:has-text("new.txt")');
  check(true, 'Home jumps back to the first row');
  await page.goto(`${base}/tests/fixtures/browserfs.html`);
  const big = await page.evaluate(async () => {
    await mount('file_sandbox');
    const f = fs();
    return { n: f.readdirSync('/').filter((x) => x.startsWith('save')).length, last: f.readFileSync('/save449.dat', 'utf8') };
  });
  check(big.n === 450 && big.last === 'file 449', 'BrowserFS reads all 450 batched uploads');
  await page.goto(`${base}/index.html`);
  await page.waitForSelector('#rows tr[data-path]');

  // 6. A separate database and store with different names, and a raw store.
  await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('game_saves', 1);
    r.onupgradeneeded = () => { const s = r.result.createObjectStore('kv'); s.put({ level: 3, name: 'x' }, 'progress'); s.put(new Uint8Array([9, 9]).buffer, 'blob'); };
    r.onsuccess = () => { r.result.close(); res(); };
  }));
  await page.goto(`${base}/index.html?db=game_saves&store=kv`);
  await page.waitForSelector('#rows tr:has-text("progress")');
  check(await page.textContent('.crumbs .tag') === 'Key/value store', 'opens a non-BrowserFS store as key/value data');
  check((await page.$$('#dblist .store')).length >= 2, 'lists every database and store of the origin');

  await page.click('[data-action=newSandbox]');
  await page.fill('dialog input[type=text]', 'my_db');
  await page.click('dialog .btn--primary');
  await page.fill('dialog input[type=text]', 'my_store');
  await page.click('dialog .btn--primary');
  await page.waitForSelector('#empty:has-text("This folder is empty")');
  await page.goto(`${base}/tests/fixtures/browserfs.html`);
  const fresh = await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('my_db');
    r.onsuccess = () => { res([...r.result.objectStoreNames]); r.result.close(); };
  }));
  check(JSON.stringify(fresh) === '["my_store"]', 'creates a database and store with different names');

  // BrowserFS opens databases at version 1 only, so one created here must stay there.
  await page.goto(`${base}/index.html?db=made_here&store=made_here`);
  await page.click('#empty .btn--primary');
  await page.waitForSelector('#empty:has-text("This folder is empty")');
  await page.setInputFiles('#fileInput', [{ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('from manager') }]);
  await page.waitForSelector('.toast--ok:has-text("Uploaded 1")');
  await page.goto(`${base}/tests/fixtures/browserfs.html`);
  const made = await page.evaluate(async () => { await mount('made_here'); return fs().readFileSync('/a.txt', 'utf8'); }).catch((e) => String(e));
  check(made === 'from manager', `BrowserFS mounts a database the file explorer created (${made})`);


  // 7. ZIPs are built in a worker, and large ones can stream to a file on disk.
  await page.goto(`${base}/index.html?db=file_sandbox&store=file_sandbox`);
  await page.waitForSelector('#rows tr[data-path]');
  check(await page.evaluate(() => window.fileManager.features.find((f) => f.id === 'worker').ok), 'module workers are available for ZIP building');
  await page.evaluate(() => {
    window.fileManager.settings.diskZipMin = 1; // treat every ZIP as large
    window.__written = [];
    window.showSaveFilePicker = async (opts) => ({
      name: opts.suggestedName,
      createWritable: async () => ({
        write: async (part) => { window.__written.push(new Uint8Array(part instanceof ArrayBuffer ? part : part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength))); },
        close: async () => { window.__closed = true; },
        abort: async () => {},
      }),
    });
  });
  await page.click('#rows tr[data-path]');
  await page.keyboard.press('Control+a');
  await page.click('[data-action=download]');
  await page.click('dialog button:has-text("Choose where to save")');
  await page.waitForSelector('.toast--ok:has-text("Saved")');
  const disk = Buffer.from(await page.evaluate(() => {
    const total = window.__written.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total); let o = 0;
    for (const p of window.__written) { out.set(p, o); o += p.length; }
    return window.__closed ? Array.from(out) : [];
  }));
  const eocd = disk.length >= 22 ? disk.readUInt32LE(disk.length - 22) : 0;
  check(disk.readUInt32LE(0) === 0x04034b50 && eocd === 0x06054b50 && disk.includes(Buffer.from('save449.dat')),
    `streams a ZIP to a file on disk (${disk.length} bytes written)`);

  // 8. Offline: the service worker serves the page without a connection.
  const ready = await page.evaluate(async () => { await navigator.serviceWorker.ready; return true; });
  await page.reload();
  await page.waitForSelector('#rows tr[data-path]');
  await page.context().setOffline(true);
  await page.reload();
  const offlineRows = await page.waitForSelector('#rows tr[data-path]', { timeout: 5000 }).then(() => true, () => false);
  await page.context().setOffline(false);
  check(ready && offlineRows, 'opens and lists files while offline');

  // 9. A browser missing a feature gets a notice once.
  const otherCtx = await browser.newContext();
  const other = await otherCtx.newPage();
  await other.addInitScript(() => { delete IDBFactory.prototype.databases; });
  await other.goto(`${base}/index.html?db=file_sandbox&store=file_sandbox`);
  const notice = await other.waitForSelector('dialog[open]:has-text("Listing databases")', { timeout: 5000 }).then(() => true, () => false);
  check(notice, 'tells the player which features this browser lacks');
  if (notice) await other.click('dialog button:has-text("Got it")');
  check(await other.isVisible('#featureNote button'), 'keeps a link to the notice in the sidebar');
  await other.reload();
  await other.waitForSelector('.crumbs .tag');
  await other.waitForTimeout(600);
  const again = await other.$eval('dialog[open]', (d) => d.textContent).catch(() => '');
  check(!again, `does not show the same notice again ${again.slice(0, 80)}`);
  const created = await other.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('file_sandbox'); let fresh = false;
    r.onupgradeneeded = () => { fresh = true; r.transaction.abort(); };
    r.onsuccess = () => { r.result.close(); res(true); };
    r.onerror = (e) => { e.preventDefault(); res(!fresh); };
  }));
  check(!created, 'opening a missing database does not create an empty one (it would break BrowserFS)');
  await otherCtx.close();
} catch (e) {
  console.log('FAIL', e.message);
  failures++;
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
