// Minimal ZIP writer (stored, no compression) with UTF-8 names. Builds a Blob
// from parts so file data is never copied into one big buffer.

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

export class ZipWriter {
  constructor() { this.parts = []; this.central = []; this.offset = 0; this.count = 0; }

  /** Adds a file (`data` is a Uint8Array) or, with `data` null, a folder. */
  add(name, data, mtime) {
    const isDir = data == null;
    if (isDir && !name.endsWith('/')) name += '/';
    const bytes = isDir ? new Uint8Array(0) : data;
    if (this.offset + bytes.length > 0xFFFFFFFF) throw new Error('The ZIP would be over 4 GB.');
    if (this.count >= 0xFFFF) throw new Error('A ZIP can hold at most 65535 entries.');
    const nameBytes = new TextEncoder().encode(name);
    const crc = isDir ? 0 : crc32(bytes);
    const { time, date } = dosTime(mtime);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, bytes.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, nameBytes.length, true);
    this.parts.push(local.buffer, nameBytes, bytes);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(12, time, true);
    cd.setUint16(14, date, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, bytes.length, true);
    cd.setUint32(24, bytes.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint32(38, isDir ? 0x10 : 0, true);
    cd.setUint32(42, this.offset, true);
    this.central.push(cd.buffer, nameBytes);

    this.offset += 30 + nameBytes.length + bytes.length;
    this.count++;
  }

  toBlob() {
    const size = this.central.reduce((s, p) => s + p.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.count, true);
    end.setUint16(10, this.count, true);
    end.setUint32(12, size, true);
    end.setUint32(16, this.offset, true);
    return new Blob([...this.parts, ...this.central, end.buffer], { type: 'application/zip' });
  }
}
