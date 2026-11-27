// Page filters for the scanner. Pure functions on RGBA typed arrays (no canvas),
// so they run in a Worker and in Node tests.
//
//   original   unchanged
//   enhanced   background flattening + white balance: the paper becomes white,
//              shadows and colour casts fade, text and drawings stay crisp
//   gray       luminance only
//   bw         black and white with an adaptive (local mean) threshold computed
//              from an integral image, so uneven light does not black out a corner

export const FILTERS = ['original', 'enhanced', 'gray', 'bw'];
export const DEFAULT_FILTER = 'enhanced';

/** Luminance (Rec. 601) of an RGBA image as bytes. */
export function toGray(rgba, width, height) {
  const n = width * height;
  const out = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) out[i] = (rgba[j] * 299 + rgba[j + 1] * 587 + rgba[j + 2] * 114 + 500) / 1000;
  return out;
}

/** Summed-area table with one extra row and column of zeros: (w + 1) * (h + 1) entries. */
export function integralImage(gray, width, height) {
  const W = width + 1;
  // 255 * 2400 * 3400 fits comfortably in 32 bits; larger inputs use doubles.
  const ii = width * height * 255 < 4e9 ? new Uint32Array(W * (height + 1)) : new Float64Array(W * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += gray[y * width + x];
      ii[(y + 1) * W + x + 1] = ii[y * W + x + 1] + row;
    }
  }
  return ii;
}

/**
 * Bradley-Roth adaptive threshold: a pixel is black when it is at least `t`
 * darker than the mean of the window around it. Returns 0 / 255 bytes.
 */
export function adaptiveThreshold(gray, width, height, { window = 0, t = 0.15 } = {}) {
  const win = window || Math.max(15, Math.round(Math.max(width, height) / 24) | 1);
  const r = win >> 1;
  const ii = integralImage(gray, width, height);
  const W = width + 1;
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(height, y + r + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width, x + r + 1);
      const count = (x1 - x0) * (y1 - y0);
      const sum = ii[y1 * W + x1] - ii[y0 * W + x1] - ii[y1 * W + x0] + ii[y0 * W + x0];
      out[y * width + x] = gray[y * width + x] * count <= sum * (1 - t) ? 0 : 255;
    }
  }
  return out;
}

/**
 * Estimates the paper colour around every pixel: per block a bright percentile
 * of each channel (the paper, not the ink), spread to neighbours (so blocks full
 * of ink or a picture borrow from the paper around them), smoothed, then
 * bilinearly interpolated back to full size on demand.
 * Returns { grid, gw, gh, block } with grid = Float32Array(gw * gh * 3).
 */
export function estimateBackground(rgba, width, height) {
  const block = Math.max(8, Math.round(Math.max(width, height) / 48));
  const gw = Math.ceil(width / block);
  const gh = Math.ceil(height / block);
  const grid = new Float32Array(gw * gh * 3);
  const lumHist = new Uint32Array(256);
  for (let by = 0; by < gh; by++) {
    for (let bx = 0; bx < gw; bx++) {
      lumHist.fill(0);
      const xEnd = Math.min(width, (bx + 1) * block);
      const yEnd = Math.min(height, (by + 1) * block);
      let n = 0;
      for (let y = by * block; y < yEnd; y++) {
        for (let x = bx * block, i = (y * width + x) * 4; x < xEnd; x++, i += 4) {
          lumHist[(rgba[i] * 299 + rgba[i + 1] * 587 + rgba[i + 2] * 114) / 1000 | 0]++;
          n++;
        }
      }
      // Brightness at the 90th percentile; the paper colour is the mean of pixels at least that bright.
      let acc = 0;
      let cut = 255;
      for (; cut > 0; cut--) { acc += lumHist[cut]; if (acc >= n * 0.1) break; }
      let r = 0; let g = 0; let b = 0; let k = 0;
      for (let y = by * block; y < yEnd; y++) {
        for (let x = bx * block, i = (y * width + x) * 4; x < xEnd; x++, i += 4) {
          if ((rgba[i] * 299 + rgba[i + 1] * 587 + rgba[i + 2] * 114) / 1000 >= cut) { r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; k++; }
        }
      }
      const o = (by * gw + bx) * 3;
      grid[o] = r / k; grid[o + 1] = g / k; grid[o + 2] = b / k;
    }
  }
  // Grey-level dilation (3x3 max of brightness): a block covered by a heading or a photo takes its paper colour from a neighbour.
  const lum = (o) => grid[o] * 0.299 + grid[o + 1] * 0.587 + grid[o + 2] * 0.114;
  const dil = new Float32Array(grid.length);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      let best = (y * gw + x) * 3;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy;
          const xx = x + dx;
          if (yy < 0 || xx < 0 || yy >= gh || xx >= gw) continue;
          const o = (yy * gw + xx) * 3;
          if (lum(o) > lum(best)) best = o;
        }
      }
      const o = (y * gw + x) * 3;
      dil[o] = grid[best]; dil[o + 1] = grid[best + 1]; dil[o + 2] = grid[best + 2];
    }
  }
  // Two 3x3 mean passes for a smooth background.
  let cur = dil;
  for (let pass = 0; pass < 2; pass++) {
    const nxt = new Float32Array(cur.length);
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        let r = 0; let g = 0; let b = 0; let k = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const yy = y + dy;
            const xx = x + dx;
            if (yy < 0 || xx < 0 || yy >= gh || xx >= gw) continue;
            const o = (yy * gw + xx) * 3;
            r += cur[o]; g += cur[o + 1]; b += cur[o + 2]; k++;
          }
        }
        const o = (y * gw + x) * 3;
        nxt[o] = r / k; nxt[o + 1] = g / k; nxt[o + 2] = b / k;
      }
    }
    cur = nxt;
  }
  return { grid: cur, gw, gh, block };
}

