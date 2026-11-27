import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  solveHomography, applyHomography, warpQuad, orderQuad, isConvex, outputSize, fullQuad, rotateRgba, MAX_OUTPUT_SIDE, perspectiveAspect,
} from '../src/scan/geometry.js';
import { detectPage } from '../src/scan/detect.js';
import { adaptiveThreshold, toGray, applyFilter, enhance, integralImage } from '../src/scan/filters.js';
import { pageLayout } from '../src/scan/layout.js';

// ---------- synthetic photos

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

/**
 * A "photo" of a sheet of paper: dark textured table, the page as `quad`, a
 * shadow gradient across the page, dark text lines, sensor noise.
 */
function scene(W, H, quad, { seed = 1, noise = 8, shadow = 0.35, page = [236, 232, 222], table = [70, 58, 48] } = {}) {
  const rand = rng(seed);
  const data = new Uint8ClampedArray(W * H * 4);
  const toPage = solveHomography(quad, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [u, v] = applyHomography(toPage, x + 0.5, y + 0.5);
      let c;
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
        const light = 1 - shadow * u * (0.4 + 0.6 * v); // darker towards the right/bottom
        const line = Math.floor(v * 24);
        const isText = v > 0.12 && v < 0.88 && line % 2 === 0 && u > 0.1 && u < (line % 6 === 0 ? 0.55 : 0.9) && (v * 24 - line) > 0.25 && (v * 24 - line) < 0.75;
        c = isText ? [35, 35, 40] : page.map((p) => p * light);
      } else {
        const tex = 14 * Math.sin(x / 7) * Math.cos(y / 11) + 10 * Math.sin((x + y) / 23);
        c = table.map((p) => p + tex);
      }
      const n = (rand() - 0.5) * 2 * noise;
      const i = (y * W + x) * 4;
      data[i] = c[0] + n; data[i + 1] = c[1] + n; data[i + 2] = c[2] + n; data[i + 3] = 255;
    }
  }
  return data;
}

const maxCornerError = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1])));

// ---------- geometry

test('homography maps the four corners exactly', () => {
  const src = [[0, 0], [400, 0], [400, 300], [0, 300]];
  const dst = [[37.5, 21], [390, 60.25], [352, 410], [12, 333]];
  const H = solveHomography(src, dst);
  for (let i = 0; i < 4; i++) {
    const [u, v] = applyHomography(H, ...src[i]);
    assert.ok(Math.abs(u - dst[i][0]) < 1e-6 && Math.abs(v - dst[i][1]) < 1e-6, `corner ${i}: ${u},${v}`);
  }
  assert.equal(solveHomography(src, [[0, 0], [1, 1], [2, 2], [3, 3]]), null, 'collinear points are refused');
});

test('orderQuad, convexity, fullQuad and the output size cap', () => {
  const q = orderQuad([[300, 290], [10, 20], [20, 300], [310, 5]]);
  assert.deepEqual(q, [[10, 20], [310, 5], [300, 290], [20, 300]]);
  assert.ok(isConvex(q));
  assert.ok(!isConvex([[0, 0], [100, 100], [100, 0], [0, 100]]), 'bow-tie is not convex');
  assert.deepEqual(fullQuad(100, 50, 0.1), [[10, 5], [90, 5], [90, 45], [10, 45]]);
  const big = outputSize([[0, 0], [6000, 0], [6000, 4000], [0, 4000]]);
  assert.equal(Math.max(big.width, big.height), MAX_OUTPUT_SIDE);
  assert.equal(big.width / big.height, 1.5);
  assert.deepEqual(outputSize([[0, 0], [210, 0], [210, 297], [0, 297]]), { width: 210, height: 297 }, 'never enlarges');
});

test('true page proportions are recovered from a perspective photo', () => {
  // An A4 sheet (210 x 297) seen by a pinhole camera from several tilted viewpoints.
  const W = 4000;
  const H = 3000;
  const f = 1.1 * W;
  const project = (rx, ry, rz, dist, shift = [0, 0]) => [[0, 0], [210, 0], [210, 297], [0, 297]].map(([x, y]) => {
    let p = [x - 105 + shift[0], y - 148.5 + shift[1], 0];
    const rot = (a, i, j) => { const c = Math.cos(a); const s = Math.sin(a); const q = p.slice(); q[i] = c * p[i] - s * p[j]; q[j] = s * p[i] + c * p[j]; p = q; };
    rot(rx, 1, 2); rot(ry, 0, 2); rot(rz, 0, 1);
    return [W / 2 + (f * p[0]) / (p[2] + dist), H / 2 + (f * p[1]) / (p[2] + dist)];
  });
  for (const [rx, ry, rz, shift] of [[0.5, 0.15, 0.1, [0, 0]], [-0.35, 0.3, -0.2, [30, -20]], [0.7, -0.1, 0.05, [-40, 10]]]) {
    const q = project(rx, ry, rz, 420, shift);
    const est = perspectiveAspect(q, W, H);
    assert.ok(est && Math.abs(est - 210 / 297) < 0.015, `aspect ${est} for tilt ${rx},${ry}`);
    const size = outputSize(q, 2400, { width: W, height: H });
    assert.ok(Math.abs(size.width / size.height - 210 / 297) < 0.02, JSON.stringify(size));
  }
  // A straight-on view has no vanishing point: no estimate, edge lengths are used.
  assert.equal(perspectiveAspect([[100, 100], [310, 100], [310, 397], [100, 397]], W, H), null);
});

