// Reads and writes the on-disk format of BrowserFS's IndexedDB backend
// (AsyncKeyValueFileSystem), without BrowserFS itself.
//
// Layout of one object store:
//   "/"          -> inode of the root directory
//   <inode key>  -> inode (30-byte header + ASCII id of its data record)
//   <data id>    -> file bytes, or for a directory the UTF-8 JSON {name: inode key}
// Inode header (little endian): size u32 @0, mode u16 @4, atime f64 @6,
// mtime f64 @14, ctime f64 @22, data id @30.

import { req, run } from './idb.js';

const ROOT = '/';
const S_IFMT = 0xF000, S_IFDIR = 0x4000, S_IFREG = 0x8000;
const DIR_MODE = S_IFDIR | 0o777, FILE_MODE = S_IFREG | 0o644;
const enc = new TextEncoder(), dec = new TextDecoder();

export class FsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
    (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));

/** Accepts the value types BrowserFS (and other writers) leave in a store. */
export function toBytes(v) {
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  return null;
}

export function decodeInode(value) {
  const u8 = toBytes(value);
  if (!u8 || u8.byteLength <= 30) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const mode = dv.getUint16(4, true);
  const type = mode & S_IFMT;
  if (type !== S_IFDIR && type !== S_IFREG) return null;
  return {
    size: dv.getUint32(0, true),
    mode,
    atime: dv.getFloat64(6, true),
    mtime: dv.getFloat64(14, true),
    ctime: dv.getFloat64(22, true),
    id: String.fromCharCode(...u8.subarray(30)),
  };
}

export function encodeInode(n) {
  const buf = new ArrayBuffer(30 + n.id.length);
  const dv = new DataView(buf);
  dv.setUint32(0, n.size, true);
  dv.setUint16(4, n.mode, true);
  dv.setFloat64(6, n.atime, true);
  dv.setFloat64(14, n.mtime, true);
  dv.setFloat64(22, n.ctime, true);
  const u8 = new Uint8Array(buf, 30);
  for (let i = 0; i < n.id.length; i++) u8[i] = n.id.charCodeAt(i) & 0x7f;
  return buf;
}

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isDir = (inode) => (inode.mode & S_IFMT) === S_IFDIR;
const newInode = (mode, size, time = Date.now()) =>
  ({ size, mode, atime: time, mtime: time, ctime: time, id: uuid() });

/** Splits "/a/b/c" into ["a","b","c"]. */
export const splitPath = (p) => p.split('/').filter(Boolean);
export const joinPath = (...parts) => '/' + parts.flatMap((p) => splitPath(p)).join('/');
export const dirname = (p) => joinPath(...splitPath(p).slice(0, -1));
export const basename = (p) => splitPath(p).pop() || '';

export function validateName(name) {
  if (!name || !name.trim()) return 'Enter a name.';
  if (name === '.' || name === '..') return 'That name is reserved.';
  if (/[/\\]/.test(name)) return 'Names cannot contain / or \\.';
  return null;
}

/** What a store holds: a BrowserFS volume, nothing yet, or other data. */
export async function detectFormat(db, storeName) {
  return run(db, storeName, 'readonly', async (st) => {
    const root = await req(st.get(ROOT));
    if (root !== undefined) return decodeInode(root) && isDir(decodeInode(root)) ? 'bfs' : 'other';
    return (await req(st.count())) === 0 ? 'empty' : 'other';
  });
}

/**
 * One transaction's view of a volume. Inodes and listings are read once and
 * cached; writes are issued without waiting for each other (IndexedDB runs them
 * in order and aborts the transaction if one fails); changed folder listings
 * are written once, at the end, however many entries changed in them.
 */
class Session {
  constructor(st) { this.st = st; this.inodes = new Map(); this.lists = new Map(); this.dirty = new Map(); }

  put(value, key) { this.st.put(value, key); }
  del(key) { this.st.delete(key); }

  inode(key) {
    let p = this.inodes.get(key);
    if (!p) {
      p = req(this.st.get(key)).then((v) => {
        const n = decodeInode(v);
        if (!n) throw new FsError('EIO', `Damaged inode "${key}".`);
        return n;
      });
      this.inodes.set(key, p);
    }
    return p;
  }

