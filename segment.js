// Segmentation core: line-art gray image -> fillable region labels.
// Pure typed-array code; works in browsers (ES module) and Node.

const MIN_REGION = 10; // px; smaller enclosed areas are JPEG noise

export function toGray(rgba, w, h) {
  const n = w * h;
  const gray = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const a = rgba[j + 3] / 255;
    const lum = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
    gray[i] = Math.round(lum * a + 255 * (1 - a));
  }
  return gray;
}

// Otsu threshold; a pixel is line iff gray < threshold. Ties between equally
// good thresholds resolve to the midpoint of the tied range. Clamped to [60, 200].
export function otsu(gray) {
  const hist = new Float64Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let sumAll = 0;
  for (let v = 0; v < 256; v++) sumAll += v * hist[v];
  let best = -1, lo = -1, hi = -1;
  let w0 = 0, sum0 = 0;
  // t = threshold: class 0 is values < t.
  for (let t = 1; t <= 255; t++) {
    w0 += hist[t - 1];
    sum0 += (t - 1) * hist[t - 1];
    const w1 = total - w0;
    if (w0 === 0 || w1 === 0) continue;
    const d = sum0 / w0 - (sumAll - sum0) / w1;
    const between = w0 * w1 * d * d;
    if (between > best * (1 + 1e-12)) { best = between; lo = hi = t; }
    else if (between >= best * (1 - 1e-12)) hi = t;
  }
  if (lo < 0) return 128;
  return Math.min(200, Math.max(60, Math.round((lo + hi) / 2)));
}

// Label connected components of mask (value 1) in place-free fashion.
// Returns {comp: Int32Array (0 = background), sizes: number[] indexed by id}.
function components(mask, w, h, eight) {
  const n = w * h;
  const comp = new Int32Array(n);
  const queue = new Int32Array(n);
  const sizes = [0];
  let id = 0;
  for (let s = 0; s < n; s++) {
    if (!mask[s] || comp[s]) continue;
    id++;
    let head = 0, tail = 0, size = 0;
    queue[tail++] = s;
    comp[s] = id;
    while (head < tail) {
      const p = queue[head++];
      size++;
      const x = p % w, y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx === 0 && dy === 0) || (!eight && dx !== 0 && dy !== 0)) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const q = ny * w + nx;
          if (mask[q] && !comp[q]) { comp[q] = id; queue[tail++] = q; }
        }
      }
    }
    sizes.push(size);
  }
  return { comp, sizes };
}

// Square-kernel dilation by r (separable).
function dilate(mask, w, h, r) {
  if (r <= 0) return mask.slice();
  const tmp = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (!mask[row + x]) continue;
      const a = Math.max(0, x - r), b = Math.min(w - 1, x + r);
      for (let k = a; k <= b; k++) tmp[row + k] = 1;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!tmp[y * w + x]) continue;
      const a = Math.max(0, y - r), b = Math.min(h - 1, y + r);
      for (let k = a; k <= b; k++) out[k * w + x] = 1;
    }
  }
  return out;
}

export function segment(gray, w, h, { gap = 2 } = {}) {
  const n = w * h;
  const threshold = otsu(gray);

  // 1. line mask, dropping tiny blobs (8-connected).
  const line = new Uint8Array(n);
  for (let i = 0; i < n; i++) line[i] = gray[i] < threshold ? 1 : 0;
  const lc = components(line, w, h, true);
  for (let i = 0; i < n; i++) if (line[i] && lc.sizes[lc.comp[i]] < 8) line[i] = 0;

  // 2. wall = dilated line; label the rest (4-connected).
  const wall = dilate(line, w, h, gap);
  const free = new Uint8Array(n);
  for (let i = 0; i < n; i++) free[i] = wall[i] ? 0 : 1;
  const { comp: labels } = components(free, w, h, false);

  // 3. grow labels back into wall-minus-line band (multi-source BFS, never enters line).
  let queue = new Int32Array(n);
  let head = 0, tail = 0;
  for (let i = 0; i < n; i++) if (labels[i]) queue[tail++] = i;
  while (head < tail) {
    const p = queue[head++];
    const x = p % w, y = (p - x) / w, l = labels[p];
    if (x > 0 && !labels[p - 1] && !line[p - 1]) { labels[p - 1] = l; queue[tail++] = p - 1; }
    if (x < w - 1 && !labels[p + 1] && !line[p + 1]) { labels[p + 1] = l; queue[tail++] = p + 1; }
    if (y > 0 && !labels[p - w] && !line[p - w]) { labels[p - w] = l; queue[tail++] = p - w; }
    if (y < h - 1 && !labels[p + w] && !line[p + w]) { labels[p + w] = l; queue[tail++] = p + w; }
  }

  // 4. absorb noise regions (< MIN_REGION px) into line, renumber contiguously.
  //    Kept small: with pinch-to-zoom, little boxes are tappable and must stay sections.
  let maxId = 0;
  for (let i = 0; i < n; i++) if (labels[i] > maxId) maxId = labels[i];
  const area = new Int32Array(maxId + 1);
  for (let i = 0; i < n; i++) area[labels[i]]++;
  const remap = new Int32Array(maxId + 1);
  let count = 0;
  for (let id = 1; id <= maxId; id++) if (area[id] >= MIN_REGION) remap[id] = ++count;
  for (let i = 0; i < n; i++) labels[i] = remap[labels[i]];

  // 5. paint: line pixels within 2 px (4-step BFS) of a region take its id, nearest wins.
  const paint = labels.slice();
  const dist = new Uint8Array(n);
  head = 0; tail = 0;
  for (let i = 0; i < n; i++) if (labels[i]) queue[tail++] = i;
  while (head < tail) {
    const p = queue[head++];
    if (dist[p] >= 2) continue;
    const x = p % w, y = (p - x) / w, l = paint[p], d = dist[p] + 1;
    if (x > 0 && !paint[p - 1]) { paint[p - 1] = l; dist[p - 1] = d; queue[tail++] = p - 1; }
    if (x < w - 1 && !paint[p + 1]) { paint[p + 1] = l; dist[p + 1] = d; queue[tail++] = p + 1; }
    if (y > 0 && !paint[p - w]) { paint[p - w] = l; dist[p - w] = d; queue[tail++] = p - w; }
    if (y < h - 1 && !paint[p + w]) { paint[p + w] = l; dist[p + w] = d; queue[tail++] = p + w; }
  }

  return { labels, paint, count, threshold };
}

