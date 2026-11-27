// Scanner image work that needs a canvas: decoding photos, detection, the
// perspective warp, filters, encoding and the PDF. Runs in the scan Worker
// (OffscreenCanvas) and, as a fallback, on the main thread.
//
// Photos are decoded with createImageBitmap(..., { imageOrientation: 'from-image' })
// so EXIF orientation is honoured, and every output is re-encoded from pixels,
// so no EXIF/GPS metadata survives.

import { makeCanvas, canvasToBlob } from '../lib/raster.js';
import { imageSize, checkPixels } from '../lib/inspect.js';
import { readHead, detectFormat } from '../formats.js';
import { ConvertError } from '../util.js';
import { detectPage, DETECT_SIDE } from './detect.js';
import { outputSize, warpQuad, clampQuad, isConvex, MAX_OUTPUT_SIDE } from './geometry.js';
import { applyFilter, FILTERS } from './filters.js';
import { pageLayout } from './layout.js';

/** Longest side of the photo shown in the corner editor. */
export const PREVIEW_SIDE = 1600;

async function decode(blob) {
  const head = await readHead(blob, 262144);
  const fmt = detectFormat(head, '');
  if (fmt) {
    const s = imageSize(head, fmt.id);
    if (s) checkPixels(s.width, s.height);
  }
  let bmp;
  try {
    bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    throw new ConvertError('cannotDecode', { format: fmt ? fmt.label : 'image' });
  }
  checkPixels(bmp.width, bmp.height);
  return bmp;
}

function drawScaled(src, w, h, sw = src.width, sh = src.height) {
  const c = makeCanvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, sw, sh, 0, 0, w, h);
  return c;
}

const fit = (w, h, side) => {
  const s = Math.min(1, side / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)), s };
};

/**
 * Opens a photo: size, a downscaled JPEG preview for the corner editor and the
 * detected page corners (in full-resolution pixels).
 */
export async function loadPhoto({ blob }) {
  const bmp = await decode(blob);
  try {
    const { width, height } = bmp;
    const p = fit(width, height, PREVIEW_SIDE);
    const preview = await canvasToBlob(drawScaled(bmp, p.w, p.h), 'image/jpeg', 0.88);
    const d = fit(width, height, DETECT_SIDE);
    const small = drawScaled(bmp, d.w, d.h).getContext('2d', { willReadFrequently: true }).getImageData(0, 0, d.w, d.h);
    const found = detectPage(small.data, d.w, d.h);
    const quad = found.quad.map(([x, y]) => [x * (width / d.w), y * (height / d.h)]);
    return { width, height, preview, quad: clampQuad(quad, width, height), found: found.found };
  } finally {
    bmp.close?.();
  }
}

/**
 * Flattens the page inside `quad` into a rectangle (long side <= MAX_OUTPUT_SIDE).
 * Returns the unfiltered page as a high-quality JPEG plus its size.
 */
export async function warpPhoto({ blob, quad }) {
  const bmp = await decode(blob);
  try {
    const q = clampQuad(quad, bmp.width, bmp.height);
    if (!isConvex(q)) throw new ConvertError('scanBadCorners');
    const out = outputSize(q, MAX_OUTPUT_SIDE, { width: bmp.width, height: bmp.height });
    // Sampling a 12 MP photo for a 2400 px page: pre-scale the source so it is
    // at most ~1.5x the output (less memory, less aliasing than raw bilinear).
    const edge = Math.max(...q.map((p, i) => Math.hypot(p[0] - q[(i + 1) % 4][0], p[1] - q[(i + 1) % 4][1])));
    const s = Math.min(1, (1.5 * Math.max(out.width, out.height)) / edge);
    const sw = Math.max(1, Math.round(bmp.width * s));
    const sh = Math.max(1, Math.round(bmp.height * s));
    const sq = q.map(([x, y]) => [x * (sw / bmp.width), y * (sh / bmp.height)]);
    const src = drawScaled(bmp, sw, sh).getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sw, sh);
    bmp.close?.();
    const pixels = warpQuad(src, sq, out.width, out.height);
    const c = makeCanvas(out.width, out.height);
    c.getContext('2d').putImageData(new ImageData(pixels, out.width, out.height), 0, 0);
    const base = await canvasToBlob(c, 'image/jpeg', 0.95);
    return { base, width: out.width, height: out.height };
  } finally {
    bmp.close?.();
  }
}

/**
 * Renders a page: filter, rotation (quarter turns clockwise), optional
 * downscale, encoding. `type` is 'jpeg' or 'png'.
 */
export async function renderPage({ base, filter = 'enhanced', rotation = 0, maxSide = 0, type = 'jpeg', quality = 0.9 }) {
  if (!FILTERS.includes(filter)) filter = 'original';
  const bmp = await decode(base);
  let w = bmp.width;
  let h = bmp.height;
  if (maxSide > 0) ({ w, h } = fit(w, h, maxSide));
  const c = drawScaled(bmp, w, h);
  bmp.close?.();
  const g = c.getContext('2d', { willReadFrequently: true });
  if (filter !== 'original') {
    const img = g.getImageData(0, 0, w, h);
    img.data.set(applyFilter(img.data, w, h, filter));
    g.putImageData(img, 0, 0);
  }
  const q = ((rotation % 4) + 4) % 4;
  let out = c;
  if (q) {
    const rw = q % 2 ? h : w;
    const rh = q % 2 ? w : h;
    out = makeCanvas(rw, rh);
    const rg = out.getContext('2d');
    rg.translate(rw / 2, rh / 2);
    rg.rotate((q * Math.PI) / 2);
    rg.drawImage(c, -w / 2, -h / 2);
  }
  const mime = type === 'png' ? 'image/png' : 'image/jpeg';
  const blob = await canvasToBlob(out, mime, type === 'png' ? undefined : quality);
  return { blob, width: out.width, height: out.height };
}

/**
 * Builds the PDF from rendered pages [{ blob, type, width, height }].
 * opts: pageSize 'a4' | 'letter' | 'fit', margin 'none' | 'small'.
 */
export async function buildPdf({ pages, pageSize, margin }, loadLib) {
  const lib = await loadLib('pdflib');
  const doc = await lib.PDFDocument.create();
  doc.setProducer('LocalConvert');
  doc.setCreator('LocalConvert');
  doc.setTitle('Scan');
  for (const p of pages) {
    const bytes = new Uint8Array(await p.blob.arrayBuffer());
    const img = p.type === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    const L = pageLayout(img.width, img.height, { pageSize, margin });
    const page = doc.addPage([L.pageW, L.pageH]);
    page.drawImage(img, { x: L.x, y: L.y, width: L.w, height: L.h });
  }
  return new Blob([await doc.save()], { type: 'application/pdf' });
}
