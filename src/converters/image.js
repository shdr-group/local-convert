// Raster images through the browser's own decoders and a canvas.
// Re-encoding drops all metadata (EXIF, GPS, camera data); orientation is applied first.

import { register } from '../registry.js';
import { ConvertError } from '../util.js';
import { outName } from '../util.js';
import { encodeImage, IMAGE_OPTIONS, METADATA_NOTE, fitSize } from '../lib/raster.js';
import { imageSize, checkPixels } from '../lib/inspect.js';
import { readHead, getFormat } from '../formats.js';

const OUT = ['png', 'jpeg', 'webp', 'bmp', 'ico'];

async function decodeBitmap(blob, format, ctx) {
  checkPixelsFromHeader(await readHead(blob, 262144), format);
  try {
    return await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    if (ctx.env === 'worker') throw new ConvertError('needsMain');
    return decodeWithImg(new Blob([blob], { type: getFormat(format)?.mime || '' }), format);
  }
}

function checkPixelsFromHeader(head, format) {
  const s = imageSize(head, format);
  if (s) checkPixels(s.width, s.height);
}

/** Main-thread fallback: <img> never runs scripts in SVG and never loads external resources. */
async function decodeWithImg(blob, format) {
  if (typeof Image === 'undefined') throw new ConvertError('needsMain');
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    try { await img.decode(); } catch { throw new ConvertError('cannotDecode', { format: format.toUpperCase() }); }
    return img;
  } finally {
    // The decoded image stays usable after the URL is revoked.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

register({
  id: 'image',
  from: ['png', 'jpeg', 'webp', 'gif', 'bmp', 'ico', 'avif'],
  to: OUT,
  sameFormat: true,
  env: 'any',
  note: METADATA_NOTE,
  workerCheck: () => typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function',
  options: IMAGE_OPTIONS,
  async convert(input, target, opts, ctx) {
    const bmp = await decodeBitmap(input.blob, input.format, ctx);
    const w = bmp.width || bmp.naturalWidth;
    const h = bmp.height || bmp.naturalHeight;
    if (!w || !h) throw new ConvertError('cannotDecode', { format: input.format.toUpperCase() });
    checkPixels(w, h);
    ctx.progress(0.5);
    const blob = await encodeImage(bmp, w, h, target, opts);
    if (bmp.close) bmp.close();
    return [{ name: outName(input.name, target === 'jpeg' ? 'jpg' : target), blob }];
  },
});

function svgSize(text) {
  const tag = /<svg\b[^>]*>/i.exec(text);
  if (!tag) return null;
  const num = (name) => {
    const m = new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)\\s*(px)?\\s*["']`, 'i').exec(tag[0]);
    return m ? parseFloat(m[1]) : 0;
  };
  let w = num('width');
  let h = num('height');
  const vb = /\sviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i.exec(tag[0]);
  if ((!w || !h) && vb) {
    const vw = parseFloat(vb[1]);
    const vh = parseFloat(vb[2]);
    if (w && !h) h = (w * vh) / vw;
    else if (h && !w) w = (h * vw) / vh;
    else { w = vw; h = vh; }
  }
  return w > 0 && h > 0 ? { width: w, height: h } : null;
}

register({
  id: 'image-svg',
  from: ['svg'],
  to: OUT,
  note: METADATA_NOTE,
  env: 'main',
  options: [
    { id: 'svgWidth', type: 'number', min: 0, max: 16384, step: 1, default: 0, targets: ['png', 'jpeg', 'webp', 'bmp'],
      label: { en: 'Output width, px (0 = as drawn)', uz: 'Natija eni, px (0 = asl)', ru: 'Ширина результата, px (0 = как в файле)' } },
    ...IMAGE_OPTIONS.filter((o) => o.id === 'quality' || o.id === 'background'),
  ],
  async convert(input, target, opts) {
    const text = await input.blob.slice(0, 65536).text();
    let size = svgSize(text) || { width: 1024, height: 1024 };
    // Only render it as an image: the SVG is never inserted into the page.
    const img = await decodeWithImg(new Blob([input.blob], { type: 'image/svg+xml' }), 'svg');
    const want = Number(opts.svgWidth) || 0;
    if (want > 0) size = { width: want, height: Math.max(1, Math.round((want * size.height) / size.width)) };
    else if (size.width < 16 || size.height < 16) size = fitSize(size.width, size.height, 512, 512, true);
    const w = Math.round(size.width);
    const h = Math.round(size.height);
    checkPixels(w, h);
    const blob = await encodeImage(img, w, h, target, { ...opts, upscale: true, maxWidth: w, maxHeight: h });
    return [{ name: outName(input.name, target === 'jpeg' ? 'jpg' : target), blob }];
  },
});
