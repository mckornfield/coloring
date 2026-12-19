// View math for pinch/trackpad zoom. A view {s, tx, ty} is applied to the
// picture as `translate(tx px, ty px) scale(s)` inside a W x H paper (CSS px).

export const MIN_S = 1, MAX_S = 8;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Keep the scale in range and the scaled picture covering the whole paper.
export function clampView({s, tx, ty}, W, H) {
  s = clamp(s, MIN_S, MAX_S);
  return {s, tx: clamp(tx, W - W * s, 0) || 0, ty: clamp(ty, H - H * s, 0) || 0};
}

// Change the scale to `s`, keeping the picture point under paper point (px, py) fixed.
export function zoomAt(view, s, px, py, W, H) {
  const cx = (px - view.tx) / view.s, cy = (py - view.ty) / view.s;
  s = clamp(s, MIN_S, MAX_S);
  return clampView({s, tx: px - cx * s, ty: py - cy * s}, W, H);
}
