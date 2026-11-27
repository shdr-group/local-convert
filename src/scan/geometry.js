// Plane geometry for the document scanner: quadrilaterals, homographies and the
// perspective warp. Pure functions on numbers and typed arrays, so they run in
// the browser, in a Worker and in Node tests.
//
// A quad is [[x, y], [x, y], [x, y], [x, y]] in the order top-left, top-right,
// bottom-right, bottom-left. Coordinates are in pixels of the source image,
// measured from the top-left corner of the top-left pixel.

/** Longest side of a perspective-corrected page, in pixels. */
export const MAX_OUTPUT_SIDE = 2400;

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Signed area of a polygon (positive when the points run clockwise on screen). */
export function polygonArea(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

/** Orders four points as top-left, top-right, bottom-right, bottom-left. */
export function orderQuad(points) {
  const cx = points.reduce((s, p) => s + p[0], 0) / points.length;
  const cy = points.reduce((s, p) => s + p[1], 0) / points.length;
  const sorted = points.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  // Clockwise on screen (y grows downwards) starting at the point nearest the top-left.
  let start = 0;
  for (let i = 1; i < 4; i++) if (sorted[i][0] + sorted[i][1] < sorted[start][0] + sorted[start][1]) start = i;
  return [0, 1, 2, 3].map((k) => [sorted[(start + k) % 4][0], sorted[(start + k) % 4][1]]);
}

/** True when the quad is strictly convex (no self-intersection, no reflex corner). */
export function isConvex(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const c = q[(i + 2) % 4];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) < 1e-9) return false;
    const s = Math.sign(cross);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

/** Interior angles of a quad in degrees. */
export function cornerAngles(q) {
  return q.map((p, i) => {
    const a = q[(i + 3) % 4];
    const b = q[(i + 1) % 4];
    const v1 = [a[0] - p[0], a[1] - p[1]];
    const v2 = [b[0] - p[0], b[1] - p[1]];
    const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) || 1);
    return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
  });
}

/** The whole image as a quad, optionally inset by a fraction of each side. */
export function fullQuad(width, height, inset = 0) {
  const dx = width * inset;
  const dy = height * inset;
  return [[dx, dy], [width - dx, dy], [width - dx, height - dy], [dx, height - dy]];
}

/** Keeps every corner inside the image. */
export function clampQuad(q, width, height) {
  return q.map(([x, y]) => [Math.min(width, Math.max(0, x)), Math.min(height, Math.max(0, y))]);
}

/**
 * True width/height ratio of a rectangle photographed in perspective, from its
 * four corners and the image centre (Zhang & He, "Whiteboard scanning and image
 * enhancement", 2007): the camera focal length is recovered from the two
 * vanishing points, then the rectangle's sides are measured in 3D.
 * Returns null when the photo has (almost) no perspective or the geometry is
 * not consistent with a pinhole camera; the caller then uses the edge lengths.
 */
export function perspectiveAspect(q, imgW, imgH) {
  const u0 = imgW / 2;
  const v0 = imgH / 2;
  const m1 = [q[0][0], q[0][1], 1]; // top-left
  const m2 = [q[1][0], q[1][1], 1]; // top-right
  const m3 = [q[3][0], q[3][1], 1]; // bottom-left
  const m4 = [q[2][0], q[2][1], 1]; // bottom-right
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const c14 = cross(m1, m4);
  const d2 = dot(cross(m2, m4), m3);
  const d3 = dot(cross(m3, m4), m2);
  if (!d2 || !d3) return null;
  const k2 = dot(c14, m3) / d2;
  const k3 = dot(c14, m2) / d3;
  const n2 = m2.map((v, i) => k2 * v - m1[i]);
  const n3 = m3.map((v, i) => k3 * v - m1[i]);
  // Nearly parallel opposite sides: no usable vanishing point.
  const scale = Math.max(imgW, imgH);
  if (Math.abs(n2[2]) * scale < 1e-3 * Math.hypot(n2[0], n2[1]) || Math.abs(n3[2]) * scale < 1e-3 * Math.hypot(n3[0], n3[1])) return null;
  const f2 = -((n2[0] * n3[0] - (n2[0] * n3[2] + n2[2] * n3[0]) * u0 + n2[2] * n3[2] * u0 * u0)
    + (n2[1] * n3[1] - (n2[1] * n3[2] + n2[2] * n3[1]) * v0 + n2[2] * n3[2] * v0 * v0)) / (n2[2] * n3[2]);
  // A phone camera has a focal length of roughly 0.5x to 3x the image size.
  if (!(f2 > (0.4 * scale) ** 2 && f2 < (4 * scale) ** 2)) return null;
  const f = Math.sqrt(f2);
  // |A^-1 n|^2 with A = [[f, 0, u0], [0, f, v0], [0, 0, 1]].
  const norm = (n) => ((n[0] - u0 * n[2]) / f) ** 2 + ((n[1] - v0 * n[2]) / f) ** 2 + n[2] ** 2;
  const r = Math.sqrt(norm(n2) / norm(n3));
  return Number.isFinite(r) && r > 0 ? r : null;
}

