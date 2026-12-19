import {toGray, segment} from './segment.js';
// Task 5 will also need: regionAt, resolveSeed, setFill, resolveFills.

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
  try {
    const db = await openDb();
    await new Promise((res, rej) => {
      const t = db.transaction('pictures', 'readwrite'); t.objectStore('pictures').put(rec);
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
    mem.delete(rec.id);
  } catch (e) { console.warn('IndexedDB write failed; keeping in memory', e); mem.set(rec.id, rec); }
}
async function dbDel(id) {
  try {
    const db = await openDb();
    await new Promise((res, rej) => {
      const t = db.transaction('pictures', 'readwrite'); t.objectStore('pictures').delete(id);
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
  } catch (e) { console.warn('IndexedDB delete failed', e); }
  mem.delete(id);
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
  impGen++; clearTimeout(impTimer); imp = null;
  current = null; syncRoute();
  const recs = (await dbAll()).sort((a, b) => b.updated - a.updated);
  const grid = $('grid'); grid.textContent = '';
  const nb = document.createElement('button');
  nb.className = 'new-card'; nb.textContent = '+'; lbl(nb, 'New picture');
  nb.onclick = openImport; grid.append(nb);
  for (const rec of recs) {
    const wrap = document.createElement('div'); wrap.className = 'card-wrap';
    const open = document.createElement('button'); open.className = 'card'; lbl(open, 'Open picture');
    const pic = document.createElement('img'); pic.className = 'pic'; pic.alt = '';
    if (rec.thumb) { pic.src = rec.thumb; open.append(pic); }
    else { const ph = document.createElement('div'); ph.className = 'pic'; open.append(ph); }
 open.onclick = () => openPicture(rec);
    const del = document.createElement('button'); del.className = 'del'; del.textContent = '✕';
    lbl(del, 'Delete picture');
    del.onclick = async () => { if (await ask()) { await dbDel(rec.id); showGallery(); } };
    wrap.append(open, del); grid.append(wrap);
  }
  show('gallery');
}
$('importHome').onclick = showGallery;
$('homeBtn').onclick = showGallery;

/* ---------- import ---------- */
const MAX_SIDE = 1600;
const FAIL_MSG = "That site won't share its picture. Right-click (or long-press) the picture, choose Copy Image, then tap Paste.";
let imp = null; // {canvas, w, h, gray, seg, gap}
let impTimer = 0, impGen = 0;
const impLive = g => g === impGen && !$('import').classList.contains('hidden');

async function decode(blob) {
  try { return await createImageBitmap(blob); } catch (e) { /* fall back to <img> (SVG, HEIC on Safari) */ }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image(); img.src = url; await img.decode();
    return img;
  } finally { URL.revokeObjectURL(url); }
}
// Decode, scale to <=1600 longest side, flatten onto white.
async function loadSource(blobOrImage) {
  const img = (blobOrImage instanceof Blob) ? await decode(blobOrImage) : blobOrImage;
  const sw = img.naturalWidth || img.width, sh = img.naturalHeight || img.height;
  if (!sw || !sh) throw new Error('empty image');
  const k = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  const c = canvas.getContext('2d');
  c.fillStyle = '#fff'; c.fillRect(0, 0, w, h);
  c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
  if (k >= 0.5) c.drawImage(img, 0, 0, w, h);
  else { // halve repeatedly so thin lines don't alias
    let src = img, cw = sw, ch = sh;
    while (cw / 2 > w) {
      const nw = Math.ceil(cw / 2), nh = Math.ceil(ch / 2);
      const t = document.createElement('canvas'); t.width = nw; t.height = nh;
      const tc = t.getContext('2d'); tc.fillStyle = '#fff'; tc.fillRect(0, 0, nw, nh);
      tc.imageSmoothingQuality = 'high'; tc.drawImage(src, 0, 0, nw, nh);
      src = t; cw = nw; ch = nh;
    }
    c.drawImage(src, 0, 0, w, h);
  }
  if (img.close) img.close();
  return {canvas, w, h};
}

function buildImport() {
  const b = $('importBody');
  b.textContent = '';
  b.className = 'body import-body';
  b.innerHTML = `
    <div class="imp-pick" id="impPick">
      <button class="big" id="pasteBtn" aria-label="Paste a picture">📋 Paste a picture</button>
      <label class="big alt" id="fileLbl">🖼️ Choose a file<input type="file" id="fileIn" accept="image/*" hidden></label>
      <form class="url-row" id="urlForm">
        <input type="url" id="urlIn" placeholder="https://… picture link" aria-label="Picture link" autocomplete="off">
        <button class="tool" id="urlGo" aria-label="Go">➜</button>
      </form>
      <p class="imp-msg" id="impMsg" role="status"></p>
    </div>
    <div class="imp-prev hidden" id="impPrev">
      <canvas id="impCanvas"></canvas>
      <div class="imp-bar">
        <span class="imp-lab">🔎</span>
        <input type="range" id="gap" min="0" max="6" step="1" value="2" aria-label="Close gaps">
        <span class="imp-count" id="impCount"></span>
        <button class="tool" id="impCancel" aria-label="Cancel">✕</button>
        <button class="tool on" id="impStart" aria-label="Start coloring">✓</button>
      </div>
    </div>`;
  lbl($('pasteBtn'), 'Paste a picture'); lbl($('fileLbl'), 'Choose a file'); lbl($('urlIn'), 'Picture link');
  lbl($('urlGo'), 'Go'); lbl($('gap'), 'Close gaps'); lbl($('impCancel'), 'Cancel'); lbl($('impStart'), 'Start coloring');
  $('pasteBtn').onclick = pasteFromClipboard;
  $('fileIn').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importBlob(f); };
  $('urlForm').onsubmit = e => { e.preventDefault(); importUrl($('urlIn').value.trim()); };
  $('gap').oninput = () => { clearTimeout(impTimer); impTimer = setTimeout(runPreview, 120); };
  $('impCancel').onclick = () => resetImport();
  $('impStart').onclick = startColoring;
}
function openImport() { impGen++; clearTimeout(impTimer); imp = null; buildImport(); show('import'); }
function impMsg(t) { $('impMsg').textContent = t || ''; }
function resetImport() { impGen++; clearTimeout(impTimer); imp = null; $('impPrev').classList.add('hidden'); $('impPick').classList.remove('hidden'); impMsg(''); }

async function pasteFromClipboard() {
  impMsg('');
  try {
    const items = await navigator.clipboard.read();
    for (const it of items) {
      const type = it.types.find(t => t.startsWith('image/'));
      if (type) return importBlob(await it.getType(type));
    }
    impMsg('No picture on the clipboard yet. Copy a picture, then tap Paste.');
  } catch (e) { impMsg('Could not read the clipboard. Copy a picture, then press Ctrl+V (or Cmd+V).'); }
}
document.addEventListener('paste', e => {
  if ($('import').classList.contains('hidden') || !$('impPrev').classList.contains('hidden')) return;
  const f = [...(e.clipboardData ? e.clipboardData.files : [])].find(x => x.type.startsWith('image/'))
    || [...(e.clipboardData ? e.clipboardData.items : [])].filter(i => i.type.startsWith('image/')).map(i => i.getAsFile()).find(Boolean);
  if (f) { e.preventDefault(); importBlob(f); }
});
async function importUrl(url) {
  if (!url) return;
  const g = ++impGen; impMsg('');
  try {
    const r = await fetch(url, {mode: 'cors'});
    if (!r.ok) throw new Error('http ' + r.status);
    const blob = await r.blob();
    if (!blob.type.startsWith('image/')) throw new Error('not an image');
    if (!impLive(g)) return;
    await importBlob(blob, true, g);
  } catch (e) { if (impLive(g)) impMsg(FAIL_MSG); }
}
async function importBlob(blob, fromUrl, gen) {
  const g = gen || ++impGen; impMsg('');
  try {
    const {canvas, w, h} = await loadSource(blob);
    if (!impLive(g)) return;
    const gray = toGray(canvas.getContext('2d', {willReadFrequently: true}).getImageData(0, 0, w, h).data, w, h);
    imp = {canvas, w, h, gray, seg: null};
    $('impPick').classList.add('hidden'); $('impPrev').classList.remove('hidden');
    $('gap').value = 2;
    runPreview();
  } catch (e) { if (impLive(g)) impMsg(fromUrl ? FAIL_MSG : "That file isn't a picture we can open."); }
}

function runPreview() {
  if (!imp) return;
  const {w, h, gray} = imp, gap = +$('gap').value;
  const seg = imp.seg = segment(gray, w, h, {gap}); imp.gap = gap;
  const cv = $('impCanvas'); cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d'), out = ctx.createImageData(w, h), d = out.data;
  const n = seg.count, pal = new Uint32Array(n + 1);
  for (let i = 1; i <= n; i++) { // golden-angle hue, pale (HSL 70% / 85%); packed ABGR (little-endian Uint32)
    const hh = (i * 137.508) % 360, f = k => { const q = (k + hh / 30) % 12; return 0.85 - 0.105 * Math.max(-1, Math.min(q - 3, 9 - q, 1)); };
    pal[i] = (255 << 24) | (Math.round(f(8) * 255) << 16) | (Math.round(f(4) * 255) << 8) | Math.round(f(0) * 255);
  }
  const d32 = new Uint32Array(d.buffer), L = seg.labels;
  for (let i = 0; i < w * h; i++) d32[i] = L[i] ? pal[L[i]] : 0xFF000000;
  ctx.putImageData(out, 0, 0);
  $('impCount').textContent = n;
}

async function startColoring() {
  if (!imp || !imp.seg) return;
  const {canvas, w, h, seg} = imp, gap = imp.gap;
  $('impStart').disabled = true;
  try {
    const source = await new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('toBlob')), 'image/png'));
    // thumb: cleaned line art (lines black, sections white), <=320px JPEG
    const k = Math.min(1, 320 / Math.max(w, h)), tw = Math.max(1, Math.round(w * k)), th = Math.max(1, Math.round(h * k));
    const full = document.createElement('canvas'); full.width = w; full.height = h;
    const fc = full.getContext('2d'), im = fc.createImageData(w, h), d32 = new Uint32Array(im.data.buffer);
    for (let i = 0; i < w * h; i++) d32[i] = seg.labels[i] ? 0xFFFFFFFF : 0xFF000000;
    fc.putImageData(im, 0, 0);
    const tc = document.createElement('canvas'); tc.width = tw; tc.height = th;
    const t = tc.getContext('2d'); t.fillStyle = '#fff'; t.fillRect(0, 0, tw, th);
    t.imageSmoothingQuality = 'high'; t.drawImage(full, 0, 0, tw, th);
    const now = Date.now();
    const rec = {id: uid(), created: now, updated: now, source, gap, fills: [], thumb: tc.toDataURL('image/jpeg', 0.8)};
    await dbPut(rec);
    imp = null;
    openPicture(rec);
  } catch (e) { console.warn(e); impMsg("Couldn't save that picture."); }
  finally { const b = $('impStart'); if (b) b.disabled = false; }
}

/* ---------- editor (Task 5) ---------- */
function openPicture(rec) { // stub until Task 5
  current = rec; show('editor'); syncRoute();
}

/* ---------- start ---------- */
try { navigator.storage && navigator.storage.persist && navigator.storage.persist().catch(() => {}); } catch (e) {}
applyRoute();
