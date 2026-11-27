// Reading PDFs with pdf.js (Apache-2.0): pages to images, and text extraction.
// pdf.js parses the file in its own Worker; pages are drawn on a canvas here.

import { register } from '../registry.js';
import { ConvertError, LIMITS, outName, parsePageRange, textBlob } from '../util.js';
import { vendorUrl } from '../libs.js';
import { canvasToBlob, makeCanvas } from '../lib/raster.js';
import { checkPixels } from '../lib/inspect.js';

const PAGES_OPTION = {
  id: 'pages', type: 'text', default: '', placeholder: '1-3, 5',
  label: { en: 'Pages (empty = all)', uz: 'Sahifalar (bo\'sh = hammasi)', ru: 'Страницы (пусто = все)' },
};

async function openPdf(blob, ctx) {
  const pdfjs = await ctx.loadLib('pdfjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),
    isEvalSupported: false,
    enableXfa: false,
    standardFontDataUrl: vendorUrl('pdfjs-4.10.38/standard_fonts/'),
    cMapUrl: vendorUrl('pdfjs-4.10.38/cmaps/'),
    cMapPacked: true,
    useSystemFonts: false,
  });
  task.onPassword = () => { task.destroy(); };
  try {
    return await task.promise;
  } catch (e) {
    if (e && e.name === 'PasswordException') throw new ConvertError('pdfEncrypted');
    throw new ConvertError('badPdf', { detail: e && e.message });
  }
}

register({
  id: 'pdf-render',
  from: ['pdf'],
  to: ['png', 'jpeg'],
  env: 'main',
  labels: {
    png: { en: 'PNG (one per page)', uz: 'PNG (har sahifa alohida)', ru: 'PNG (по странице)' },
    jpeg: { en: 'JPEG (one per page)', uz: 'JPEG (har sahifa alohida)', ru: 'JPEG (по странице)' },
  },
  options: [
    { id: 'dpi', type: 'select', default: '150', choices: ['72', '96', '150', '200', '300'],
      label: { en: 'Resolution, DPI', uz: 'Aniqlik, DPI', ru: 'Разрешение, DPI' } },
    PAGES_OPTION,
    { id: 'quality', type: 'range', min: 10, max: 100, step: 1, default: 90, targets: ['jpeg'],
      label: { en: 'Quality', uz: 'Sifat', ru: 'Качество' } },
  ],
  async convert(input, target, opts, ctx) {
    const doc = await openPdf(input.blob, ctx);
    try {
      if (doc.numPages > LIMITS.maxPdfPages) throw new ConvertError('pdfTooManyPages', { max: LIMITS.maxPdfPages });
      const pages = parsePageRange(opts.pages, doc.numPages);
      const scale = (Number(opts.dpi) || 150) / 72;
      const out = [];
      const ext = target === 'jpeg' ? 'jpg' : 'png';
      const pad = String(doc.numPages).length;
      for (let i = 0; i < pages.length; i++) {
        const page = await doc.getPage(pages[i] + 1);
        const vp = page.getViewport({ scale });
        const w = Math.ceil(vp.width);
        const h = Math.ceil(vp.height);
        checkPixels(w, h);
        const canvas = makeCanvas(w, h);
        const g = canvas.getContext('2d');
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, w, h);
        await page.render({ canvasContext: g, viewport: vp }).promise;
        page.cleanup();
        const blob = await canvasToBlob(canvas, target === 'jpeg' ? 'image/jpeg' : 'image/png', (Number(opts.quality) || 90) / 100);
        out.push({ name: outName(input.name, ext, `-page${String(pages[i] + 1).padStart(pad, '0')}`), blob });
        ctx.progress((i + 1) / pages.length);
      }
      return out;
    } finally {
      doc.destroy();
    }
  },
});

register({
  id: 'pdf-text',
  from: ['pdf'],
  to: ['txt'],
  env: 'main',
  chainable: false,
  labels: { txt: { en: 'TXT (text layer)', uz: 'TXT (matn qatlami)', ru: 'TXT (текстовый слой)' } },
  options: [PAGES_OPTION],
  async convert(input, target, opts, ctx) {
    const doc = await openPdf(input.blob, ctx);
    try {
      const pages = parsePageRange(opts.pages, doc.numPages);
      const parts = [];
      for (let i = 0; i < pages.length; i++) {
        const page = await doc.getPage(pages[i] + 1);
        const tc = await page.getTextContent();
        let s = '';
        for (const item of tc.items) {
          if (typeof item.str !== 'string') continue;
          s += item.str;
          if (item.hasEOL) s += '\n';
        }
        parts.push(s.replace(/[ \t]+\n/g, '\n').trim());
        page.cleanup();
        ctx.progress((i + 1) / pages.length);
      }
      const text = parts.join('\n\n');
      if (!text.trim()) throw new ConvertError('pdfNoText');
      return [{ name: outName(input.name, 'txt'), blob: textBlob(text + '\n') }];
    } finally {
      doc.destroy();
    }
  },
});