/**
 * Output size for a quad. The aspect ratio comes from perspectiveAspect() when
 * the image size is known and the estimate is sane, otherwise from the longer
 * of each pair of opposite sides. The long side follows the longest measured
 * edge, capped at `maxSide`. Never enlarges.
 */
export function outputSize(q, maxSide = MAX_OUTPUT_SIDE, image = null) {
  let w = Math.max(dist(q[0], q[1]), dist(q[3], q[2]));
  let h = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  const est = image ? perspectiveAspect(q, image.width, image.height) : null;
  // Trust the 3D estimate only when it does not disagree wildly with the edges.
  if (est && est / (w / h) > 0.6 && est / (w / h) < 1.67) {
    const long = Math.max(w, h);
    if (est >= 1) { w = long; h = long / est; } else { h = long; w = long * est; }
  }
  const s = Math.min(1, maxSide / Math.max(w, h, 1));
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/** Solves a linear system A x = b (n x n, row-major) with partial pivoting. Returns null if singular. */
function solveLinear(A, b, n) {
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      if (!f) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/**
 * Homography H (3x3, row-major, H[8] = 1) that maps each `src[i]` onto `dst[i]`.
 * Returns null for degenerate input (three points on a line).
 */
export function solveHomography(src, dst) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solveLinear(A, b, 8);
  if (!h || h.some((n) => !Number.isFinite(n))) return null;
  return Float64Array.from([...h, 1]);
}

/** Applies a homography to one point. */
export function applyHomography(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

/**
 * Perspective warp: samples the quadrilateral `quad` of the RGBA image `src`
 * ({ data, width, height }) into a flat outW x outH image, bilinear filtering,
 * edges clamped. Returns a Uint8ClampedArray of outW * outH * 4 bytes.
 */
export function warpQuad(src, quad, outW, outH) {
  const H = solveHomography([[0, 0], [outW, 0], [outW, outH], [0, outH]], quad);
  if (!H) throw new Error('degenerate quad');
  const out = new Uint8ClampedArray(outW * outH * 4);
  const { data, width: sw, height: sh } = src;
  const maxX = sw - 1;
  const maxY = sh - 1;
  let o = 0;
  for (let y = 0; y < outH; y++) {
    const py = y + 0.5;
    // Row start and per-pixel increments of the projective numerators/denominator.
    let nx = H[1] * py + H[2] + H[0] * 0.5;
    let ny = H[4] * py + H[5] + H[3] * 0.5;
    let dw = H[7] * py + H[8] + H[6] * 0.5;
    for (let x = 0; x < outW; x++) {
      // Pixel centres sit at .5: shift back to array indices.
      let u = nx / dw - 0.5;
      let v = ny / dw - 0.5;
      if (u < 0) u = 0; else if (u > maxX) u = maxX;
      if (v < 0) v = 0; else if (v > maxY) v = maxY;
      const x0 = u | 0;
      const y0 = v | 0;
      const x1 = x0 < maxX ? x0 + 1 : x0;
      const y1 = y0 < maxY ? y0 + 1 : y0;
      const fx = u - x0;
      const fy = v - y0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      out[o] = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
      out[o + 1] = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
      out[o + 2] = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
      out[o + 3] = 255;
      o += 4;
      nx += H[0];
      ny += H[3];
      dw += H[6];
    }
  }
  return out;
}

/** Rotates an RGBA image by a multiple of 90 degrees clockwise. */
export function rotateRgba(data, width, height, quarterTurns) {
  const q = ((quarterTurns % 4) + 4) % 4;
  if (q === 0) return { data, width, height };
  const w2 = q % 2 ? height : width;
  const h2 = q % 2 ? width : height;
  const out = new Uint8ClampedArray(data.length);
  const src = new Uint32Array(data.buffer, data.byteOffset, width * height);
  const dst = new Uint32Array(out.buffer);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let nx;
      let ny;
      if (q === 1) { nx = height - 1 - y; ny = x; } else if (q === 2) { nx = width - 1 - x; ny = height - 1 - y; } else { nx = y; ny = width - 1 - x; }
      dst[ny * w2 + nx] = src[y * width + x];
    }
  }
  return { data: out, width: w2, height: h2 };
}
