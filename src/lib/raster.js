// Canvas helpers shared by the image converters. Work on the main thread
// (HTMLCanvasElement) and in Workers (OffscreenCanvas).

import { ConvertError, LIMITS } from '../util.js';

export const hasOffscreen = () => typeof OffscreenCanvas !== 'undefined' && typeof OffscreenCanvas.prototype.convertToBlob === 'function';

export function makeCanvas(w, h) {
  if (hasOffscreen()) return new OffscreenCanvas(w, h);
  if (typeof document === 'undefined') throw new ConvertError('needsMain');
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export function canvasToBlob(canvas, type, quality) {
  if (canvas.convertToBlob) return canvas.convertToBlob({ type, quality });
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new ConvertError('encodeFailed'))), type, quality));
}

/** Fits (w,h) into (maxW,maxH) keeping the aspect ratio. 0 = no limit. */
export function fitSize(w, h, maxW = 0, maxH = 0, upscale = false) {
  let s = Infinity;
  if (maxW > 0) s = Math.min(s, maxW / w);
  if (maxH > 0) s = Math.min(s, maxH / h);
  if (s === Infinity) s = 1;
  if (!upscale) s = Math.min(1, s);
  if (!Number.isFinite(s) || s <= 0) s = 1;
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

function checkCanvasSize(w, h) {
  if (w > LIMITS.maxCanvasSide || h > LIMITS.maxCanvasSide || w * h > LIMITS.maxImagePixels) {
    throw new ConvertError('imageTooLarge', { width: w, height: h, maxMp: Math.round(LIMITS.maxImagePixels / 1e6) });
  }
}

function draw(src, w, h, background) {
  checkCanvasSize(w, h);
  const c = makeCanvas(w, h);
  const g = c.getContext('2d');
  if (background) { g.fillStyle = background; g.fillRect(0, 0, w, h); }
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, w, h);
  return c;
}

/** Encodes 24-bit BMP from RGBA pixels (alpha already flattened). */
export function encodeBmp(rgba, w, h) {
  const row = Math.ceil((w * 3) / 4) * 4;
  const size = 54 + row * h;
  const buf = new Uint8Array(size);
  const dv = new DataView(buf.buffer);
  buf[0] = 0x42; buf[1] = 0x4d;
  dv.setUint32(2, size, true);
  dv.setUint32(10, 54, true);
  dv.setUint32(14, 40, true);
  dv.setInt32(18, w, true);
  dv.setInt32(22, h, true);
  dv.setUint16(26, 1, true);
  dv.setUint16(28, 24, true);
  dv.setUint32(34, row * h, true);
  dv.setInt32(38, 2835, true);
  dv.setInt32(42, 2835, true);
  for (let y = 0; y < h; y++) {
    const dst = 54 + (h - 1 - y) * row;
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4;
      buf[dst + x * 3] = rgba[s + 2];
      buf[dst + x * 3 + 1] = rgba[s + 1];
      buf[dst + x * 3 + 2] = rgba[s];
    }
  }
  return new Blob([buf], { type: 'image/bmp' });
}

/** Packs PNG images into an .ico container (PNG-compressed entries). */
export function packIco(entries) {
  const head = new Uint8Array(6 + entries.length * 16);
  const dv = new DataView(head.buffer);
  dv.setUint16(2, 1, true);
  dv.setUint16(4, entries.length, true);
  let offset = head.length;
  entries.forEach((e, i) => {
    const o = 6 + i * 16;
    head[o] = e.size >= 256 ? 0 : e.size;
    head[o + 1] = e.size >= 256 ? 0 : e.size;
    dv.setUint16(o + 4, 1, true);
    dv.setUint16(o + 6, 32, true);
    dv.setUint32(o + 8, e.bytes.length, true);
    dv.setUint32(o + 12, offset, true);
    offset += e.bytes.length;
  });
  return new Blob([head, ...entries.map((e) => e.bytes)], { type: 'image/x-icon' });
}

const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

