import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampView, zoomAt, MIN_S, MAX_S } from '../zoom.js';

test('at 1x the view is pinned to the origin', () => {
  assert.deepEqual(clampView({s: 1, tx: 40, ty: -30}, 400, 300), {s: 1, tx: 0, ty: 0});
});

test('scale is clamped to [MIN_S, MAX_S]', () => {
  assert.equal(MIN_S, 1); assert.equal(MAX_S, 8);
  assert.equal(clampView({s: 0.2, tx: 0, ty: 0}, 400, 300).s, 1);
  assert.equal(clampView({s: 20, tx: 0, ty: 0}, 400, 300).s, 8);
});

test('cannot pan past the edges', () => {
  // at 2x a 400x300 paper shows content 800x600: tx in [-400, 0], ty in [-300, 0]
  assert.deepEqual(clampView({s: 2, tx: 50, ty: 50}, 400, 300), {s: 2, tx: 0, ty: 0});
  assert.deepEqual(clampView({s: 2, tx: -999, ty: -999}, 400, 300), {s: 2, tx: -400, ty: -300});
});

test('zoomAt keeps the content point under the focus fixed', () => {
  const v0 = {s: 1, tx: 0, ty: 0};
  const v = zoomAt(v0, 2, 100, 150, 400, 300);
  // content point under (100,150) before: (100,150); after: (px - tx)/s
  assert.equal((100 - v.tx) / v.s, 100);
  assert.equal((150 - v.ty) / v.s, 150);
  assert.equal(v.s, 2);
});

test('zoomAt clamps (zooming out past 1x returns to origin)', () => {
  const v = zoomAt({s: 3, tx: -200, ty: -100}, 0.5, 10, 10, 400, 300);
  assert.deepEqual(v, {s: 1, tx: 0, ty: 0});
});
