# Pinch-to-zoom — short design

**Why:** detailed coloring pages have sections too small for a finger. This was the planned fast follow to v1.

**Goals:** two-finger pinch zooms from 1× to 8× around the midpoint between the fingers, and moving two fingers pans. One finger only ever fills: a second finger cancels the pending tap. On a Mac, a trackpad pinch (ctrl+wheel in Chromium/Firefox, gesture events in Safari) zooms at the cursor, and a plain scroll pans once zoomed. The picture can't be panned off the page. A "1×" button appears while zoomed and resets the view. Opening a picture starts at 1×. Rotating or resizing keeps the view, scaled proportionally.

**Non-goals:** double-tap to zoom (clashes with quick re-taps while coloring), saving the zoom level, zoom on the import preview, and re-rendering at higher resolution when zoomed.

**Approaches:** (a) a CSS transform on a wrapper around the two canvases (chosen: cheap, GPU-composited, and tap mapping keeps working because it reads the transformed canvas rect); (b) redrawing the canvases at zoom (more work, crisper, but nothing in v1 needs it); (c) native browser zoom (breaks the fixed UI, and Safari home-screen apps block it).

**Design:**
- `zoom.js` (pure functions, unit-tested): `clampView(view, W, H)` and `zoomAt(view, s, px, py, W, H)`, where view = `{s, tx, ty}` in paper CSS px and the transform is `translate(tx,ty) scale(s)`.
- `index.html`: canvases wrapped in `#zoom`, plus a `#fitBtn` ("1×") in the editor toolbar.
- `app.js`: a pointer map on `#paper`; two or more pointers starts a pinch from the starting view, midpoint and distance. Wheel and gesture handlers. The tap → image mapping uses `#colorCv`'s bounding rect. The view resets in `openPicture`.