/**
 * Encodes a drawable (ImageBitmap, image element, canvas) to a raster format.
 * opts: quality (0-100), maxWidth, maxHeight, background, upscale.
 */
export async function encodeImage(src, srcW, srcH, target, opts = {}) {
  const quality = Math.min(100, Math.max(1, Number(opts.quality) || 90)) / 100;
  const { width, height } = fitSize(srcW, srcH, Number(opts.maxWidth) || 0, Number(opts.maxHeight) || 0, !!opts.upscale);
  const bg = opts.background || '#ffffff';

  if (target === 'ico') {
    const entries = [];
    for (const size of [16, 32, 48, 256]) {
      const c = makeCanvas(size, size);
      const g = c.getContext('2d');
      const s = Math.min(size / srcW, size / srcH);
      const w = Math.max(1, Math.round(srcW * s));
      const h = Math.max(1, Math.round(srcH * s));
      g.imageSmoothingQuality = 'high';
      g.drawImage(src, Math.floor((size - w) / 2), Math.floor((size - h) / 2), w, h);
      const blob = await canvasToBlob(c, 'image/png');
      entries.push({ size, bytes: new Uint8Array(await blob.arrayBuffer()) });
    }
    return packIco(entries);
  }
  if (target === 'bmp') {
    const c = draw(src, width, height, bg);
    const data = c.getContext('2d').getImageData(0, 0, width, height).data;
    return encodeBmp(data, width, height);
  }
  const mime = MIME[target];
  if (!mime) throw new ConvertError('unsupportedTarget', { detail: target });
  const c = draw(src, width, height, target === 'jpeg' ? bg : null);
  const blob = await canvasToBlob(c, mime, target === 'png' ? undefined : quality);
  if (!blob || blob.type !== mime) throw new ConvertError('encodeUnsupported', { format: target.toUpperCase() });
  return blob;
}

/** Wraps raw RGBA pixels as a drawable canvas. */
export function rgbaCanvas(rgba, w, h) {
  checkCanvasSize(w, h);
  const c = makeCanvas(w, h);
  const g = c.getContext('2d');
  const img = g.createImageData(w, h);
  img.data.set(rgba.subarray ? rgba.subarray(0, w * h * 4) : rgba);
  g.putImageData(img, 0, 0);
  return c;
}

/** Standard image options shared by all raster outputs. */
export const IMAGE_OPTIONS = [
  { id: 'quality', type: 'range', min: 10, max: 100, step: 1, default: 90, targets: ['jpeg', 'webp'],
    label: { en: 'Quality', uz: 'Sifat', ru: 'Качество' } },
  { id: 'maxWidth', type: 'number', min: 0, max: 16384, step: 1, default: 0, targets: ['png', 'jpeg', 'webp', 'bmp'],
    label: { en: 'Max width, px (0 = original)', uz: 'Eng katta eni, px (0 = asl)', ru: 'Макс. ширина, px (0 = исходная)' } },
  { id: 'maxHeight', type: 'number', min: 0, max: 16384, step: 1, default: 0, targets: ['png', 'jpeg', 'webp', 'bmp'],
    label: { en: 'Max height, px (0 = original)', uz: 'Eng katta bo\'yi, px (0 = asl)', ru: 'Макс. высота, px (0 = исходная)' } },
  { id: 'background', type: 'color', default: '#ffffff', targets: ['jpeg', 'bmp'],
    label: { en: 'Background for transparent areas', uz: 'Shaffof joylar uchun fon', ru: 'Фон для прозрачных областей' } },
];

/** Shown in the UI whenever a converter that re-encodes images is selected. */
export const METADATA_NOTE = {
  en: 'Images are re-encoded, so camera data such as EXIF and GPS location is removed.',
  uz: 'Rasmlar qayta saqlanadi, shuning uchun EXIF va GPS joylashuv kabi kamera ma’lumotlari o‘chiriladi.',
  ru: 'Изображения пересохраняются, поэтому данные камеры (EXIF, GPS-координаты) удаляются.',
};
