import {toGray, segment, lineLevels, regionAt, setFill, resolveFills} from './segment.js';
import {clampView, zoomAt} from './zoom.js';
import {searchImages, lineArtScore} from './search.js';

const $ = id => document.getElementById(id);
const SCREENS = ['gallery', 'import', 'editor'];

let current = null; // the picture record being edited: {id, created, updated, source: Blob, gap, fills: [{x,y,color}], thumb: dataURL}

/* ---------- storage (IndexedDB, with in-memory fallback) ---------- */
let dbp = null, dbConn = null; const mem = new Map();
function dropDb() { dbp = null; dbConn = null; }
function openDb() {
  if (!dbp) {
    const p = dbp = new Promise((res, rej) => {
      try {
        const r = indexedDB.open('coloring', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('pictures', {keyPath: 'id'});
        r.onsuccess = () => {
          const db = r.result; dbConn = db;
          db.onclose = db.onversionchange = () => { if (dbConn === db) dropDb(); }; // iPadOS kills idle connections
          res(db);
        };
        r.onerror = () => rej(r.error);
        r.onblocked = () => rej(new Error('blocked'));
      } catch (e) { rej(e); }
    });
    p.catch(() => { if (dbp === p) dropDb(); });
  }
  return dbp;
}
// One transaction; settles on complete, error OR abort (quota failures only fire abort).
function tx(db, mode, fn, commit) {
  return new Promise((res, rej) => {
    let t, out;
    try { t = db.transaction('pictures', mode); out = fn(t.objectStore('pictures')); }
    catch (e) { rej(e); try { t && t.abort(); } catch (e2) {} return; }
    t.oncomplete = () => res(out && out.result);
    t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('aborted'));
    if (commit && t.commit) try { t.commit(); } catch (e) {}
  });
}
async function withDb(mode, fn, commit) { // retry once on a fresh connection
  try { return await tx(await openDb(), mode, fn, commit); }
  catch (e) { dropDb(); return await tx(await openDb(), mode, fn, commit); }
}
async function dbAll() {
  let rows = [];
  try { rows = (await withDb('readonly', s => s.getAll())) || []; } catch (e) { console.warn('IndexedDB read failed', e); }
  const byId = new Map(rows.map(r => [r.id, r]));
  for (const [id, r] of mem) byId.set(id, r); // unsaved records win
  return [...byId.values()];
}
// Resolves true if stored, false if kept only in memory. `fast` writes synchronously on the open
// connection (for pagehide, where awaiting anything may be too late).
function dbPut(rec, fast) {
  const fail = e => { console.warn('IndexedDB write failed; keeping in memory', e); mem.set(rec.id, rec); return false; };
  const ok = () => { mem.delete(rec.id); return true; };
  if (fast && dbConn) return tx(dbConn, 'readwrite', s => s.put(rec), true).then(ok, e => { dropDb(); return fail(e); });
  return withDb('readwrite', s => s.put(rec), fast).then(ok, fail);
}
async function dbDel(id) {
  mem.delete(id);
  try { await withDb('readwrite', s => s.delete(id)); } catch (e) { console.warn('IndexedDB delete failed', e); }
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
  const g = ++edGen;
  await leaveEditor(false);
  const r = parseRoute();
  if (!r) return showGallery();
  const rec = (await dbAll()).find(x => x.id === r.id);
  if (g !== edGen) return;
  if (!rec) return showGallery();
  openPicture(rec);
}
window.addEventListener('popstate', applyRoute);

