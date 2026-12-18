// Persistence: IndexedDB autosave of projects (assets stored separately so autosave stays fast),
// a reusable asset library, and project files (.puppet.json) for backup/sharing.
const DB_NAME = 'no-strings-on-me';
const DB_VER = 1;
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('projects')) d.createObjectStore('projects', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('assets')) d.createObjectStore('assets', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('library')) d.createObjectStore('library', { keyPath: 'id' });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  return dbp;
}

function tx(store, mode, fn) {
  return db().then(
    (d) =>
      new Promise((res, rej) => {
        const t = d.transaction(store, mode);
        const s = t.objectStore(store);
        let out;
        Promise.resolve(fn(s)).then((v) => { out = v; });
        t.oncomplete = () => res(out);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error);
      }),
  );
}

const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

const savedAssets = new Set(); // asset ids already written this session

export async function saveProject(project, thumb) {
  const { assets, ...rest } = project;
  const assetIds = Object.keys(assets || {});
  const fresh = assetIds.filter((id) => !savedAssets.has(id));
  if (fresh.length) {
    await tx('assets', 'readwrite', (s) => {
      for (const id of fresh) s.put({ id, ...assets[id] });
    });
    fresh.forEach((id) => savedAssets.add(id));
  }
  await tx('projects', 'readwrite', (s) => {
    s.put({
      id: project.id,
      name: project.name,
      updated: Date.now(),
      thumb: thumb || null,
      assetIds,
      data: JSON.stringify(rest),
    });
  });
  try { localStorage.setItem('nsom-last-project', project.id); } catch (e) { /* private mode */ }
}

export async function loadProject(id) {
  const rec = await tx('projects', 'readonly', (s) => req(s.get(id)));
  if (!rec) return null;
  const project = JSON.parse(rec.data);
  project.assets = {};
  const ids = rec.assetIds || [];
  const found = await tx('assets', 'readonly', (s) => Promise.all(ids.map((aid) => req(s.get(aid)))));
  (found || []).forEach((a) => {
    if (!a) return;
    const { id, ...data } = a;
    project.assets[id] = data;
    savedAssets.add(id);
  });
  return project;
}

export async function listProjects() {
  const all = await tx('projects', 'readonly', (s) => req(s.getAll()));
  return (all || [])
    .map(({ id, name, updated, thumb }) => ({ id, name, updated, thumb }))
    .sort((a, b) => b.updated - a.updated);
}

export async function deleteProject(id) {
  const rec = await tx('projects', 'readonly', (s) => req(s.get(id)));
  await tx('projects', 'readwrite', (s) => s.delete(id));
  if (rec && rec.assetIds) {
    // keep assets that other projects still use
    const others = await tx('projects', 'readonly', (s) => req(s.getAll()));
    const used = new Set();
    for (const p of others || []) (p.assetIds || []).forEach((a) => used.add(a));
    await tx('assets', 'readwrite', (s) => {
      for (const aid of rec.assetIds) if (!used.has(aid)) { s.delete(aid); savedAssets.delete(aid); }
    });
  }
}

export function lastProjectId() {
  try { return localStorage.getItem('nsom-last-project'); } catch (e) { return null; }
}

// ---------------- library ----------------
export async function saveLibraryItem(item) {
  await tx('library', 'readwrite', (s) => s.put(item));
}
export async function listLibrary() {
  const all = await tx('library', 'readonly', (s) => req(s.getAll()));
  return (all || []).sort((a, b) => (b.created || 0) - (a.created || 0));
}
export async function deleteLibraryItem(id) {
  await tx('library', 'readwrite', (s) => s.delete(id));
}

// ---------------- files ----------------
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 4000);
}

export async function shareOrDownload(blob, filename, title) {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: title || filename });
      return 'shared';
    } catch (e) {
      if (e && e.name === 'AbortError') return 'cancelled';
    }
  }
  downloadBlob(blob, filename);
  return 'downloaded';
}

export const safeName = (s) => (s || 'cartoon').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'cartoon';

export function readFileAsText(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsText(file);
  });
}

export function readFileAsDataURL(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsDataURL(file);
  });
}

export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) await navigator.storage.persist();
  } catch (e) { /* ignore */ }
}
