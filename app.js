// Task 4/5 will import what they need from segment.js (toGray, otsu, segment, regionAt, resolveSeed, setFill, resolveFills).
import './segment.js';

const $ = id => document.getElementById(id);
const SCREENS = ['gallery', 'import', 'editor'];

let current = null; // the picture record being edited: {id, created, updated, source: Blob, gap, fills: [{x,y,color}], thumb: dataURL}

/* ---------- storage (IndexedDB, with in-memory fallback) ---------- */
let dbp = null; const mem = new Map();
function openDb() {
  if (!dbp) dbp = new Promise((res, rej) => {
    try {
      const r = indexedDB.open('coloring', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('pictures', {keyPath: 'id'});
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    } catch (e) { rej(e); }
  });
  return dbp;
}
async function dbAll() {
  try {
    const db = await openDb();
    return await new Promise((res, rej) => {
      const r = db.transaction('pictures').objectStore('pictures').getAll();
      r.onsuccess = () => res(r.result || []); r.onerror = () => rej(r.error);
    });
  } catch (e) { return [...mem.values()]; }
}
async function dbPut(rec) {
  mem.set(rec.id, rec); // stored as-is (Blobs must not be JSON-cloned)
  try {
    const db = await openDb();
    await new Promise((res, rej) => {
      const t = db.transaction('pictures', 'readwrite'); t.objectStore('pictures').put(rec);
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
  } catch (e) {}
}
async function dbDel(id) {
  mem.delete(id);
  try {
    const db = await openDb();
    await new Promise((res, rej) => {
      const t = db.transaction('pictures', 'readwrite'); t.objectStore('pictures').delete(id);
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
  } catch (e) {}
}

/* ---------- helpers ---------- */
function lbl(el, text) { el.setAttribute('aria-label', text); el.title = text; }
document.querySelectorAll('button[aria-label]').forEach(b => { b.title = b.getAttribute('aria-label'); });
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
document.addEventListener('gesturestart', e => e.preventDefault());

function show(name) {
  for (const s of SCREENS) $(s).classList.toggle('hidden', s !== name);
}
function ask() {
  return new Promise(res => {
    const o = $('ask'); o.classList.remove('hidden');
    const done = v => { o.classList.add('hidden'); $('askYes').onclick = $('askNo').onclick = null; res(v); };
    $('askYes').onclick = () => done(true);
    $('askNo').onclick = () => done(false);
  });
}

/* ---------- URL routing (reflects current picture; no history stack) ---------- */
function parseRoute() {
  const m = location.hash.match(/^#\/p\/([^/]+)$/);
  return m ? {id: m[1]} : null;
}
function syncRoute() {
  const h = current ? `#/p/${current.id}` : '';
  if (location.hash !== h) history.replaceState(null, '', h || location.pathname + location.search);
}
async function applyRoute() {
  const r = parseRoute();
  if (!r) return showGallery();
  const rec = (await dbAll()).find(x => x.id === r.id);
  if (!rec) return showGallery();
  openPicture(rec);
}
window.addEventListener('popstate', applyRoute);

/* ---------- gallery ---------- */
async function showGallery() {
  current = null; syncRoute();
  const recs = (await dbAll()).sort((a, b) => b.updated - a.updated);
  const grid = $('grid'); grid.textContent = '';
  const nb = document.createElement('button');
  nb.className = 'new-card'; nb.textContent = '+'; lbl(nb, 'New picture');
  nb.onclick = () => show('import'); grid.append(nb);
  for (const rec of recs) {
    const wrap = document.createElement('div'); wrap.className = 'card-wrap';
    const open = document.createElement('button'); open.className = 'card'; lbl(open, 'Open picture');
    const pic = document.createElement('img'); pic.className = 'pic'; pic.alt = '';
    pic.src = rec.thumb || '';
    open.append(pic); open.onclick = () => openPicture(rec);
    const del = document.createElement('button'); del.className = 'del'; del.textContent = '✕';
    lbl(del, 'Delete picture');
    del.onclick = async () => { if (await ask()) { await dbDel(rec.id); showGallery(); } };
    wrap.append(open, del); grid.append(wrap);
  }
  show('gallery');
}
$('importHome').onclick = showGallery;
$('homeBtn').onclick = showGallery;

/* ---------- import (Task 4) ---------- */

/* ---------- editor (Task 5) ---------- */
function openPicture(rec) { // stub until Task 5
  current = rec; show('editor'); syncRoute();
}

/* ---------- start ---------- */
try { navigator.storage && navigator.storage.persist && navigator.storage.persist().catch(() => {}); } catch (e) {}
applyRoute();

export {dbAll, dbPut, dbDel, show, ask, showGallery, openPicture, applyRoute, lbl, uid};
