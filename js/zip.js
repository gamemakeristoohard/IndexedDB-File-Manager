// Streaming ZIP writer (stored, no compression) with UTF-8 names and ZIP64 for
// archives over 4 GB or 65,535 entries. It never holds the archive itself: each
// add() returns the bytes to append, so they can go to a Blob or straight to a
// file on disk. Runs in the zip worker (zip-worker.js) or on the main thread.

// Slicing-by-8 tables: CRC_T[k*256 + b] advances the CRC over 8 bytes at a time.
const CRC_T = (() => {
  const t = new Int32Array(256 * 8);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  for (let n = 0; n < 256; n++) {
    let c = t[n];
    for (let k = 1; k < 8; k++) { c = t[c & 0xFF] ^ (c >>> 8); t[k * 256 + n] = c; }
  }
  return t;
})();

export function crc32(u8) {
  const t = CRC_T;
  let c = -1, i = 0;
  const n = u8.length, end8 = n - (n & 7);
  for (; i < end8; i += 8) {
    const a = (u8[i] | (u8[i + 1] << 8) | (u8[i + 2] << 16) | (u8[i + 3] << 24)) ^ c;
    c = t[1792 + (a & 0xFF)] ^ t[1536 + ((a >>> 8) & 0xFF)] ^ t[1280 + ((a >>> 16) & 0xFF)] ^ t[1024 + (a >>> 24)]
      ^ t[768 + u8[i + 4]] ^ t[512 + u8[i + 5]] ^ t[256 + u8[i + 6]] ^ t[u8[i + 7]];
  }
  for (; i < n; i++) c = t[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function dosTime(ms) {
  const d = new Date(ms || Date.now());
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

const U32 = 0xFFFFFFFF;
const enc = new TextEncoder();

export class ZipWriter {
  constructor() { this.central = []; this.offset = 0; this.count = 0; }

  /**
   * Adds a file (`data` a Uint8Array) or, with `data` null, a folder.
   * Returns the parts to append to the archive, in order.
   */
  add(name, data, mtime) {
    if (data == null) return this.addEntry(name.endsWith('/') ? name : name + '/', 0, 0, mtime, true);
    return [...this.addEntry(name, data.length, crc32(data), mtime, false), data];
  }

  /** Header parts for an entry whose `size` bytes the caller appends next. */
  addEntry(name, size, crc, mtime, isDir = false) {
    if (size >= U32) throw new Error('Files of 4 GB or more cannot be zipped.');
    const nameBytes = enc.encode(name);
    const { time, date } = dosTime(mtime);
    const offset = this.offset;

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, nameBytes.length, true);

    // Past 4 GB the offset moves into a ZIP64 extra field.
    const big = offset >= U32;
    const cd = new DataView(new ArrayBuffer(46 + nameBytes.length + (big ? 12 : 0)));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, big ? 45 : 20, true);
    cd.setUint16(6, big ? 45 : 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(12, time, true);
    cd.setUint16(14, date, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, size, true);
    cd.setUint32(24, size, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint16(30, big ? 12 : 0, true);
    cd.setUint32(38, isDir ? 0x10 : 0, true);
    cd.setUint32(42, big ? U32 : offset, true);
    new Uint8Array(cd.buffer, 46).set(nameBytes);
    if (big) {
      const x = 46 + nameBytes.length;
      cd.setUint16(x, 0x0001, true);
      cd.setUint16(x + 2, 8, true);
      cd.setBigUint64(x + 4, BigInt(offset), true);
    }
    this.central.push(cd.buffer);

    this.offset += 30 + nameBytes.length + size;
    this.count++;
    return [local.buffer, nameBytes];
  }

  /** The central directory and end records: the last parts of the archive. */
  end() {
    const cdOffset = this.offset;
    const cdSize = this.central.reduce((s, p) => s + p.byteLength, 0);
    const parts = [...this.central];
    const zip64 = this.count >= 0xFFFF || cdOffset >= U32 || cdSize >= U32;
    if (zip64) {
      const rec = new DataView(new ArrayBuffer(56 + 20));
      rec.setUint32(0, 0x06064b50, true);
      rec.setBigUint64(4, 44n, true);
      rec.setUint16(12, 45, true);
      rec.setUint16(14, 45, true);
      rec.setBigUint64(24, BigInt(this.count), true);
      rec.setBigUint64(32, BigInt(this.count), true);
      rec.setBigUint64(40, BigInt(cdSize), true);
      rec.setBigUint64(48, BigInt(cdOffset), true);
      rec.setUint32(56, 0x07064b50, true); // locator
      rec.setBigUint64(64, BigInt(cdOffset + cdSize), true);
      rec.setUint32(72, 1, true);
      parts.push(rec.buffer);
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, Math.min(this.count, 0xFFFF), true);
    end.setUint16(10, Math.min(this.count, 0xFFFF), true);
    end.setUint32(12, Math.min(cdSize, U32), true);
    end.setUint32(16, Math.min(cdOffset, U32), true);
    parts.push(end.buffer);
    this.central = [];
    return parts;
  }
}

/**
 * Builds a ZIP off the main thread. `add(files)` takes [{ name, data, mtime }]
 * (data null for a folder), hands the data to a worker without copying, and
 * resolves with the archive parts to append. Falls back to the main thread
 * where module workers are unavailable.
 */
export function zipBuilder() {
  let worker = null;
  try { worker = new Worker(new URL('./zip-worker.js', import.meta.url), { type: 'module' }); } catch { /* fallback below */ }
  if (!worker) {
    const z = new ZipWriter();
    return {
      inWorker: false,
      add: async (files) => files.flatMap((f) => z.add(f.name, f.data, f.mtime)),
      end: async () => z.end(),
      get count() { return z.count; },
      close() {},
    };
  }
  let seq = 0, count = 0, failed = null;
  const pending = new Map();
  worker.onmessage = ({ data: m }) => {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error));
    else { count = m.count; p.resolve(m.parts); }
  };
  worker.onerror = (ev) => {
    ev.preventDefault();
    failed = new Error(ev.message || 'The ZIP worker failed.');
    for (const p of pending.values()) p.reject(failed);
    pending.clear();
  };
  const call = (msg, transfer = []) => {
    if (failed) return Promise.reject(failed);
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...msg, id }, transfer);
    });
  };
  return {
    inWorker: true,
    add: (files) => call({ type: 'add', files }, transferList(files.map((f) => f.data))),
    end: () => call({ type: 'end' }),
    get count() { return count; },
    close() { worker.terminate(); },
  };
}

/** The distinct ArrayBuffers behind `views`, for postMessage's transfer list. */
export function transferList(views) {
  const set = new Set();
  for (const v of views) {
    if (!v) continue;
    const b = v instanceof ArrayBuffer ? v : v.buffer;
    if (b instanceof ArrayBuffer && b.byteLength) set.add(b);
  }
  return [...set];
}
