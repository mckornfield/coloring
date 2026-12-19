import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toGray, otsu, segment, regionAt, setFill, resolveFills } from '../segment.js';

// White gray buffer with filled rects [x, y, w, h, value=0].
function draw(w, h, rects) {
  const g = new Uint8Array(w * h).fill(255);
  for (const [rx, ry, rw, rh, v = 0] of rects) {
    for (let y = ry; y < ry + rh; y++) {
      for (let x = rx; x < rx + rw; x++) g[y * w + x] = v;
    }
  }
  return g;
}
// Outline of a box, thickness t.
function outline(x, y, w, h, t = 2) {
  return [[x, y, w, t], [x, y + h - t, w, t], [x, y, t, h], [x + w - t, y, t, h]];
}

test('toGray flattens transparency to white', () => {
  const g = toGray(new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 255]), 2, 1);
  assert.equal(g[0], 255);
  assert.equal(g[1], 0);
});

test('otsu on bimodal image', () => {
  const g = draw(50, 50, [[0, 0, 25, 50]]);
  const t = otsu(g);
  assert.ok(t > 40 && t < 220, `threshold ${t}`);
});

test('otsu returns 128 for single-valued histogram', () => {
  assert.equal(otsu(new Uint8Array(100).fill(255)), 128);
});

test('blank image is one region', () => {
  const r = segment(new Uint8Array(2500).fill(255), 50, 50);
  assert.equal(r.count, 1);
  assert.ok(r.labels.every((l) => l === 1));
});

test('two boxes sharing a wall', () => {
  const w = 60, h = 40;
  const g = draw(w, h, [...outline(10, 8, 40, 24), [29, 8, 2, 24]]);
  const { labels, count } = segment(g, w, h);
  const left = labels[20 * w + 18];
  const right = labels[20 * w + 42];
  const outside = labels[2 * w + 2];
  assert.ok(left > 0 && right > 0 && outside > 0);
  assert.notEqual(left, right);
  assert.notEqual(left, outside);
  assert.notEqual(right, outside);
  assert.equal(count, 3);
});

test('1px gap leaks at gap=0, closed at gap=1', () => {
  const w = 60, h = 60;
  const g = draw(w, h, outline(10, 10, 40, 40));
  g[10 * w + 30] = 255;
  g[11 * w + 30] = 255; // 1px opening through the 2px top line
  const inside = 30 * w + 30, outside = 2 * w + 2;
  const a = segment(g, w, h, { gap: 0 });
  assert.equal(a.labels[inside], a.labels[outside]);
  const b = segment(g, w, h, { gap: 1 });
  assert.notEqual(b.labels[inside], b.labels[outside]);
  assert.ok(b.labels[inside] > 0 && b.labels[outside] > 0);
});

test('fill grows back to the line', () => {
  const w = 60, h = 60;
  const g = draw(w, h, outline(10, 10, 40, 40));
  const { labels } = segment(g, w, h, { gap: 2 });
  const inner = labels[30 * w + 30];
  assert.ok(inner > 0);
  assert.equal(labels[30 * w + 12], inner); // just inside the left line
  assert.equal(labels[12 * w + 30], inner); // just inside the top line
  assert.equal(labels[30 * w + 47], inner); // just inside the right line
  assert.equal(labels[30 * w + 10], 0);     // line itself
});

test('specks are ignored', () => {
  const w = 60, h = 60;
  const g = draw(w, h, outline(10, 10, 40, 40));
  g[30 * w + 30] = 0;
  const { labels } = segment(g, w, h);
  assert.ok(labels[30 * w + 31] > 0);
  assert.equal(labels[30 * w + 30], labels[30 * w + 31]);
});

test('tiny regions absorbed', () => {
  const w = 60, h = 60;
  // 3x3 hole at gap 0: a 9 px region (< 10) is noise, not a section.
  const g = draw(w, h, [[10, 10, 40, 40], [28, 28, 3, 3, 255]]);
  const { labels, count } = segment(g, w, h, { gap: 0 });
  for (let y = 28; y < 31; y++) for (let x = 28; x < 31; x++) assert.equal(labels[y * w + x], 0);
  assert.equal(count, 1); // only the outside; the hole is not a region
});

test('small boxes stay colorable (zoom makes them tappable)', () => {
  // a 5x5 interior box with 2px lines must be its own section at the default gap
  const w = 40, h = 40;
  const g = draw(w, h, [[10, 10, 9, 9], [12, 12, 5, 5, 255]]);
  const { labels } = segment(g, w, h);
  const inside = labels[14 * w + 14], outside = labels[2 * w + 2];
  assert.ok(inside > 0, 'box interior is a region');
  assert.notEqual(inside, outside);
});

