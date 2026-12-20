// Picture search over free-to-use image services that allow cross-origin downloads (CORS),
// so a picked result always loads. No keys, no server. Pure helpers are unit-tested.

export function openverseUrl(term) {
  const u = new URL('https://api.openverse.org/v1/images/');
  u.search = new URLSearchParams({q: term + ' coloring page', mature: 'false', page_size: '20'});
  return u.href;
}

// Commons requires every word to match, so "truck coloring page" finds almost nothing;
// search a few short wordings instead and merge them.
export const COMMONS_WORDS = ['coloring', '"line art"'];
export function commonsUrl(term, words = COMMONS_WORDS[0]) {
  const u = new URL('https://commons.wikimedia.org/w/api.php');
  u.search = new URLSearchParams({
    action: 'query', format: 'json', origin: '*', generator: 'search', gsrnamespace: '6',
    gsrsearch: `${term} ${words} filetype:bitmap`, gsrlimit: '20', prop: 'imageinfo',
    iiprop: 'url|mime|extmetadata', iiextmetadatafilter: 'Artist|LicenseShortName', iiurlwidth: '1280',
  });
  return u.href;
}

// Openverse's own thumbnail endpoint counts against its small anonymous rate limit
// (about 20 thumbnails per search locked a home network out for hours), so load
// thumbnails from the original host: Flickr's 320px size, or the picture itself.
function openverseThumb(url) {
  const m = /^(https:\/\/live\.staticflickr\.com\/\d+\/\d+_[0-9a-f]+)(_[a-np-z])?\.jpg$/.exec(url); // not _o: originals use another secret
  return m ? m[1] + '_n.jpg' : url;
}

export function fromOpenverse(json) {
  return (json && Array.isArray(json.results) ? json.results : [])
    .filter(r => r && r.url)
    .map(r => ({thumb: openverseThumb(r.url), full: r.url, title: r.title || '', creator: r.creator || '', license: r.license || '', source: 'openverse'}));
}

// 330px is one of Wikimedia's standard thumbnail widths. Small originals have no thumburl of their own,
// but loading many originals at once gets rate-limited (429), so ask for a thumbnail of them too.
function commonsThumb(full, orig) {
  if (/\/thumb\//.test(full)) return full.replace(/\/\d+px-/, '/330px-');
  const m = /^(https:\/\/upload\.wikimedia\.org\/wikipedia\/commons)\/(\w\/\w\w)\/([^/?]+)/.exec(orig || full);
  return m ? `${m[1]}/thumb/${m[2]}/${m[3]}/330px-${m[3]}` : full;
}

const stripTags = s => String(s || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

export function fromCommons(json) {
  const pages = json && json.query && json.query.pages ? Object.values(json.query.pages) : [];
  return pages
    .filter(p => p && p.imageinfo && p.imageinfo[0] && (p.imageinfo[0].thumburl || p.imageinfo[0].url))
    .sort((a, b) => (a.index || 0) - (b.index || 0))
    .map(p => {
      const ii = p.imageinfo[0], meta = ii.extmetadata || {};
      const full = ii.thumburl || ii.url;
      return {
        thumb: commonsThumb(full, ii.url),
        full,
        title: String(p.title || '').replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, ''),
        creator: stripTags(meta.Artist && meta.Artist.value),
        license: stripTags(meta.LicenseShortName && meta.LicenseShortName.value),
        source: 'commons',
      };
    });
}

export function mergeResults(...lists) {
  const out = [], seen = new Set();
  for (let i = 0; i < Math.max(0, ...lists.map(l => l.length)); i++)
    for (const l of lists) { const r = l[i]; if (r && !seen.has(r.full)) { seen.add(r.full); out.push(r); } }
  return out;
}

// 0..1: how much an image looks like line art (light paper + dark ink, little color, mostly paper).
export function lineArtScore(rgba) {
  const n = rgba.length >> 2;
  if (!n) return 0;
  let paper = 0, ink = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const sat = Math.max(r, g, b) - Math.min(r, g, b), lum = (r * 299 + g * 587 + b * 114) / 1000;
    if (sat < 40 && lum >= 180) paper++;
    else if (lum < 90) ink++;
  }
  return (paper + ink) / n * Math.min(1, paper / n / 0.5);
}

async function getJson(fetchFn, url) {
  const r = await fetchFn(url);
  if (!r.ok) throw new Error('http ' + r.status);
  return r.json();
}

// Resolves to merged results; rejects only if every source failed.
export async function searchImages(term, fetchFn = (u) => fetch(u)) {
  const all = await Promise.allSettled([
    getJson(fetchFn, openverseUrl(term)).then(fromOpenverse),
    ...COMMONS_WORDS.map(w => getJson(fetchFn, commonsUrl(term, w)).then(fromCommons)),
  ]);
  const ok = all.filter(x => x.status === 'fulfilled');
  if (!ok.length) throw all[0].reason;
  return mergeResults(...ok.map(x => x.value));
}