const clampInt = (v, max) => Math.min(max - 1, Math.max(0, Math.floor(v)));

// Resolve a tap to {id, x, y}: the region id and a pixel inside it (snapped
// to the nearest region pixel within `radius` if the tap lands on a line).
export function resolveSeed(labels, w, h, x, y, radius = 6) {
  const cx = clampInt(x, w);
  const cy = clampInt(y, h);
  const l0 = labels[cy * w + cx];
  if (l0) return { id: l0, x: cx, y: cy };
  for (let r = 1; r <= radius; r++) {
    for (let dy = -r; dy <= r; dy++) {
      const yy = cy + dy;
      if (yy < 0 || yy >= h) continue;
      const edge = Math.abs(dy) === r;
      for (let dx = -r; dx <= r; dx += edge ? 1 : 2 * r) {
        const xx = cx + dx;
        if (xx < 0 || xx >= w) continue;
        const l = labels[yy * w + xx];
        if (l) return { id: l, x: xx, y: yy };
      }
    }
  }
  return { id: 0, x: cx, y: cy };
}

export function regionAt(labels, w, h, x, y, radius = 6) {
  return resolveSeed(labels, w, h, x, y, radius).id;
}

export function setFill(fills, labels, w, x, y, color) {
  const h = labels.length / w;
  const seed = resolveSeed(labels, w, h, x, y);
  if (!seed.id) return fills;
  const kept = fills.filter((f) => labels[f.y * w + f.x] !== seed.id);
  kept.push({ x: seed.x, y: seed.y, color });
  return kept;
}

export function resolveFills(fills, labels, w, h) {
  const map = new Map();
  for (const f of fills) {
    const id = labels[clampInt(f.y, h) * w + clampInt(f.x, w)];
    if (id) map.set(id, f.color);
  }
  return map;
}

// 256-entry lookup for the multiply-over-fills line layer. Pixels at/above the paper level become
// pure white so paper texture/tint never blotches the fills; darker grays ramp linearly so
// anti-aliased line edges stay smooth. Clean white paper (>= 250) keeps the plain levels:
// identity below threshold+40, white above.
export function lineLevels(gray, threshold) {
  const hist = new Float64Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  // paper = peak of the 5-bin-smoothed histogram on the light side of the threshold
  let paper = 255, best = -1;
  for (let v = Math.min(254, threshold + 1); v <= 255; v++) {
    let s = 0;
    for (let k = -2; k <= 2; k++) { const j = v + k; if (j >= 0 && j <= 255) s += hist[j]; }
    if (s > best) { best = s; paper = v; }
  }
  const lut = new Uint8Array(256);
  if (paper >= 250) {
    const lim = threshold + 40;
    for (let v = 0; v < 256; v++) lut[v] = v >= lim ? 255 : v;
    return lut;
  }
  const hi = Math.max(threshold + 1, Math.round(paper * 0.92));
  for (let v = 0; v < 256; v++) lut[v] = v <= threshold ? v : v >= hi ? 255 : Math.round(threshold + (v - threshold) * (255 - threshold) / (hi - threshold));
  return lut;
}