  putInode(key, inode) {
    this.inodes.set(key, Promise.resolve(inode));
    this.put(encodeInode(inode), key);
  }

  listing(inode) {
    let p = this.lists.get(inode.id);
    if (!p) {
      p = req(this.st.get(inode.id)).then((v) => {
        const raw = toBytes(v);
        if (!raw) return {};
        try { return JSON.parse(dec.decode(raw)) || {}; } catch { throw new FsError('EIO', 'Damaged directory listing.'); }
      });
      this.lists.set(inode.id, p);
    }
    return p;
  }

  /** Marks a listing (the object `listing()` returned) as changed. */
  touch(inode, list) { this.dirty.set(inode.id, list); }

  flush() {
    for (const [id, list] of this.dirty) this.put(enc.encode(JSON.stringify(list)).buffer, id);
    this.dirty.clear();
  }

  async resolve(path) {
    let key = ROOT, inode = await this.inode(ROOT);
    for (const part of splitPath(path)) {
      if (!isDir(inode)) throw new FsError('ENOTDIR', `"${part}" is not inside a folder.`);
      const list = await this.listing(inode);
      if (!has(list, part)) throw new FsError('ENOENT', `"${path}" was not found.`);
      key = list[part];
      inode = await this.inode(key);
    }
    return { key, inode };
  }

  async resolveDir(path) {
    const r = await this.resolve(path);
    if (!isDir(r.inode)) throw new FsError('ENOTDIR', `"${path}" is not a folder.`);
    return r;
  }

  /** mkdir -p: returns the folder at `path`, creating missing parts. */
  async ensureDir(path) {
    let cur = { key: ROOT, inode: await this.inode(ROOT) };
    for (const part of splitPath(path)) {
      const list = await this.listing(cur.inode);
      if (has(list, part)) {
        const inode = await this.inode(list[part]);
        if (!isDir(inode)) throw new FsError('EEXIST', `"${part}" exists and is a file.`);
        cur = { key: list[part], inode };
      } else cur = this.createDir(cur.inode, list, part);
    }
    return cur;
  }

  createDir(parentInode, parentList, name) {
    const inode = newInode(DIR_MODE, 4096), key = uuid(), list = {};
    this.lists.set(inode.id, Promise.resolve(list));
    this.touch(inode, list);
    this.putInode(key, inode);
    parentList[name] = key;
    this.touch(parentInode, parentList);
    return { key, inode };
  }

  /** Deletes a node and everything below it. */
  async destroy(key) {
    const inode = await this.inode(key);
    if (isDir(inode)) {
      const list = await this.listing(inode);
      await Promise.all(Object.values(list).map((k) => this.destroy(k)));
      this.dirty.delete(inode.id);
    }
    this.del(inode.id);
    this.del(key);
  }

  /** Copies a node and everything below it; returns the new inode key. */
  async clone(key) {
    const src = await this.inode(key);
    const copy = { ...src, id: uuid() }, newKey = uuid();
    if (isDir(src)) {
      const entries = Object.entries(await this.listing(src));
      const keys = await Promise.all(entries.map(([, k]) => this.clone(k)));
      const out = {};
      entries.forEach(([name], i) => { out[name] = keys[i]; });
      this.lists.set(copy.id, Promise.resolve(out));
      this.touch(copy, out);
    } else {
      const data = await req(this.st.get(src.id));
      this.put(data === undefined ? new ArrayBuffer(0) : data, copy.id);
    }
    this.putInode(newKey, copy);
    return newKey;
  }
}

const toBuffer = (bytes) => (bytes instanceof ArrayBuffer ? bytes
  : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));

export class Volume {
  constructor(db, storeName) { this.db = db; this.storeName = storeName; }

  /** Runs `fn(session)` in one transaction; changed listings are written last. */
  tx(mode, fn) {
    return run(this.db, this.storeName, mode, async (st) => {
      const s = new Session(st);
      const result = await fn(s);
      s.flush();
      return result;
    });
  }

