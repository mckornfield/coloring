# Coloring — design

## Intent

A sibling to `~/repo/flipbook`: a coloring-book app. You bring in a black-and-white line drawing (usually a JPEG grabbed from the internet), pick a crayon, and tap a section to fill it — like the paint-bucket tool in MS Paint, but it must **not spill into neighbouring sections**. Assumed audience is the same as flipbook: kids on an iPad (added to the Home Screen), also usable on a Mac.

## Goals

- Import a picture by **pasting an image**, **uploading a file**, or **entering a URL**.
- Tap a section to fill it with the current color; fills never leak across lines.
- Pictures and their coloring persist locally (IndexedDB), listed in a gallery.
- Same look, feel and tech as flipbook: no build step, no dependencies, plain `index.html` / `style.css` / `app.js`, hosted on GitHub Pages.

## Non-goals

- Freehand drawing/brushes (flipbook does that).
- Color photos as input: they load, but get thresholded to outlines and will look poor.
- PDFs as input.
- Sync, accounts, or any backend. Everything runs in the browser.
- A CORS proxy for URL imports (would route images through a third party).

## Anti-goals

- A fill that spills into the background or the next section and has to be undone.
- A white halo between the fill and the line (the classic MS Paint look on anti-aliased art).

## Constraints

- Static hosting only → URL import works only for hosts that send CORS headers. On failure, show a friendly message: copy the image (right-click / long-press → Copy Image) and paste, or save and upload.
- iPad Safari memory: cap the working resolution (see Processing).
- Input formats = whatever the browser can decode: JPEG, PNG, WebP, GIF (first frame), AVIF, BMP, SVG; HEIC on Safari.

## Approaches considered

- **A. Flood fill on tap** (MS Paint style, with gap-closing tolerance). Simplest, but leaks are only discovered after they happen.
- **B. Pre-segment into sections at import (chosen).** On import, clean the image and label every enclosed section once. Tapping recolors a section: instant, can't spill, and leaky pictures are caught on the import screen where a gap slider fixes them. Saved state is tiny (picture + one color per section).
- **C. Vectorize the picture** — much more work for no visible benefit. Dropped.

User chose **B**.

## Design

### Screens

1. **Gallery** — like flipbook's: a "+" card, then cards (thumbnail of the colored picture) sorted by last updated, each with a delete ✕ and the same yes/no confirmation.
2. **Import** — reached from "+".
   - Big paste target ("Paste a picture"), a file button (`<input type=file accept="image/*">`, which also offers the camera/photos on iPad), and a URL field. Paste also works anywhere on this screen via the `paste` event; on iPad the `navigator.clipboard.read()` button path is used.
   - After an image loads: a preview showing the cleaned outlines with each section tinted a distinct pale color, so the user can see whether anything merged; a **"Close gaps" slider** (0 – 6 px, default 2) that re-runs segmentation live; and a **Start coloring** button.
3. **Editor** — the picture, a crayon row (flipbook's 10 colors plus white), undo, "start over" (clear all colors, with confirmation), save/share as PNG, and a home button.

### Processing pipeline (pure functions, in their own module `segment.js`)

1. Decode the image onto a canvas, scaled so the longest side is at most **1600 px** (smaller images are not upscaled). Flatten transparency onto white.
2. Grayscale → **threshold** (Otsu's method, clamped to a sane range) → `line` mask.
3. Drop specks: line blobs smaller than a few pixels are noise (JPEG artifacts) and become non-line.
4. **Gap closing:** dilate the `line` mask by the slider radius `r` → `wall` mask.
5. **Label** connected non-wall pixels (4-connectivity) → region ids. The region touching the image border is the background; it is fillable like any other.
6. **Grow regions back** into the `wall − line` band (multi-source BFS from labeled pixels, never entering true `line` pixels), so colors reach right up to the drawn lines.
7. Regions smaller than ~30 px are absorbed into the line (they are noise or slivers no finger can hit).
8. Then extend each region's coverage under the anti-aliased edge of the lines (the line pixels adjacent to a region take that region's color in the color layer), so no halo appears.

Output: `labels` (Int32Array, one id per pixel, 0 = line), region count, and the cleaned line-art image.

### Rendering

- Color layer: each pixel gets `colors[labels[i]]` (white if unset), written via `ImageData`. Recoloring a single region updates only that region's pixels (keep a per-region pixel index list or bounding box for speed).
- Line layer on top: the levels-adjusted original (near-white → pure white, dark → kept with its smooth edges) drawn with `multiply` blending, so lines stay crisp and anti-aliased.

### Storage

One record per picture in IndexedDB (same wrapper pattern as flipbook, with in-memory fallback):
`{id, created, updated, source: Blob (working-size PNG of the original, pre-threshold), gap: r, fills: [{x, y, color}], thumb: dataURL}`.
Labels are recomputed on open from `source` + `gap`, not stored. Colors are **not keyed by region number**: each fill is stored as a seed point (a pixel inside the region, e.g. where it was tapped) plus its color, at most one per region (refilling a region replaces its entry). On open, each seed is looked up in the fresh labels. This way, retuning the segmentation code later (thresholds, cutoffs, scan order) can't put saved colors in the wrong sections. At worst, two seeds land in a merged region and the later one wins.

### Interaction

- Tap (pointerdown + small-move tolerance) on a pixel → its region; if the pixel is a line pixel, use the nearest region within a few px. Fill with current crayon; tapping with white clears.
- Undo stack of `{regionId, previousColor}`; unlimited within a session.
- Debounced save after each change (as flipbook's `touch()`).
- Deep-linkable route `#/p/<id>` like flipbook's.

### Tests

The `segment.js` functions are pure and run under `node --test` with small synthetic bitmaps (two boxes sharing a wall; a box with a 1-px gap closed at r=1 but not r=0; anti-aliased edge; speck removal). UI is checked by hand in Safari.

## Calls I made (correct any)

- Kids-on-iPad audience, same visual style as flipbook (fonts, crayon box, big buttons).
- Max working size 1600 px; default gap 2 px; slider 0–6.
- Gap slider only on the import screen. Changing it later would renumber sections and lose coloring.
- Crayons: flipbook's 10 plus white. No custom color picker.
- No pinch-zoom in v1; **pinch-to-zoom is a planned fast follow** (user wants it).
- Save/share the finished picture as PNG.
- Saved colors are stored as seed points, not region numbers, so they survive future tuning of the segmentation (raised by the design review).

## Left to the builder

Exact thresholds for specks and tiny regions, CSS details, icon art, the specific speed-ups for recoloring, and how the import preview is tinted.
