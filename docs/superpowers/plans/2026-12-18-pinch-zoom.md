# Pinch-to-zoom Implementation Plan

**Goal:** Add pinch/trackpad zoom and pan to the editor. **Spec:** `docs/superpowers/specs/2026-12-18-pinch-zoom-design.md`. **Execution:** native (controller builds it inline).

### Task 1: View math
- Create `zoom.js`: `MIN_S = 1`, `MAX_S = 8`; `clampView({s,tx,ty}, W, H) -> {s,tx,ty}` (s clamped; tx in [W - W*s, 0], ty in [H - H*s, 0]); `zoomAt(view, s, px, py, W, H) -> view` keeps the content point under (px,py) fixed, then clamps.
- Tests in `test/zoom.test.js`: clamp at 1× forces tx=ty=0; s is clamped to [1,8]; zoomAt keeps the focal content point fixed when unclamped; you can't pan past the edges.

### Task 2: Wire into the editor
- Wrap the canvases in `#zoom`; add `#fitBtn`. Add pointer-map pinch/pan, wheel (ctrl = zoom, else pan when zoomed), Safari `gesture*` (only when no touch pointers are active), map taps through `#colorCv`'s rect, reset in `openPicture`, and scale proportionally in `fit()`.
- Verify headless: a CDP two-touch pinch zooms in; a tap while zoomed fills the section under the finger; ctrl+wheel zooms; 1× resets; no console errors; `npm test` passes.