test('warp of a skewed rectangle returns the flat rectangle', () => {
  // A flat 200x140 test card with a 4-colour checker, projected into a photo with a known homography.
  const cw = 200;
  const ch = 140;
  const card = (u, v) => ((Math.floor(u / 25) + Math.floor(v / 35)) % 2 ? [220, 40, 40] : [30, 90, 210]);
  const W = 360;
  const H = 300;
  const quad = [[60, 40], [310, 70], [290, 260], [40, 230]];
  const toCard = solveHomography(quad, [[0, 0], [cw, 0], [cw, ch], [0, ch]]);
  const photo = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [u, v] = applyHomography(toCard, x + 0.5, y + 0.5);
      const c = u >= 0 && u < cw && v >= 0 && v < ch ? card(u, v) : [0, 0, 0];
      photo.set([...c, 255], (y * W + x) * 4);
    }
  }
  const out = warpQuad({ data: photo, width: W, height: H }, quad, cw, ch);
  let bad = 0;
  let total = 0;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      // Skip a 2 px band around checker edges, where resampling blurs by design.
      const nearEdge = [x % 25, y % 35].some((m, k) => m < 2 || m > (k ? 33 : 23)) || x < 2 || y < 2 || x > cw - 3 || y > ch - 3;
      if (nearEdge) continue;
      const want = card(x + 0.5, y + 0.5);
      const i = (y * cw + x) * 4;
      const err = Math.max(Math.abs(out[i] - want[0]), Math.abs(out[i + 1] - want[1]), Math.abs(out[i + 2] - want[2]));
      total++;
      if (err > 40) bad++;
    }
  }
  assert.ok(bad / total < 0.01, `${bad} of ${total} pixels off by more than 40`);
});

test('rotateRgba turns by quarter turns', () => {
  // 2x1 image: red, green.
  const img = Uint8ClampedArray.from([255, 0, 0, 255, 0, 255, 0, 255]);
  const r = rotateRgba(img, 2, 1, 1);
  assert.equal(r.width, 1); assert.equal(r.height, 2);
  assert.deepEqual([...r.data], [255, 0, 0, 255, 0, 255, 0, 255]);
  const l = rotateRgba(img, 2, 1, -1);
  assert.deepEqual([...l.data], [0, 255, 0, 255, 255, 0, 0, 255]);
  assert.deepEqual([...rotateRgba(img, 2, 1, 2).data], [0, 255, 0, 255, 255, 0, 0, 255]);
});

// ---------- detection

const CASES = [
  { name: 'upright page', W: 480, H: 640, quad: [[70, 60], [410, 60], [410, 590], [70, 590]] },
  { name: 'rotated about 12 degrees', W: 640, H: 480, quad: [[150, 40], [520, 118], [470, 440], [100, 362]] },
  { name: 'perspective skew', W: 600, H: 800, quad: [[140, 90], [470, 120], [560, 740], [40, 700]] },
  { name: 'strong shadow and noise', W: 900, H: 1200, quad: [[120, 160], [780, 100], [820, 1100], [90, 1060]], opts: { shadow: 0.5, noise: 18, seed: 7 } },
  { name: 'large 12 MP-like aspect, small page', W: 1600, H: 1200, quad: [[500, 250], [1150, 300], [1100, 1000], [450, 950]], opts: { seed: 3 } },
];

for (const c of CASES) {
  test(`detection finds the page: ${c.name}`, () => {
    const img = scene(c.W, c.H, c.quad, c.opts);
    const r = detectPage(img, c.W, c.H);
    assert.ok(r.found, 'page found');
    const err = maxCornerError(r.quad, c.quad);
    const tol = 0.015 * Math.max(c.W, c.H);
    assert.ok(err < tol, `corner error ${err.toFixed(1)} px > ${tol} px; got ${JSON.stringify(r.quad.map((p) => p.map(Math.round)))}`);
  });
}

test('detection falls back on a blank image and on pure noise', () => {
  const W = 400;
  const H = 300;
  const blank = new Uint8ClampedArray(W * H * 4).fill(200);
  const r = detectPage(blank, W, H);
  assert.equal(r.found, false);
  assert.deepEqual(r.quad, fullQuad(W, H, 0.04));
  const rand = rng(5);
  const noise = new Uint8ClampedArray(W * H * 4).map((v, i) => (i % 4 === 3 ? 255 : rand() * 255));
  assert.equal(detectPage(noise, W, H).found, false);
});

