// Word documents (DOCX) with mammoth (BSD-2-Clause). Mammoth keeps the
// document's structure (headings, lists, tables, bold/italic, links, images),
// not its exact visual layout.

import { register } from '../registry.js';
import { ConvertError, LIMITS, htmlDocument, outName, textBlob } from '../util.js';
import { htmlToMarkdown } from '../lib/html.js';
import { zipStats } from '../lib/inspect.js';

const STYLE = '<style>body{max-width:46rem;margin:2rem auto;padding:0 1rem;font:16px/1.6 system-ui,sans-serif}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 8px}img{max-width:100%}</style>\n';

register({
  id: 'docx',
  from: ['docx'],
  to: ['html', 'md', 'txt'],
  options: [
    { id: 'images', type: 'checkbox', default: true, targets: ['html'],
      label: { en: 'Keep images (embedded in the HTML)', uz: 'Rasmlarni saqlash (HTML ichida)', ru: 'Сохранить изображения (внутри HTML)' } },
  ],
  async convert(input, target, opts, ctx) {
    if (input.blob.size > LIMITS.maxDocBytes) throw new ConvertError('fileTooLarge', { maxMb: LIMITS.maxDocBytes / 1048576 });
    const buf = await input.blob.arrayBuffer();
    zipStats(new Uint8Array(buf));
    const mammoth = await ctx.loadLib('mammoth');
    ctx.progress(0.3);
    try {
      if (target === 'txt') {
        const r = await mammoth.extractRawText({ arrayBuffer: buf });
        const text = r.value.replace(/\n{3,}/g, '\n\n').trim() + '\n';
        return [{ name: outName(input.name, 'txt'), blob: textBlob(text) }];
      }
      const keepImages = target === 'html' && opts.images !== false;
      const options = keepImages ? {} : { convertImage: mammoth.images.imgElement(() => Promise.resolve({ src: '' })) };
      const r = await mammoth.convertToHtml({ arrayBuffer: buf }, options);
      // Mammoth escapes text; also neutralise script-capable link targets from the document.
      let html = r.value.replace(/<img src=""[^>]*>/g, '')
        .replace(/(href|src)="\s*(?:javascript|vbscript|data:(?!image\/(?:png|jpe?g|gif|webp|bmp)))[^"]*"/gi, '$1="#"');
      if (target === 'md') return [{ name: outName(input.name, 'md'), blob: textBlob(htmlToMarkdown(html), 'text/markdown') }];
      html = htmlDocument(outName(input.name, ''), html, STYLE);
      return [{ name: outName(input.name, 'html'), blob: textBlob(html, 'text/html') }];
    } catch (e) {
      if (e instanceof ConvertError) throw e;
      throw new ConvertError('badDocx', { detail: e && e.message });
    }
  },
});
