// Writing PDFs with pdf-lib (MIT): images to PDF, merge, split / extract pages.

import { register } from '../registry.js';
import { ConvertError, LIMITS, outName, parsePageRange } from '../util.js';
import { stripJpegMetadata } from '../lib/inspect.js';
import { METADATA_NOTE } from '../lib/raster.js';

const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] };

const PAGE_OPTION = {
  id: 'pageSize', type: 'select', default: 'image', choices: ['image', 'a4', 'letter'],
  choiceLabels: {
    image: { en: 'Same as image', uz: 'Rasm o\'lchamida', ru: 'По размеру изображения' },
    a4: { en: 'A4', uz: 'A4', ru: 'A4' },
    letter: { en: 'US Letter', uz: 'US Letter', ru: 'US Letter' },
  },
  label: { en: 'Page size', uz: 'Sahifa o\'lchami', ru: 'Размер страницы' },
};

async function newDoc(lib) {
  const doc = await lib.PDFDocument.create();
  doc.setProducer('LocalConvert');
  doc.setCreator('LocalConvert');
  return doc;
}

async function loadPdf(lib, bytes) {
  try {
    const doc = await lib.PDFDocument.load(bytes, { updateMetadata: false });
    if (!(doc.getPageCount() > 0)) throw new Error('no pages');
    return doc;
  } catch (e) {
    if (e && /encrypt/i.test(e.name + ' ' + e.message)) throw new ConvertError('pdfEncrypted');
    throw new ConvertError('badPdf', { detail: e && e.message });
  }
}

async function addImagePage(lib, doc, input, pageSize) {
  let bytes = new Uint8Array(await input.blob.arrayBuffer());
  // JPEGs are embedded as they are (no quality loss), so drop their EXIF/GPS first.
  if (input.format === 'jpeg') bytes = stripJpegMetadata(bytes);
  let img;
  try {
    img = input.format === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  } catch {
    throw new ConvertError('cannotDecode', { format: input.format.toUpperCase() });
  }
  const iw = img.width * 0.75; // 96 px per inch -> 72 pt per inch
  const ih = img.height * 0.75;
  if (pageSize === 'a4' || pageSize === 'letter') {
    let [pw, ph] = PAGE_SIZES[pageSize];
    if (iw > ih) [pw, ph] = [ph, pw];
    const margin = 28.35; // 10 mm
    const s = Math.min((pw - 2 * margin) / iw, (ph - 2 * margin) / ih, 1);
    const page = doc.addPage([pw, ph]);
    page.drawImage(img, { x: (pw - iw * s) / 2, y: (ph - ih * s) / 2, width: iw * s, height: ih * s });
  } else {
    const page = doc.addPage([iw, ih]);
    page.drawImage(img, { x: 0, y: 0, width: iw, height: ih });
  }
}

const pdfBlob = async (doc) => new Blob([await doc.save()], { type: 'application/pdf' });

register({
  id: 'image-to-pdf',
  from: ['png', 'jpeg'],
  to: ['pdf'],
  note: METADATA_NOTE,
  options: [PAGE_OPTION],
  async convert(input, target, opts, ctx) {
    const lib = await ctx.loadLib('pdflib');
    const doc = await newDoc(lib);
    await addImagePage(lib, doc, input, opts.pageSize);
    return [{ name: outName(input.name, 'pdf'), blob: await pdfBlob(doc) }];
  },
});

register({
  id: 'images-to-pdf',
  multi: true,
  from: ['png', 'jpeg'],
  to: ['pdf'],
  note: METADATA_NOTE,
  labels: { pdf: { en: 'One PDF from all images', uz: 'Barcha rasmlardan bitta PDF', ru: 'Один PDF из всех изображений' } },
  options: [PAGE_OPTION],
  async convert(inputs, target, opts, ctx) {
    const lib = await ctx.loadLib('pdflib');
    const doc = await newDoc(lib);
    for (let i = 0; i < inputs.length; i++) {
      await addImagePage(lib, doc, inputs[i], opts.pageSize);
      ctx.progress((i + 1) / inputs.length);
    }
    return [{ name: outName(inputs[0].name, 'pdf', inputs.length > 1 ? '-images' : ''), blob: await pdfBlob(doc) }];
  },
});

register({
  id: 'pdf-merge',
  multi: true,
  from: ['pdf'],
  to: ['pdf'],
  labels: { pdf: { en: 'Merge into one PDF', uz: 'Bitta PDF ga birlashtirish', ru: 'Объединить в один PDF' } },
  async convert(inputs, target, opts, ctx) {
    const lib = await ctx.loadLib('pdflib');
    const doc = await newDoc(lib);
    let total = 0;
    for (let i = 0; i < inputs.length; i++) {
      const src = await loadPdf(lib, new Uint8Array(await inputs[i].blob.arrayBuffer()));
      total += src.getPageCount();
      if (total > LIMITS.maxPdfPages) throw new ConvertError('pdfTooManyPages', { max: LIMITS.maxPdfPages });
      const pages = await doc.copyPages(src, src.getPageIndices());
      pages.forEach((p) => doc.addPage(p));
      ctx.progress((i + 1) / inputs.length);
    }
    return [{ name: outName(inputs[0].name, 'pdf', '-merged'), blob: await pdfBlob(doc) }];
  },
});

register({
  id: 'pdf-pages',
  from: ['pdf'],
  to: ['pdf'],
  sameFormat: true,
  labels: { pdf: { en: 'PDF: extract or split pages', uz: 'PDF: sahifalarni ajratish', ru: 'PDF: извлечь или разделить страницы' } },
  options: [
    { id: 'pages', type: 'text', default: '', placeholder: '1-3, 5',
      label: { en: 'Pages (empty = all)', uz: 'Sahifalar (bo\'sh = hammasi)', ru: 'Страницы (пусто = все)' } },
    { id: 'split', type: 'select', default: 'one', choices: ['one', 'each'],
      choiceLabels: {
        one: { en: 'One PDF with these pages', uz: 'Shu sahifalar bilan bitta PDF', ru: 'Один PDF с этими страницами' },
        each: { en: 'A separate PDF for each page', uz: 'Har sahifa alohida PDF', ru: 'Отдельный PDF на каждую страницу' },
      },
      label: { en: 'Result', uz: 'Natija', ru: 'Результат' } },
  ],
  async convert(input, target, opts, ctx) {
    const lib = await ctx.loadLib('pdflib');
    const src = await loadPdf(lib, new Uint8Array(await input.blob.arrayBuffer()));
    const total = src.getPageCount();
    const pages = parsePageRange(opts.pages, total);
    if (opts.split === 'each') {
      const pad = String(total).length;
      const out = [];
      for (let i = 0; i < pages.length; i++) {
        const doc = await newDoc(lib);
        const [p] = await doc.copyPages(src, [pages[i]]);
        doc.addPage(p);
        out.push({ name: outName(input.name, 'pdf', `-page${String(pages[i] + 1).padStart(pad, '0')}`), blob: await pdfBlob(doc) });
        ctx.progress((i + 1) / pages.length);
      }
      return out;
    }
    const doc = await newDoc(lib);
    const copied = await doc.copyPages(src, pages);
    copied.forEach((p) => doc.addPage(p));
    return [{ name: outName(input.name, 'pdf', '-pages'), blob: await pdfBlob(doc) }];
  },
});