/* ---------- gallery ---------- */
async function showGallery() {
  await leaveEditor();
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
// SVGs may carry only a viewBox (Chromium rasterizes those at 300x150, Safari gives 0x0): pin an explicit
// 1600px-longest-side size from width/height/viewBox before decoding.
async function sizeSvg(blob) {
  try {
    const doc = new DOMParser().parseFromString(await blob.text(), 'image/svg+xml'), root = doc.documentElement;
    if (!root || root.localName !== 'svg' || doc.querySelector('parsererror')) return blob;
    const num = v => { const m = /^\s*([\d.]+)\s*(px)?\s*$/.exec(v || ''); return m ? +m[1] : 0; };
    let vw = 0, vh = 0;
    const vb = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) { vw = vb[2]; vh = vb[3]; }
    else { vw = num(root.getAttribute('width')); vh = num(root.getAttribute('height')); }
    if (!(vw > 0 && vh > 0)) { vw = 1600; vh = 1200; }
    const k = MAX_SIDE / Math.max(vw, vh);
    root.setAttribute('width', Math.round(vw * k)); root.setAttribute('height', Math.round(vh * k));
    if (!root.hasAttribute('viewBox')) root.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
    return new Blob([new XMLSerializer().serializeToString(root)], {type: 'image/svg+xml'});
  } catch (e) { return blob; }
}
async function loadSource(blobOrImage, {upscale = false} = {}) {
  const isBlob = blobOrImage instanceof Blob;
  const img = isBlob ? await decode(blobOrImage.type === 'image/svg+xml' ? await sizeSvg(blobOrImage) : blobOrImage) : blobOrImage;
  const sw = img.naturalWidth || img.width, sh = img.naturalHeight || img.height;
  if (!sw || !sh) throw new Error('empty image');
  // small web images are enlarged on import so little boxes get enough pixels to stay sections;
  // saved sources reopen at their stored size so fill seeds keep lining up
  const k = upscale ? MAX_SIDE / Math.max(sw, sh) : Math.min(1, MAX_SIDE / Math.max(sw, sh));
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
      <form class="url-row search-row" id="searchForm" role="search">
        <input type="search" id="searchIn" placeholder="Find a picture: cat, truck…" aria-label="Find a picture" autocomplete="off" enterkeyhint="search">
        <button class="tool on" id="searchGo" aria-label="Search">🔍</button>
      </form>
      <p class="imp-msg" id="searchMsg" role="status"></p>
      <div class="results hidden" id="results"></div>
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
  lbl($('searchIn'), 'Find a picture'); lbl($('searchGo'), 'Search');
  $('searchForm').onsubmit = e => { e.preventDefault(); runSearch($('searchIn').value); };
  $('pasteBtn').onclick = pasteFromClipboard;
  $('fileIn').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importBlob(f); };
  $('urlForm').onsubmit = e => { e.preventDefault(); importUrl($('urlIn').value.trim()); };
  $('gap').oninput = () => { clearTimeout(impTimer); impTimer = setTimeout(runPreview, 120); };
  $('impCancel').onclick = () => resetImport();
  $('impStart').onclick = startColoring;
}
function openImport() { impGen++; searchGen++; clearTimeout(impTimer); imp = null; buildImport(); show('import'); }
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
async function fetchImage(url) {
  const r = await fetch(url, {mode: 'cors'});
  if (!r.ok) throw new Error('http ' + r.status);
  const blob = await r.blob();
  if (/^text\/html|^application\/(xhtml|json)/.test(blob.type)) throw new Error('not an image'); // anything else: try to decode
  return blob;
}
// alt: a smaller copy to fall back on (search results)
async function importUrl(url, alt) {
  if (!url) return;
  const g = ++impGen; impMsg('');
  for (const u of [url, alt]) {
    if (!u) continue;
    let blob;
    try { blob = await fetchImage(u); } catch (e) { continue; }
    if (!impLive(g)) return;
    return importBlob(blob, true, g);
  }
  if (impLive(g)) impMsg(FAIL_MSG);
}

