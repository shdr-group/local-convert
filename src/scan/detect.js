// Automatic page detection for the scanner. Deliberately small and honest: it
// looks for one large, bright, low-saturation region (a sheet of paper) that
// stands out from a darker background, and returns its four corners. When it is
// not confident it says so (found: false) and returns the whole image slightly
// inset, so the user can drag the corners instead.
//
// Pipeline on a copy of about 320 px: luminance minus a saturation penalty ->
// box blur -> Otsu threshold -> morphological opening -> largest connected
// component -> holes filled -> convex hull -> simplified to four corners ->
// checks (convex, area, angles, how well the quad is filled). Pure functions on
// typed arrays; runs in a Worker and in Node tests.

import { orderQuad, isConvex, polygonArea, cornerAngles, fullQuad } from './geometry.js';

export const DETECT_SIDE = 320;
const FALLBACK_INSET = 0.04;

/** Downscales RGBA by an integer box factor to a "paper score" image (bright and grey = high). */
function scoreImage(rgba, width, height, side) {
  const f = Math.max(1, Math.round(Math.max(width, height) / side));
  const w = Math.max(1, Math.floor(width / f));
  const h = Math.max(1, Math.floor(height / f));
  const out = new Float32Array(w * h);
  const n = f * f;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let lum = 0;
      let sat = 0;
      for (let dy = 0; dy < f; dy++) {
        let i = ((y * f + dy) * width + x * f) * 4;
        for (let dx = 0; dx < f; dx++, i += 4) {
          const r = rgba[i];
          const g = rgba[i + 1];
          const b = rgba[i + 2];
          lum += 0.299 * r + 0.587 * g + 0.114 * b;
          sat += Math.max(r, g, b) - Math.min(r, g, b);
        }
      }
      out[y * w + x] = Math.max(0, lum / n - 0.6 * (sat / n));
    }
  }
  return { score: out, w, h, sx: width / w, sy: height / h };
}

/** Separable box blur with radius r (edges clamped). */
export function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const k = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let s = 0;
    for (let i = -r; i <= r; i++) s += src[row + Math.min(w - 1, Math.max(0, i))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = s / k;
      s += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += tmp[Math.min(h - 1, Math.max(0, i)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / k;
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

/** Otsu's threshold on values 0..255. Returns { threshold, separation } (separation = between-class / total variance). */
export function otsu(values) {
  const hist = new Float64Array(256);
  for (let i = 0; i < values.length; i++) hist[Math.min(255, Math.max(0, values[i] | 0))]++;
  const total = values.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  const mean = sum / total;
  let variance = 0;
  for (let i = 0; i < 256; i++) variance += hist[i] * (i - mean) ** 2;
  variance /= total;
  let wB = 0;
  let sumB = 0;
  let best = 0;
  let threshold = 0;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = (wB / total) * (wF / total) * (mB - mF) ** 2;
    if (between > best) { best = between; threshold = t; }
  }
  return { threshold, separation: variance > 0 ? best / variance : 0, variance };
}

function morph(mask, w, h, erode) {
  // 3x3 erosion (all neighbours set) or dilation (any neighbour set).
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let all = 1;
      let any = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy));
        for (let dx = -1; dx <= 1; dx++) {
          const v = mask[yy * w + Math.min(w - 1, Math.max(0, x + dx))];
          all &= v; any |= v;
        }
      }
      out[y * w + x] = erode ? all : any;
    }
  }
  return out;
}

/** Largest 4-connected component of a 0/1 mask. Returns a 0/1 mask of it and its size. */
function largestComponent(mask, w, h) {
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  let best = 0;
  let bestSize = 0;
  let next = 0;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || label[i]) continue;
    next++;
    let size = 0;
    let sp = 0;
    stack[sp++] = i;
    label[i] = next;
    while (sp) {
      const p = stack[--sp];
      size++;
      const x = p % w;
      const y = (p - x) / w;
      if (x > 0 && mask[p - 1] && !label[p - 1]) { label[p - 1] = next; stack[sp++] = p - 1; }
      if (x < w - 1 && mask[p + 1] && !label[p + 1]) { label[p + 1] = next; stack[sp++] = p + 1; }
      if (y > 0 && mask[p - w] && !label[p - w]) { label[p - w] = next; stack[sp++] = p - w; }
      if (y < h - 1 && mask[p + w] && !label[p + w]) { label[p + w] = next; stack[sp++] = p + w; }
    }
    if (size > bestSize) { bestSize = size; best = next; }
  }
  const out = new Uint8Array(w * h);
  if (best) for (let i = 0; i < w * h; i++) out[i] = label[i] === best ? 1 : 0;
  return { mask: out, size: bestSize };
}