  /** Writes an empty root directory into an empty store. */
  init() {
    return this.tx('readwrite', async (s) => {
      if (await req(s.st.get(ROOT)) !== undefined) return;
      const root = newInode(DIR_MODE, 4096);
      s.put(enc.encode('{}').buffer, root.id);
      s.put(encodeInode(root), ROOT);
    });
  }

  list(path) {
    return this.tx('readonly', async (s) => {
      const { inode } = await s.resolveDir(path);
      const list = await s.listing(inode);
      const names = Object.keys(list);
      const inodes = await Promise.all(names.map((n) => s.inode(list[n]).catch(() => null)));
      return names.map((name, i) => {
        const n = inodes[i];
        return {
          name,
          path: joinPath(path, name),
          isDir: n ? isDir(n) : false,
          size: n ? (isDir(n) ? null : n.size) : 0,
          mtime: n ? n.mtime : 0,
          broken: !n,
        };
      });
    });
  }

  /** For each path: 'file', 'dir' or null if nothing is there. One transaction. */
  kinds(paths) {
    return this.tx('readonly', (s) => Promise.all(paths.map((p) => s.resolve(p).then(
      (r) => (isDir(r.inode) ? 'dir' : 'file'),
      (e) => { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; }))));
  }

  async exists(path) { return (await this.kinds([path]))[0] !== null; }

  async isDir(path) { return (await this.kinds([path]))[0] === 'dir'; }

  readFile(path) {
    return this.tx('readonly', async (s) => {
      const { inode } = await s.resolve(path);
      if (isDir(inode)) throw new FsError('EISDIR', `"${path}" is a folder.`);
      return toBytes(await req(s.st.get(inode.id))) || new Uint8Array(0);
    });
  }

  /** Reads the data records `ids` (from `tree`) in one transaction. */
  readData(ids) {
    return this.tx('readonly', (s) => Promise.all(ids.map((id) =>
      req(s.st.get(id)).then((v) => toBytes(v) || new Uint8Array(0)))));
  }

  mkdir(path) {
    return this.tx('readwrite', async (s) => {
      const parent = await s.ensureDir(dirname(path));
      const list = await s.listing(parent.inode);
      if (has(list, basename(path))) throw new FsError('EEXIST', `"${basename(path)}" already exists.`);
      s.createDir(parent.inode, list, basename(path));
    });
  }

  /**
   * Writes many files and folders in one transaction. Each item is
   * { path, data, mtime } with `data` an ArrayBuffer/view, or null for a folder.
   * Missing parent folders are created. An existing file is replaced in place
   * (its inode key stays, as BrowserFS does it) when `overwrite` is set; a
   * folder is never replaced. Returns the per-item errors; a storage error
   * (such as a full disk) rejects and writes nothing.
   */
  writeMany(items, { overwrite = false } = {}) {
    return this.tx('readwrite', async (s) => {
      const errors = [];
      const now = Date.now();
      for (const it of items) {
        try {
          if (it.data == null) { await s.ensureDir(it.path); continue; }
          const name = basename(it.path);
          const bad = validateName(name);
          if (bad) throw new FsError('EINVAL', bad);
          const data = toBuffer(it.data);
          const mtime = it.mtime || now;
          const parent = await s.ensureDir(dirname(it.path));
          const list = await s.listing(parent.inode);
          if (has(list, name)) {
            const key = list[name];
            const old = await s.inode(key);
            if (isDir(old)) throw new FsError('EISDIR', `A folder named "${name}" already exists.`);
            if (!overwrite) throw new FsError('EEXIST', `"${name}" already exists.`);
            s.put(data, old.id);
            s.putInode(key, { ...old, size: data.byteLength, mtime, ctime: now, atime: now });
            continue;
          }
          const inode = newInode(FILE_MODE, data.byteLength, now);
          inode.mtime = mtime;
          const key = uuid();
          s.put(data, inode.id);
          s.putInode(key, inode);
          list[name] = key;
          s.touch(parent.inode, list);
        } catch (e) {
          if (!(e instanceof FsError)) throw e;
          errors.push({ path: it.path, error: e });
        }
      }
      return errors;
    });
  }

