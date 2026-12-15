// Browses any object store as a list of keys and values, for stores that are
// not BrowserFS volumes (game saves, caches, settings written by other code).

import { req, run } from './idb.js';

export function describeKey(key) {
  if (typeof key === 'string') return key;
  if (typeof key === 'number') return String(key);
  if (key instanceof Date) return key.toISOString();
  if (Array.isArray(key)) return '[' + key.map(describeKey).join(', ') + ']';
  if (key instanceof ArrayBuffer || ArrayBuffer.isView(key)) return `<binary ${key.byteLength} B>`;
  return String(key);
}

export function describeValue(v) {
  if (v === null || v === undefined) return { type: String(v), size: 0 };
  if (v instanceof Blob) return { type: v.type || 'Blob', size: v.size };
  if (v instanceof ArrayBuffer) return { type: 'ArrayBuffer', size: v.byteLength };
  if (ArrayBuffer.isView(v)) return { type: v.constructor.name, size: v.byteLength };
  if (typeof v === 'string') return { type: 'string', size: new Blob([v]).size };
  if (typeof v !== 'object') return { type: typeof v, size: String(v).length };
  return { type: Array.isArray(v) ? 'array' : (v.constructor && v.constructor.name) || 'object', size: null };
}

/** JSON that also shows binary data, Maps, Sets and Dates readably. */
export function toJSON(v) {
  const seen = new WeakSet();
  return JSON.stringify(v, function (k, x) {
    const raw = this[k];
    if (raw instanceof Date) return { $date: raw.toISOString() };
    if (x instanceof ArrayBuffer || ArrayBuffer.isView(x)) return { $binary: x.byteLength };
    if (x instanceof Blob) return { $blob: x.size, type: x.type };
    if (x instanceof Map) return { $map: [...x] };
    if (x instanceof Set) return { $set: [...x] };
    if (typeof x === 'bigint') return x.toString();
    if (x && typeof x === 'object') { if (seen.has(x)) return '[circular]'; seen.add(x); }
    return x;
  }, 2);
}

/** A value as a Blob for download or preview. */
export function valueToBlob(v) {
  if (v instanceof Blob) return v;
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return new Blob([v], { type: 'application/octet-stream' });
  if (typeof v === 'string') return new Blob([v], { type: 'text/plain' });
  return new Blob([toJSON(v)], { type: 'application/json' });
}

export class RawStore {
  constructor(db, storeName) { this.db = db; this.storeName = storeName; }

  tx(mode, fn) { return run(this.db, this.storeName, mode, fn); }

  info() {
    return this.tx('readonly', async (st) => ({
      keyPath: st.keyPath, autoIncrement: st.autoIncrement, indexes: [...st.indexNames], count: await req(st.count()),
    }));
  }

  /**
   * Keys with a short description of each value. Values are not kept. Reads
   * pages of 500 with getAll/getAllKeys, far faster than a cursor that
   * returns to the event loop once per record.
   */
  list() {
    return this.tx('readonly', async (st) => {
      const out = [];
      let range = null;
      for (;;) {
        const [keys, values] = await Promise.all([req(st.getAllKeys(range, 500)), req(st.getAll(range, 500))]);
        keys.forEach((key, i) => {
          const { type, size } = describeValue(values[i]);
          out.push({ key, name: describeKey(key), type, size });
        });
        if (keys.length < 500) return out;
        range = IDBKeyRange.lowerBound(keys[keys.length - 1], true);
      }
    });
  }

  get(key) { return this.tx('readonly', (st) => req(st.get(key))); }

  remove(keys) { return this.tx('readwrite', (st) => Promise.all(keys.map((k) => req(st.delete(k))))); }

  clear() { return this.tx('readwrite', (st) => req(st.clear())); }

  /** Stores bytes under `key` (stores with out-of-line keys only). */
  put(key, value) {
    return this.tx('readwrite', (st) => {
      if (st.keyPath !== null) throw new Error('This store takes its keys from its values, so files cannot be added to it.');
      return req(st.autoIncrement && key == null ? st.add(value) : st.put(value, key));
    });
  }

  /** Renames a key: copies the value to `to`, then deletes `from`. */
  rename(from, to) {
    return this.tx('readwrite', async (st) => {
      if (st.keyPath !== null) throw new Error('Keys in this store come from the values and cannot be renamed.');
      if ((await req(st.count(to))) > 0) throw new Error(`The key "${describeKey(to)}" already exists.`);
      const v = await req(st.get(from));
      await req(st.put(v, to));
      await req(st.delete(from));
    });
  }
}