/* picture search */
const SEARCH_WAIT = 6000, MEH = 0.6; // ms to wait for thumbnails; below MEH looks like a photo, not line art
let searchGen = 0;
const searchLive = g => g === searchGen && !$('import').classList.contains('hidden');
function searchMsg(t) { $('searchMsg').textContent = t || ''; }
function scoreImg(img) {
  try {
    const k = 64 / Math.max(img.naturalWidth, img.naturalHeight, 1), w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', {willReadFrequently: true}); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
    return lineArtScore(x.getImageData(0, 0, w, h).data);
  } catch (e) { return MEH; } // unreadable (no CORS): keep it, unranked
}
function loadThumb(r) {
  return new Promise(res => {
    const img = new Image(); img.crossOrigin = 'anonymous'; img.alt = r.title;
    img.onload = () => res({r, img, score: scoreImg(img)});
    img.onerror = () => { if (img.src !== r.full) img.src = r.full; else res(null); }; // no thumbnail (e.g. tiny original): try the picture itself
    img.src = r.thumb;
  });
}
async function runSearch(term) {
  term = term.trim(); if (!term) return;
  const g = ++searchGen, box = $('results');
  box.textContent = ''; box.classList.add('hidden'); searchMsg('Looking…'); $('searchIn').blur();
  let list;
  try { list = await searchImages(term); } catch (e) { if (searchLive(g)) searchMsg("Can't search right now. Check the internet."); return; }
  if (!searchLive(g)) return;
  const done = []; // thumbnails that arrive after the wait are dropped
  const all = list.map((r, i) => loadThumb(r).then(v => { done[i] = v; }));
  await Promise.race([Promise.all(all), new Promise(res => setTimeout(res, SEARCH_WAIT))]);
  if (!searchLive(g)) return;
  const shown = done.filter(Boolean).sort((a, b) => (b.score >= MEH) - (a.score >= MEH)); // line art first; stable sort keeps search relevance within each tier
  if (!shown.length) return searchMsg('No pictures found. Try another word.');
  searchMsg('');
  for (const {r, img, score} of shown) {
    const b = document.createElement('button'); b.className = 'result' + (score < MEH ? ' meh' : '');
    lbl(b, r.title || 'Picture'); b.append(img);
    b.onclick = async () => { b.classList.add('busy'); try { await importUrl(r.full, r.thumb); } finally { b.classList.remove('busy'); } };
    box.append(b);
  }
  box.classList.remove('hidden');
}

async function importBlob(blob, fromUrl, gen) {
  const g = gen || ++impGen; impMsg('');
  try {
    const {canvas, w, h} = await loadSource(blob, {upscale: true});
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

/* ---------- editor ---------- */
const COLORS = ['#1D1B3A','#FF3B30','#FF8A00','#FFD400','#2EC84A','#1E88FF','#8A4DFF','#FF5FB8','#8B5A2B','#FFE3CC','#F5C9A0','#E0AC7E','#C68A5C','#9B6340','#5E3A24','#7FD9FF','#FFFFFF'];
const NAMES  = ['Black','Red','Orange','Yellow','Green','Blue','Purple','Pink','Brown','Light peach','Peach','Tan','Caramel','Chestnut','Deep brown','Sky blue','White'];
let color = COLORS[1];
let ed = null; // {rec, w, h, seg, start, idx, cctx, img, d32, lineCv, undo: [fills], dirty, saveT}
let edGen = 0;

const crayonBtns = COLORS.map((c, i) => {
  const b = document.createElement('button'); b.className = 'crayon';
  b.style.setProperty('--c', c); b.dataset.c = c; lbl(b, NAMES[i]);
  b.onclick = () => { color = c; syncTools(); };
  $('crayons').insertBefore(b, $('lip')); return b;
});
function syncTools() { crayonBtns.forEach((b, i) => b.classList.toggle('on', COLORS[i] === color)); }
syncTools();

function fit() {
  const box = $('stage'), el = $('paper');
  if (!ed) return;
  const cs = getComputedStyle(box);
  const bw = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const bh = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const ar = ed.w / ed.h;
  let w = bw, h = w / ar;
  if (h > bh) { h = bh; w = h * ar; }
  const pw = el.clientWidth;
  el.style.width = Math.max(0, Math.floor(w)) + 'px';
  el.style.height = Math.max(0, Math.floor(h)) + 'px';
  if (pw && el.clientWidth !== pw) { const k = el.clientWidth / pw; setView({s: view.s, tx: view.tx * k, ty: view.ty * k}); }
}
if (window.ResizeObserver) new ResizeObserver(fit).observe($('stage'));
window.addEventListener('resize', fit);

const packColor = hex => { const n = parseInt(hex.slice(1), 16); return (255 << 24) | ((n & 255) << 16) | (n & 0xFF00) | (n >> 16); };

function paintRegion(id, packed) {
  const {start, idx, d32} = ed;
  for (let k = start[id], e = start[id + 1]; k < e; k++) d32[idx[k]] = packed;
}
function paintAll() {
  const {d32, seg, w, h, rec} = ed;
  d32.fill(0xFFFFFFFF);
  for (const [id, c] of resolveFills(rec.fills, seg.labels, w, h)) paintRegion(id, packColor(c));
  ed.cctx.putImageData(ed.img, 0, 0);
}

function compose(scale = 1, e = ed) {
  const {w, h} = e;
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale));
  const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.drawImage($('colorCv'), 0, 0, c.width, c.height);
  x.globalCompositeOperation = 'multiply';
  x.drawImage(e.lineCv, 0, 0, c.width, c.height);
  return c;
}