/**
 * "Enhanced": divides every pixel by the local paper colour (flattens light,
 * removes colour casts), then maps paper to white and ink to near black.
 */
export function enhance(rgba, width, height) {
  const { grid, gw, gh, block } = estimateBackground(rgba, width, height);
  const out = new Uint8ClampedArray(width * height * 4);
  // Tone curve on the ratio pixel / paper: >= 0.84 is paper (white), <= 0.2 is ink (black).
  const curve = new Uint8ClampedArray(1025);
  for (let i = 0; i <= 1024; i++) {
    const v = Math.min(1, Math.max(0, (i / 1024 - 0.2) / (0.84 - 0.2)));
    curve[i] = Math.round(255 * Math.pow(v, 1.35));
  }
  const bg = new Float32Array(3);
  for (let y = 0; y < height; y++) {
    const gy = Math.min(gh - 1, Math.max(0, (y + 0.5) / block - 0.5));
    const y0 = Math.floor(gy);
    const y1 = Math.min(gh - 1, y0 + 1);
    const fy = gy - y0;
    for (let x = 0; x < width; x++) {
      const gx = Math.min(gw - 1, Math.max(0, (x + 0.5) / block - 0.5));
      const x0 = Math.floor(gx);
      const x1 = Math.min(gw - 1, x0 + 1);
      const fx = gx - x0;
      const a = (y0 * gw + x0) * 3;
      const b = (y0 * gw + x1) * 3;
      const c = (y1 * gw + x0) * 3;
      const d = (y1 * gw + x1) * 3;
      for (let k = 0; k < 3; k++) {
        bg[k] = (grid[a + k] * (1 - fx) + grid[b + k] * fx) * (1 - fy) + (grid[c + k] * (1 - fx) + grid[d + k] * fx) * fy;
      }
      const i = (y * width + x) * 4;
      for (let k = 0; k < 3; k++) {
        const ratio = rgba[i + k] / Math.max(24, bg[k]);
        out[i + k] = curve[Math.min(1024, (ratio * 1024) | 0)];
      }
      out[i + 3] = 255;
    }
  }
  return out;
}

/** Applies a named filter. Returns RGBA bytes (the input itself for "original"). */
export function applyFilter(rgba, width, height, name) {
  if (name === 'enhanced') return enhance(rgba, width, height);
  if (name === 'gray' || name === 'bw') {
    let g = toGray(rgba, width, height);
    if (name === 'bw') g = adaptiveThreshold(g, width, height);
    const out = new Uint8ClampedArray(width * height * 4);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) { out[j] = out[j + 1] = out[j + 2] = g[i]; out[j + 3] = 255; }
    return out;
  }
  return rgba;
}