test('detection result is always a usable convex quad inside the image', () => {
  for (const seed of [11, 12, 13]) {
    const rand = rng(seed);
    const W = 320;
    const H = 240;
    // Random blobs: whatever is "found" must still be convex and inside the frame.
    const img = new Uint8ClampedArray(W * H * 4);
    const cx = rand() * W; const cy = rand() * H; const rad = 40 + rand() * 80;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const v = Math.hypot(x - cx, y - cy) < rad ? 230 : 40;
      img.set([v, v, v, 255], (y * W + x) * 4);
    }
    const r = detectPage(img, W, H);
    assert.ok(isConvex(r.quad));
    for (const [x, y] of r.quad) assert.ok(x >= 0 && x <= W && y >= 0 && y <= H);
  }
});

// ---------- filters

test('adaptive threshold separates dark text from an unevenly lit background', () => {
  const W = 300;
  const H = 200;
  const gray = new Uint8Array(W * H);
  const isText = (x, y) => y % 20 >= 8 && y % 20 < 12 && x % 30 < 22 && x > 15 && x < W - 15;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const bg = 90 + 150 * (x / W) * (0.5 + 0.5 * y / H); // 90 .. 240
    gray[y * W + x] = isText(x, y) ? bg * 0.45 : bg;
  }
  const bw = adaptiveThreshold(gray, W, H);
  let textBlack = 0; let textN = 0; let bgWhite = 0; let bgN = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (isText(x, y)) { textN++; if (bw[y * W + x] === 0) textBlack++; } else { bgN++; if (bw[y * W + x] === 255) bgWhite++; }
  }
  assert.ok(textBlack / textN > 0.97, `text black ${(100 * textBlack / textN).toFixed(1)}%`);
  assert.ok(bgWhite / bgN > 0.98, `background white ${(100 * bgWhite / bgN).toFixed(1)}%`);
  // Integral image corner value is the total.
  const ii = integralImage(Uint8Array.from([1, 2, 3, 4]), 2, 2);
  assert.equal(ii[ii.length - 1], 10);
});

test('enhanced filter whitens shadowed paper and keeps text dark', () => {
  const W = 240;
  const H = 320;
  const img = scene(W, H, [[0, 0], [W, 0], [W, H], [0, H]], { shadow: 0.55, noise: 4, page: [225, 215, 190] });
  const out = enhance(img, W, H);
  const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  // Paper in the bright corner and deep in the shadow both end up near white.
  for (const [x, y] of [[10, 10], [W - 8, H - 30], [W - 8, 20]]) {
    const i = (y * W + x) * 4;
    assert.ok(lum(out, i) > 235, `paper at ${x},${y} is ${lum(out, i).toFixed(0)} (was ${lum(img, i).toFixed(0)})`);
    assert.ok(Math.abs(out[i] - out[i + 2]) < 12, 'colour cast removed');
  }
  // A text pixel stays dark.
  const ty = Math.round(H * (4.5 / 24));
  const i = (ty * W + Math.round(W * 0.3)) * 4;
  assert.ok(lum(out, i) < 60, `text is ${lum(out, i).toFixed(0)}`);
  const g = applyFilter(img, W, H, 'gray');
  assert.ok(g[0] === g[1] && g[1] === g[2]);
  assert.equal(applyFilter(img, W, H, 'original'), img);
  assert.deepEqual(new Set(applyFilter(img, W, H, 'bw').filter((v, k) => k % 4 === 0)), new Set([0, 255]));
  assert.equal(toGray(Uint8ClampedArray.from([255, 255, 255, 255]), 1, 1)[0], 255);
});

// ---------- PDF page layout

test('PDF layout keeps the image inside the page and its margins', () => {
  for (const pageSize of ['a4', 'letter', 'fit']) {
    for (const margin of ['none', 'small']) {
      for (const [w, h] of [[2400, 3394], [3000, 2000], [500, 500]]) {
        const L = pageLayout(w, h, { pageSize, margin });
        const m = margin === 'small' ? 28.35 : 0;
        assert.ok(L.x >= m - 1e-6 && L.y >= m - 1e-6 && L.x + L.w <= L.pageW - m + 1e-6 && L.y + L.h <= L.pageH - m + 1e-6, `${pageSize}/${margin}/${w}x${h}`);
        assert.ok(Math.abs(L.w / L.h - w / h) < 1e-6, 'aspect ratio kept');
        if (pageSize === 'a4') assert.deepEqual([Math.min(L.pageW, L.pageH), Math.max(L.pageW, L.pageH)], [595.28, 841.89]);
        if (w > h && pageSize !== 'fit') assert.ok(L.pageW > L.pageH, 'landscape image gets a landscape page');
      }
    }
  }
});