  async writeFile(path, bytes, { mtime = Date.now(), overwrite = false } = {}) {
    const [err] = await this.writeMany([{ path, data: bytes, mtime }], { overwrite });
    if (err) throw err.error;
  }

  rename(path, newName) {
    const err = validateName(newName);
    if (err) return Promise.reject(new FsError('EINVAL', err));
    return this.tx('readwrite', async (s) => {
      const parent = await s.resolveDir(dirname(path));
      const list = await s.listing(parent.inode);
      const old = basename(path);
      if (!has(list, old)) throw new FsError('ENOENT', `"${old}" was not found.`);
      if (old === newName) return;
      if (has(list, newName)) throw new FsError('EEXIST', `"${newName}" already exists.`);
      list[newName] = list[old];
      delete list[old];
      s.touch(parent.inode, list);
    });
  }

  /** Deletes files and folders, folders with all their contents. */
  remove(paths) {
    return this.tx('readwrite', async (s) => {
      const jobs = [];
      for (const path of paths) {
        if (!splitPath(path).length) throw new FsError('EPERM', 'The root folder cannot be deleted.');
        const parent = await s.resolveDir(dirname(path));
        const list = await s.listing(parent.inode);
        const name = basename(path);
        if (!has(list, name)) continue;
        jobs.push(s.destroy(list[name]));
        delete list[name];
        s.touch(parent.inode, list);
      }
      await Promise.all(jobs);
    });
  }

  /**
   * Moves or copies `paths` into the folder `dest`. A name already taken in
   * `dest` gets a " (2)" style suffix rather than replacing anything.
   */
  transfer(paths, dest, { copy = false } = {}) {
    return this.tx('readwrite', async (s) => {
      const target = await s.resolveDir(dest);
      const destList = await s.listing(target.inode);
      const destParts = splitPath(dest);
      const jobs = [];
      for (const path of paths) {
        const parts = splitPath(path);
        if (!parts.length) throw new FsError('EPERM', 'The root folder cannot be moved.');
        if (destParts.length >= parts.length && parts.every((p, i) => destParts[i] === p)) {
          throw new FsError('EINVAL', `Cannot ${copy ? 'copy' : 'move'} "${basename(path)}" into itself.`);
        }
        const srcParent = await s.resolveDir(dirname(path));
        const srcList = await s.listing(srcParent.inode);
        const name = basename(path);
        if (!has(srcList, name)) throw new FsError('ENOENT', `"${name}" was not found.`);
        if (!copy && srcParent.key === target.key) continue;
        const newName = uniqueName(name, destList);
        if (copy) {
          destList[newName] = ''; // reserve the name while the copy is made
          jobs.push(s.clone(srcList[name]).then((k) => { destList[newName] = k; }));
        } else {
          destList[newName] = srcList[name];
          delete srcList[name];
          s.touch(srcParent.inode, srcList);
        }
      }
      await Promise.all(jobs);
      s.touch(target.inode, destList);
    });
  }

  /**
   * Every file and folder below `paths`, parents before children, as
   * { path, rel, isDir, size, mtime, id }; `rel` is relative to the parent of
   * each path and `id` is the data record for `readData`. One transaction.
   */
  tree(paths) {
    return this.tx('readonly', async (s) => {
      const visit = async (key, path, rel) => {
        const inode = await s.inode(key);
        const self = { path, rel, isDir: isDir(inode), size: inode.size, mtime: inode.mtime, id: inode.id };
        if (!self.isDir) return [self];
        const kids = await Promise.all(Object.entries(await s.listing(inode))
          .map(([n, k]) => visit(k, joinPath(path, n), rel + '/' + n)));
        return [self, ...kids.flat()];
      };
      const roots = await Promise.all(paths.map(async (p) => visit((await s.resolve(p)).key, p, basename(p) || 'root')));
      return roots.flat();
    });
  }
}

export function uniqueName(name, taken) {
  if (!has(taken, name)) return name;
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 2; ; i++) {
    const n = `${stem} (${i})${ext}`;
    if (!has(taken, n)) return n;
  }
}
