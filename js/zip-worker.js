// Computes checksums and ZIP headers off the main thread, so the page stays
// responsive while large folders are zipped. File data arrives and leaves by
// transfer, never copied.
import { ZipWriter, transferList } from './zip.js';

const zip = new ZipWriter();

self.onmessage = ({ data: m }) => {
  try {
    const parts = m.type === 'end' ? zip.end()
      : m.files.flatMap((f) => zip.add(f.name, f.data, f.mtime));
    self.postMessage({ id: m.id, parts, count: zip.count }, transferList(parts));
  } catch (e) {
    self.postMessage({ id: m.id, error: e.message || String(e) });
  }
};