/** Fills holes (e.g. text on the page): background reachable from the border stays 0, the rest becomes 1. */
function fillHoles(mask, w, h) {
  const outside = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const push = (p) => { if (!mask[p] && !outside[p]) { outside[p] = 1; stack[sp++] = p; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (sp) {
    const p = stack[--sp];
    const x = p % w;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (p >= w) push(p - w);
    if (p < (h - 1) * w) push(p + w);
  }
  const out = new Uint8Array(w * h);
  let n = 0;
  for (let i = 0; i < w * h; i++) if (!outside[i]) { out[i] = 1; n++; }
  return { mask: out, size: n };
}

/** Convex hull (Andrew's monotone chain), clockwise on screen. */
export function convexHull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * Reduces a convex polygon to four corners: repeatedly drops the vertex whose
 * removal loses the least area (Visvalingam), which keeps the four real
 * corners of a page even when the hull has many small steps along each edge.
 */
export function simplifyToQuad(poly) {
  const pts = poly.slice();
  const tri = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
  while (pts.length > 4) {
    let min = Infinity;
    let at = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = tri(pts[(i + pts.length - 1) % pts.length], pts[i], pts[(i + 1) % pts.length]);
      if (a < min) { min = a; at = i; }
    }
    pts.splice(at, 1);
  }
  return pts;
}

/**
 * Sharpens the corners: blur and the opening round them off, so a simplified
 * hull vertex sits a little inside the real corner. Each side is replaced by the
 * line through the longest hull edge between its two corners, and neighbouring
 * lines are intersected.
 */
function refineCorners(hull, corners, limit) {
  const idx = corners.map((c) => hull.indexOf(c));
  if (idx.some((i) => i < 0)) return corners;
  const n = hull.length;
  const lines = [];
  for (let k = 0; k < 4; k++) {
    let best = null;
    let bestLen = 0;
    for (let i = idx[k]; i !== idx[(k + 1) % 4]; i = (i + 1) % n) {
      const a = hull[i];
      const b = hull[(i + 1) % n];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len > bestLen) { bestLen = len; best = [a, b]; }
    }
    if (!best) return corners;
    lines.push(best);
  }
  const out = [];
  for (let k = 0; k < 4; k++) {
    const [p1, p2] = lines[(k + 3) % 4];
    const [p3, p4] = lines[k];
    const d = (p1[0] - p2[0]) * (p3[1] - p4[1]) - (p1[1] - p2[1]) * (p3[0] - p4[0]);
    if (Math.abs(d) < 1e-9) return corners;
    const a = p1[0] * p2[1] - p1[1] * p2[0];
    const b = p3[0] * p4[1] - p3[1] * p4[0];
    const pt = [(a * (p3[0] - p4[0]) - (p1[0] - p2[0]) * b) / d, (a * (p3[1] - p4[1]) - (p1[1] - p2[1]) * b) / d];
    // Never move a corner far: a wild intersection means the side was not straight.
    const c = corners[k];
    out.push(Math.hypot(pt[0] - c[0], pt[1] - c[1]) > limit ? c : pt);
  }
  return isConvex(out) ? out : corners;
}

/** Tries one candidate mask; returns { quad, fill } in small-image pixels or null. */
function quadFromMask(mask, w, h) {
  const opened = morph(morph(mask, w, h, true), w, h, false);
  const comp = largestComponent(opened, w, h);
  if (comp.size < w * h * 0.1) return null;
  const solid = fillHoles(comp.mask, w, h);
  const pts = [];
  for (let y = 0; y < h; y++) {
    let lo = -1;
    let hi = -1;
    for (let x = 0; x < w; x++) if (solid.mask[y * w + x]) { if (lo < 0) lo = x; hi = x; }
    if (lo >= 0) pts.push([lo, y], [lo, y + 1], [hi + 1, y], [hi + 1, y + 1]);
  }
  const hull = convexHull(pts);
  if (hull.length < 4) return null;
  const quad = orderQuad(refineCorners(hull, simplifyToQuad(hull), Math.max(6, 0.04 * Math.max(w, h))));
  const area = Math.abs(polygonArea(quad));
  return { quad, fill: area ? solid.size / area : 0, area };
}

function plausible(c, w, h) {
  if (!c) return false;
  const frame = w * h;
  if (!isConvex(c.quad)) return false;
  if (c.area < frame * 0.2 || c.area > frame * 0.97) return false;
  if (c.fill < 0.85 || c.fill > 1.15) return false;
  return cornerAngles(c.quad).every((a) => a > 40 && a < 140);
}

/**
 * Finds the page in an RGBA image (any size; it is downscaled internally).
 * Returns { quad, found } with the quad in the coordinates of the given image.
 */
export function detectPage(rgba, width, height, { side = DETECT_SIDE } = {}) {
  const fallback = { quad: fullQuad(width, height, FALLBACK_INSET), found: false };
  if (!(width > 8 && height > 8)) return fallback;
  const { score, w, h, sx, sy } = scoreImage(rgba, width, height, side);
  const blurred = boxBlur(boxBlur(score, w, h, 1), w, h, 1);
  const { threshold, separation, variance } = otsu(blurred);
  // A flat image (blank wall, empty page filling the frame) has nothing to separate.
  if (variance < 60 || separation < 0.5) return fallback;
  const bright = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) bright[i] = blurred[i] > threshold ? 1 : 0;
  // Paper is normally brighter than the table; try the darker region only as a second choice.
  let cand = quadFromMask(bright, w, h);
  if (!plausible(cand, w, h)) {
    const dark = bright.map((v) => 1 - v);
    cand = quadFromMask(dark, w, h);
    if (!plausible(cand, w, h)) return fallback;
  }
  // The blurred mask edge sits slightly outside the paper; pull each corner one
  // small-image pixel (two along the diagonal) towards the centre so no table shows along the page edges.
  const cx = cand.quad.reduce((a, p) => a + p[0], 0) / 4;
  const cy = cand.quad.reduce((a, p) => a + p[1], 0) / 4;
  const quad = cand.quad.map(([x, y]) => {
    const d = Math.hypot(cx - x, cy - y) || 1;
    const nx = x + ((cx - x) / d) * 2;
    const ny = y + ((cy - y) / d) * 2;
    return [Math.min(width, Math.max(0, nx * sx)), Math.min(height, Math.max(0, ny * sy))];
  });
  return { quad, found: true };
}
