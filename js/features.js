// Checks which optional browser features are available, so the page can tell
// players what will not work in their browser and what to do instead.

function moduleWorkers() {
  let ok = false;
  try {
    const url = URL.createObjectURL(new Blob([''], { type: 'text/javascript' }));
    new Worker(url, { get type() { ok = true; return 'module'; } }).terminate();
    URL.revokeObjectURL(url);
  } catch { /* unsupported */ }
  return ok;
}

/**
 * Every optional feature: `ok` says whether this browser has it, `missing`
 * what the player loses without it and what to do instead.
 */
export function checkFeatures() {
  const input = document.createElement('input');
  return [
    {
      id: 'databases',
      name: 'Listing databases',
      ok: typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function',
      missing: 'The sidebar cannot list this site\'s databases. Type a database and store name in the form under the list to open one.',
    },
    {
      id: 'offline',
      name: 'Offline use',
      ok: 'serviceWorker' in navigator && window.isSecureContext,
      missing: 'The page cannot be kept on this device, so it needs a connection to open and loads from the network each time.',
    },
    {
      id: 'disk',
      name: 'Saving large ZIPs straight to disk',
      ok: typeof window.showSaveFilePicker === 'function',
      missing: 'Large ZIP downloads are built in memory first, so very large ones (several GB) may fail. Download big folders in parts.',
    },
    {
      id: 'worker',
      name: 'Building ZIPs in the background',
      ok: typeof Worker === 'function' && moduleWorkers(),
      missing: 'ZIPs are built on the page itself, so it may pause briefly while zipping large folders.',
    },
    {
      id: 'folders',
      name: 'Uploading folders',
      ok: 'webkitdirectory' in input && typeof DataTransferItem !== 'undefined' && 'webkitGetAsEntry' in DataTransferItem.prototype,
      missing: 'Whole folders cannot be uploaded. Upload the files inside them instead, after creating the folders here.',
    },
    {
      id: 'persist',
      name: 'Persistent storage',
      ok: !!(navigator.storage && navigator.storage.persist),
      missing: 'The page cannot ask the browser to keep saves when disk space runs low. Back up important saves as ZIPs.',
    },
  ];
}

const KEY = 'idbfm:features-seen';

/** Missing features not yet acknowledged by the player (empty if none). */
export function unseenMissing(features) {
  const missing = features.filter((f) => !f.ok).map((f) => f.id);
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem(KEY)) || []; } catch { /* ignore */ }
  return missing.some((id) => !seen.includes(id)) ? missing : [];
}

export function markSeen(features) {
  localStorage.setItem(KEY, JSON.stringify(features.filter((f) => !f.ok).map((f) => f.id)));
}