/* save: debounced like flipbook's touch()/flush(); thumb regenerated at save time */
function touch() {
  const e = ed; if (!e) return;
  e.dirty = true; e.rec.updated = Date.now();
  clearTimeout(e.saveT); e.saveT = setTimeout(() => saveEd(e), 250);
}
async function saveEd(e, fast) {
  clearTimeout(e.saveT);
  if (!e.dirty && !e.thumbStale) return;
  e.dirty = false;
  try {
    if (fast) { // page may be going away: write now with the old thumb, refresh the thumb later if we survive
      const p = dbPut(e.rec, true);
      e.thumbStale = true; e.saveT = setTimeout(() => saveEd(e), 1000);
      if (!await p) throw new Error('not stored');
      return;
    }
    e.thumbStale = false;
    if ($('colorCv').width === e.w) { // thumb comes from the canvases, which are still live here
      const k = Math.min(1, 320 / Math.max(e.w, e.h));
      e.rec.thumb = compose(k, e).toDataURL('image/jpeg', 0.8);
    }
    if (!await dbPut(e.rec)) throw new Error('not stored');
  } catch (err) {
    console.warn('save failed; will retry', err);
    e.dirty = true; clearTimeout(e.saveT); e.saveT = setTimeout(() => saveEd(e), 3000);
  }
}
async function leaveEditor(bump = true) {
  if (bump) edGen++;
  const e = ed; ed = null;
  if (!e) return;
  await saveEd(e); // composes the thumb synchronously, before releasing anything
  if (!ed) for (const id of ['colorCv', 'lineCv']) { $(id).width = 0; $(id).height = 0; } // free backing stores
}
document.addEventListener('visibilitychange', () => { if (document.hidden && ed) saveEd(ed, true); });
window.addEventListener('pagehide', () => { if (ed) saveEd(ed, true); });

function updateUndo() { $('undoBtn').disabled = !ed || ed.undo.length === 0; }
function setFills(fills) { // undoable change of the whole fills array
  ed.undo.push(ed.rec.fills); if (ed.undo.length > 100) ed.undo.shift();
  ed.rec.fills = fills; paintAll(); updateUndo(); touch();
}

