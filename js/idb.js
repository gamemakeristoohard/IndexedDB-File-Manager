// Small promise layer over IndexedDB: listing databases, opening a database with
// a given object store (creating it when missing) and running transactions.

/** Wraps an IDBRequest in a promise. */
export const req = (r) => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

/** Resolves when a transaction commits, rejects when it aborts or fails. */
export const txDone = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onabort = () => reject(tx.error || new DOMException('Transaction aborted', 'AbortError'));
  tx.onerror = () => reject(tx.error);
});

export const hasDatabaseList = typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function';

/** Every database of this origin, with its object stores. */
export async function listDatabases() {
  if (!hasDatabaseList) return [];
  const dbs = (await indexedDB.databases()).filter((d) => d.name);
  const out = await Promise.all(dbs.map(async ({ name, version }) => {
    let stores = [];
    try {
      const db = await openRaw(name);
      stores = [...db.objectStoreNames];
      db.close();
    } catch { /* blocked or unreadable: list it without stores */ }
    return { name, version, stores };
  }));
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether a database exists, without opening (and so creating) it. */
export async function databaseExists(name) {
  if (!hasDatabaseList) return true;
  return (await indexedDB.databases()).some((d) => d.name === name);
}

/**
 * Opens a database. With `mustExist`, a database that does not exist yet is
 * not created (its creation is aborted); this rejects with code 'ENOENT'.
 */
function openRaw(name, version, upgrade, { mustExist = false } = {}) {
  return new Promise((resolve, reject) => {
    let missing = false;
    const r = version ? indexedDB.open(name, version) : indexedDB.open(name);
    r.onupgradeneeded = (ev) => {
      if (mustExist && ev.oldVersion === 0) { missing = true; r.transaction.abort(); return; }
      if (upgrade) upgrade(r.result, r.transaction);
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = (ev) => {
      ev.preventDefault();
      if (missing) reject(Object.assign(new Error(`There is no database "${name}".`), { code: 'ENOENT' }));
      else reject(r.error);
    };
    r.onblocked = () => reject(new Error(
      `"${name}" is open in another tab or app. Close it there and try again.`));
  });
}

/**
 * Opens `dbName`, adding the object store `storeName` with a version upgrade if
 * it does not exist and `create` is set. The connection closes itself whenever
 * another page asks for a version change, so this tool never blocks a game.
 */
export async function openStore(dbName, storeName, { create = false, onClose } = {}) {
  // A new database gets its store at version 1, which is what BrowserFS opens
  // (indexedDB.open(name, 1)); a later version would make BrowserFS fail.
  let db = create && !(await databaseExists(dbName))
    ? await openRaw(dbName, 1, (d) => d.createObjectStore(storeName))
    : await openRaw(dbName, undefined, null, { mustExist: !create });
  if (!db.objectStoreNames.contains(storeName)) {
    if (!create) { db.close(); throw new Error(`Database "${dbName}" has no store "${storeName}".`); }
    const v = db.version + 1;
    db.close();
    db = await openRaw(dbName, v, (d) => {
      if (!d.objectStoreNames.contains(storeName)) d.createObjectStore(storeName);
    });
  }
  db.onversionchange = () => { db.close(); onClose && onClose(); };
  db.onclose = () => onClose && onClose();
  return db;
}

export async function deleteObjectStore(dbName, storeName) {
  const db = await openRaw(dbName);
  const v = db.version + 1;
  db.close();
  (await openRaw(dbName, v, (d) => d.deleteObjectStore(storeName))).close();
}

export function deleteDatabase(name) {
  return new Promise((resolve, reject) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error(`"${name}" is still open in another tab or app.`));
  });
}

/**
 * Runs `fn(store)` inside one transaction and resolves with its result once the
 * transaction commits. If `fn` throws, the transaction is aborted, so a failed
 * operation leaves nothing half-written. `fn` may only await IDB requests.
 */
export async function run(db, storeName, mode, fn) {
  // Relaxed durability lets the browser commit without waiting for the disk to
  // flush (several times faster for writes). Data survives a crash of the page
  // or browser; only an OS crash or power cut in the same instant can lose it.
  const tx = db.transaction(storeName, mode, mode === 'readwrite' ? { durability: 'relaxed' } : undefined);
  const done = txDone(tx);
  let result;
  try {
    result = await fn(tx.objectStore(storeName));
  } catch (e) {
    try { tx.abort(); } catch { /* already finished */ }
    done.catch(() => {});
    throw e;
  }
  await done;
  return result;
}