test('paint covers anti-aliased edge', () => {
  // Relies on Otsu tie -> midpoint: threshold lands above 100, so the gray-100 pixel is line.
  const w = 60, h = 60;
  const g = draw(w, h, outline(10, 10, 40, 40));
  g[30 * w + 12] = 100; // AA pixel just inside the left line
  const { labels, paint, threshold } = segment(g, w, h);
  assert.ok(threshold > 100, `threshold ${threshold}`);
  const inner = labels[30 * w + 30];
  assert.equal(labels[30 * w + 12], 0);
  assert.equal(paint[30 * w + 12], inner);
});

test('ids are contiguous 1..count', () => {
  const w = 60, h = 40;
  const g = draw(w, h, [...outline(10, 8, 40, 24), [29, 8, 2, 24]]);
  const { labels, paint, count } = segment(g, w, h);
  const seen = new Set(labels);
  for (let i = 1; i <= count; i++) assert.ok(seen.has(i));
  assert.equal(Math.max(...paint), count);
});

// ---- Task 2: hit-testing and fills ----
test('regionAt on line snaps to nearest region', () => {
  const g = draw(40, 20, [[19, 0, 2, 20]]);
  const { labels } = segment(g, 40, 20);
  const left = regionAt(labels, 40, 20, 5, 10);
  const right = regionAt(labels, 40, 20, 35, 10);
  assert.ok(left > 0 && right > 0 && left !== right);
  assert.equal(regionAt(labels, 40, 20, 19, 10), left);
  assert.equal(regionAt(labels, 40, 20, 20, 10), right);
});

test('regionAt far inside thick line returns 0', () => {
  const g = draw(60, 60, [[20, 0, 20, 60]]);
  const { labels } = segment(g, 60, 60);
  assert.equal(regionAt(labels, 60, 60, 30, 30), 0);
});

test('setFill on line far from regions is a no-op', () => {
  const g = draw(60, 60, [[20, 0, 20, 60]]);
  const { labels } = segment(g, 60, 60);
  const fills = [];
  assert.equal(setFill(fills, labels, 60, 30, 30, '#f00'), fills);
});

test('setFill replaces existing fill in same region', () => {
  const g = draw(40, 20, [[19, 0, 2, 20]]);
  const { labels } = segment(g, 40, 20);
  let f = setFill([], labels, 40, 3, 3, '#f00');
  f = setFill(f, labels, 40, 8, 12, '#0f0');
  assert.equal(f.length, 1);
  assert.equal(f[0].color, '#0f0');
  const f2 = setFill(f, labels, 40, 30, 5, '#00f');
  assert.equal(f2.length, 2);
  assert.notEqual(f2, f);
});

test('setFill stores snapped seed inside region', () => {
  const g = draw(40, 20, [[19, 0, 2, 20]]);
  const { labels } = segment(g, 40, 20);
  const f = setFill([], labels, 40, 19, 10, '#f00');
  assert.equal(f.length, 1);
  assert.notEqual(labels[f[0].y * 40 + f[0].x], 0);
});

test('resolveFills later wins when seeds merge', () => {
  const g = draw(40, 20, []);
  const { labels } = segment(g, 40, 20);
  const m = resolveFills([{ x: 1, y: 1, color: 'a' }, { x: 30, y: 10, color: 'b' }], labels, 40, 20);
  assert.equal(m.size, 1);
  assert.equal([...m.values()][0], 'b');
});

test('resolveFills skips seeds on lines', () => {
  const g = draw(40, 20, [[19, 0, 2, 20]]);
  const { labels } = segment(g, 40, 20);
  const m = resolveFills([{ x: 19, y: 10, color: 'a' }], labels, 40, 20);
  assert.equal(m.size, 0);
});

import { lineLevels } from '../segment.js';
test('lineLevels: white paper keeps plain levels', () => {
  const g = draw(40, 40, [[0, 0, 5, 40]]);
  const lut = lineLevels(g, 128);
  assert.equal(lut[255], 255); assert.equal(lut[10], 10); assert.equal(lut[100], 100);
  assert.equal(lut[167], 167); assert.equal(lut[168], 255);
});
test('lineLevels: gray textured paper becomes white, lines stay dark and monotonic', () => {
  const g = draw(40, 40, [[0, 0, 5, 40, 40]]).map(v => v === 255 ? 175 : v);
  for (let i = 0; i < g.length; i += 3) g[i] = g[i] === 175 ? 168 : g[i];
  const lut = lineLevels(g, 110);
  assert.equal(lut[175], 255); assert.equal(lut[168], 255);
  assert.ok(lut[40] < 60);
  for (let v = 1; v < 256; v++) assert.ok(lut[v] >= lut[v - 1]);
});