async function openPicture(rec) {
  const g = ++edGen; // taken synchronously; any later open/leave invalidates this one
  await leaveEditor(false);
  if (g !== edGen) return;
  try {
    const {canvas, w, h} = await loadSource(rec.source);
    if (g !== edGen) return;
    const gray = toGray(canvas.getContext('2d', {willReadFrequently: true}).getImageData(0, 0, w, h).data, w, h);
    const seg = segment(gray, w, h, {gap: rec.gap});
    // per-region pixel index: count-sort of `paint`
    const n = seg.count, start = new Int32Array(n + 2), paint = seg.paint;
    for (let i = 0; i < w * h; i++) if (paint[i]) start[paint[i] + 1]++;
    for (let i = 1; i < n + 2; i++) start[i] += start[i - 1];
    const idx = new Int32Array(start[n + 1]), cur = start.slice(0, n + 1);
    for (let i = 0; i < w * h; i++) { const p = paint[i]; if (p) idx[cur[p]++] = i; }
    // line layer: levels-adjusted original (near-white -> 255), multiplied over the colors
    const lineCv = document.createElement('canvas'); lineCv.width = w; lineCv.height = h;
    const lctx = lineCv.getContext('2d'), li = lctx.createImageData(w, h), l32 = new Uint32Array(li.data.buffer);
    const lut = lineLevels(gray, seg.threshold);
    for (let i = 0; i < w * h; i++) { const v = lut[gray[i]]; l32[i] = 0xFF000000 | (v << 16) | (v << 8) | v; }
    lctx.putImageData(li, 0, 0);
    const cv = $('colorCv'); cv.width = w; cv.height = h;
    const lv = $('lineCv'); lv.width = w; lv.height = h; lv.getContext('2d').drawImage(lineCv, 0, 0);
    const img = cv.getContext('2d').createImageData(w, h);
    current = rec; rec.fills = rec.fills || [];
    ed = {rec, w, h, seg, start, idx, cctx: cv.getContext('2d'), img, d32: new Uint32Array(img.data.buffer), lineCv, undo: [], dirty: false, saveT: 0};
    resetView(); paintAll(); updateUndo(); syncRoute(); show('editor'); fit();
    requestAnimationFrame(fit);
  } catch (e) { if (g === edGen) { console.warn(e); current = null; showGallery(); } }
}

/* zoom & pan: two-finger pinch, trackpad pinch (ctrl+wheel / Safari gestures), scroll to pan */
let view = {s: 1, tx: 0, ty: 0};
const paperSize = () => [$('paper').clientWidth, $('paper').clientHeight];
function setView(v) {
  const [W, H] = paperSize();
  view = clampView(v, W, H);
  $('zoom').style.transform = view.s === 1 ? '' : `translate(${view.tx}px,${view.ty}px) scale(${view.s})`;
  $('fitBtn').classList.toggle('hidden', view.s === 1);
}
function resetView() { pinch = null; pts.clear(); setView({s: 1, tx: 0, ty: 0}); }
function paperPt(x, y) { const r = $('paper').getBoundingClientRect(); return [x - r.left, y - r.top]; }
const pts = new Map(); // active pointers on the paper: id -> {x, y}
let pinch = null;      // {view, mid: [x, y], dist} at the start of a two-pointer gesture
function startPinch() {
  const [a, b] = [...pts.values()];
  pinch = {view, mid: paperPt((a.x + b.x) / 2, (a.y + b.y) / 2), dist: Math.hypot(a.x - b.x, a.y - b.y) || 1};
}
$('paper').addEventListener('pointerdown', e => {
  pts.set(e.pointerId, {x: e.clientX, y: e.clientY});
  if (pts.size === 2) startPinch();
});
$('paper').addEventListener('pointermove', e => {
  if (!pts.has(e.pointerId)) return;
  pts.set(e.pointerId, {x: e.clientX, y: e.clientY});
  if (!pinch || pts.size < 2) return;
  const [a, b] = [...pts.values()];
  const [mx, my] = paperPt((a.x + b.x) / 2, (a.y + b.y) / 2);
  const s = pinch.view.s * Math.hypot(a.x - b.x, a.y - b.y) / pinch.dist;
  // keep the picture point that was under the starting midpoint under the current midpoint
  const cx = (pinch.mid[0] - pinch.view.tx) / pinch.view.s, cy = (pinch.mid[1] - pinch.view.ty) / pinch.view.s;
  setView({s, tx: mx - cx * s, ty: my - cy * s});
});
function dropPointer(e) {
  pts.delete(e.pointerId);
  if (pts.size === 2) startPinch(); else if (pts.size < 2) pinch = null;
}
$('paper').addEventListener('pointerup', dropPointer);
$('paper').addEventListener('pointercancel', dropPointer);
$('paper').addEventListener('wheel', e => {
  if (!ed) return;
  const [px, py] = paperPt(e.clientX, e.clientY);
  if (e.ctrlKey) { e.preventDefault(); setView(zoomAt(view, view.s * Math.exp(-e.deltaY * 0.01), px, py, ...paperSize())); }
  else if (view.s > 1) { e.preventDefault(); setView({s: view.s, tx: view.tx - e.deltaX, ty: view.ty - e.deltaY}); }
}, {passive: false});
let gesture0 = null; // Safari on Mac: trackpad pinch arrives as gesture events (iPad touch pinch is handled by pointers)
$('paper').addEventListener('gesturestart', e => { if (!pts.size) gesture0 = view; });
$('paper').addEventListener('gesturechange', e => {
  if (!gesture0 || pts.size) return;
  const [px, py] = paperPt(e.clientX, e.clientY);
  setView(zoomAt(view, gesture0.s * e.scale, px, py, ...paperSize()));
});
$('paper').addEventListener('gestureend', () => { gesture0 = null; });
$('fitBtn').onclick = () => setView({s: 1, tx: 0, ty: 0});

