import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {openverseUrl, commonsUrl, fromOpenverse, fromCommons, mergeResults, lineArtScore, searchImages} from '../search.js';

const fx = n => JSON.parse(readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url)));

test('query URLs add "coloring page" and keep safe/bitmap filters', () => {
  const o = new URL(openverseUrl('big cat'));
  assert.equal(o.searchParams.get('q'), 'big cat coloring page');
  assert.equal(o.searchParams.get('mature'), 'false');
  const c = new URL(commonsUrl('big cat'));
  assert.equal(c.searchParams.get('gsrsearch'), 'big cat coloring page filetype:bitmap');
  assert.equal(c.searchParams.get('origin'), '*');
  assert.equal(c.searchParams.get('gsrnamespace'), '6');
});

test('fromOpenverse maps results', () => {
  const r = fromOpenverse(fx('openverse'));
  assert.equal(r.length, 3);
  assert.deepEqual(r[0], {
    thumb: 'https://api.openverse.org/v1/images/3e8e9157-03a1-4b15-85cd-49dc465a49ec/thumb/',
    full: 'https://live.staticflickr.com/7450/9787355232_68b6fcab57_b.jpg',
    title: 'Spooky the Space Cat Coloring Page', creator: 'calligui', license: 'by', source: 'openverse'});
});

test('fromCommons maps results in search order with a small thumb and a 1280px full', () => {
  const r = fromCommons(fx('commons'));
  assert.equal(r.length, 3);
  assert.equal(r[0].title, 'Cat Coloring Pages');                       // index 1 first
  assert.equal(r[2].title, '10 Allegrezza, Coloring Book BCT, 2017');   // index 3 last, "File:" and extension dropped
  assert.match(r[2].full, /\/1280px-10_Allegrezza/);
  assert.match(r[2].thumb, /\/330px-10_Allegrezza/);
  assert.equal(r[2].creator, 'Hartmann Schedel');                       // HTML stripped
  assert.equal(r[2].license, 'Public domain');
  assert.equal(r[2].source, 'commons');
});

test('fromCommons asks for a thumbnail of small originals too', () => {
  const url = 'https://upload.wikimedia.org/wikipedia/commons/b/bb/Gorgosaurus_BW.png?utm_source=x';
  const [r] = fromCommons({query: {pages: {1: {title: 'File:Gorgosaurus BW.png', index: 1, imageinfo: [{thumburl: url, url}]}}}});
  assert.equal(r.full, url);
  assert.equal(r.thumb, 'https://upload.wikimedia.org/wikipedia/commons/thumb/b/bb/Gorgosaurus_BW.png/330px-Gorgosaurus_BW.png');
});

test('fromCommons tolerates empty and odd responses', () => {
  assert.deepEqual(fromCommons({batchcomplete: ''}), []);
  assert.deepEqual(fromCommons({query: {pages: {1: {title: 'File:x.jpg', index: 1}}}}), []);
  assert.deepEqual(fromOpenverse({}), []);
});

test('mergeResults alternates sources and drops duplicates', () => {
  const a = [{full: 'a1'}, {full: 'a2'}, {full: 'a3'}], b = [{full: 'b1'}, {full: 'a2'}];
  assert.deepEqual(mergeResults(a, b).map(r => r.full), ['a1', 'b1', 'a2', 'a3']);
});

const px = (...cols) => { const d = new Uint8ClampedArray(cols.length * 4); cols.forEach((c, i) => d.set([...c, 255], i * 4)); return d; };
const many = (n, c) => Array(n).fill(c);

test('lineArtScore: black lines on white score high, photos and color score low', () => {
  const lineArt = lineArtScore(px(...many(85, [255, 255, 255]), ...many(15, [10, 10, 10])));
  const photo = lineArtScore(px(...many(100, [120, 110, 95])));
  const colorful = lineArtScore(px(...many(50, [255, 255, 255]), ...many(50, [230, 40, 40])));
  const grayScan = lineArtScore(px(...many(85, [225, 222, 215]), ...many(15, [40, 40, 40])));
  assert.ok(lineArt > 0.9, `lineArt ${lineArt}`);
  assert.ok(grayScan > 0.9, `grayScan ${grayScan}`);
  assert.ok(photo < 0.2, `photo ${photo}`);
  assert.ok(colorful < 0.6, `colorful ${colorful}`);
  assert.equal(lineArtScore(new Uint8ClampedArray(0)), 0);
});

test('searchImages merges both sources and survives one failing', async () => {
  const ok = url => Promise.resolve({ok: true, json: async () => fx(url.includes('openverse') ? 'openverse' : 'commons')});
  const both = await searchImages('cat', ok);
  assert.equal(both.length, 6);
  assert.deepEqual(both.slice(0, 2).map(r => r.source), ['openverse', 'commons']);
  const half = await searchImages('cat', url => url.includes('openverse') ? Promise.reject(new Error('down')) : ok(url));
  assert.equal(half.length, 3);
  await assert.rejects(searchImages('cat', () => Promise.resolve({ok: false, status: 500})));
});