/* tap to fill: pointerup within 10 CSS px of pointerdown */
let down = null;
$('paper').addEventListener('pointerdown', e => { down = e.isPrimary && !down ? {id: e.pointerId, x: e.clientX, y: e.clientY} : null; });
$('paper').addEventListener('pointercancel', () => { down = null; });
$('paper').addEventListener('pointerup', e => {
  const d = down; down = null;
  if (!d || d.id !== e.pointerId || !ed) return;
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10) return;
  const r = $('colorCv').getBoundingClientRect(); // includes the zoom transform
  const x = (e.clientX - r.left) / r.width * ed.w, y = (e.clientY - r.top) / r.height * ed.h;
  const {rec, seg, w} = ed;
  const id = regionAt(seg.labels, w, ed.h, x, y);
  if (!id) return;
  const cur = resolveFills(rec.fills, seg.labels, w, ed.h).get(id);
  if ((cur || '#FFFFFF').toUpperCase() === color.toUpperCase()) return; // same color: nothing changes
  const next = setFill(rec.fills, seg.labels, w, x, y, color);
  if (next === rec.fills) return;
  ed.undo.push(rec.fills); if (ed.undo.length > 100) ed.undo.shift();
  rec.fills = next;
  paintRegion(id, packColor(color)); ed.cctx.putImageData(ed.img, 0, 0);
  updateUndo(); touch();
});

$('undoBtn').onclick = () => {
  if (!ed || !ed.undo.length) return;
  ed.rec.fills = ed.undo.pop(); paintAll(); updateUndo(); touch();
};
$('clearBtn').onclick = async () => {
  if (!ed || !ed.rec.fills.length) return;
  const e = ed;
  if (await ask() && ed === e) setFills([]);
};
$('saveBtn').onclick = async () => {
  if (!ed) return;
  // build the file synchronously so the click's user activation survives until share()
  const bin = atob(compose().toDataURL('image/png').split(',')[1]), u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  const blob = new Blob([u8], {type: 'image/png'});
  const file = new File([blob], 'coloring.png', {type: 'image/png'});
  try {
    if (navigator.canShare && navigator.canShare({files: [file]})) { await navigator.share({files: [file]}); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'coloring.png';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};

/* ---------- start ---------- */
try { navigator.storage && navigator.storage.persist && navigator.storage.persist().catch(() => {}); } catch (e) {}
applyRoute();
