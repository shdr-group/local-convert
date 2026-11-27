// Markdown, HTML and plain text.

import { register } from '../registry.js';
import { ConvertError, LIMITS, escapeHtml, htmlDocument, outName, textBlob } from '../util.js';
import { htmlToMarkdown, htmlToText } from '../lib/html.js';
import { decodeBytes, ENCODINGS } from '../lib/encoding.js';

const MD_STYLE = '<style>body{max-width:46rem;margin:2rem auto;padding:0 1rem;font:16px/1.6 system-ui,sans-serif}pre{background:#f4f4f4;padding:.75rem;overflow:auto}code{font-family:ui-monospace,monospace}table{border-collapse:collapse}th,td{border:1px solid #ccc;padding:4px 8px}img{max-width:100%}</style>\n';

async function readText(input) {
  if (input.blob.size > LIMITS.maxDocBytes) throw new ConvertError('fileTooLarge', { maxMb: LIMITS.maxDocBytes / 1048576 });
  return decodeBytes(new Uint8Array(await input.blob.arrayBuffer()), 'auto').text;
}

const SAFE_URL = /^(https?:|mailto:|#|\/|\.\/|\.\.\/|[^:]*$)/i;

/**
 * Markdown to HTML with marked. Raw HTML in the Markdown is shown as text and
 * links/images with script-capable schemes are dropped, so the output is safe to open.
 */
export async function markdownToHtml(md, loadLib) {
  const { Marked } = await loadLib('marked');
  const marked = new Marked({ gfm: true, breaks: false, async: false });
  marked.use({
    renderer: {
      html(token) { return escapeHtml(token.text ?? token.raw ?? ''); },
      link(token) {
        const text = this.parser.parseInline(token.tokens);
        const href = String(token.href || '').trim();
        if (!SAFE_URL.test(href.replace(/[\s\u0000-\u001f]/g, ''))) return text;
        const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        return `<a href="${escapeHtml(href)}"${title}>${text}</a>`;
      },
      image(token) {
        const src = String(token.href || '').trim();
        if (!SAFE_URL.test(src.replace(/[\s\u0000-\u001f]/g, ''))) return escapeHtml(token.text || '');
        const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        return `<img src="${escapeHtml(src)}" alt="${escapeHtml(token.text || '')}"${title}>`;
      },
    },
  });
  return marked.parse(md);
}

function titleFrom(md, fallback) {
  const m = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m.exec(md);
  return m ? m[1].replace(/[*_`[\]]/g, '') : fallback;
}

register({
  id: 'md-html',
  from: ['md'],
  to: ['html'],
  async convert(input, target, opts, ctx) {
    const md = await readText(input);
    const body = await markdownToHtml(md, ctx.loadLib);
    const html = htmlDocument(titleFrom(md, input.name), body.trim(), MD_STYLE);
    return [{ name: outName(input.name, 'html'), blob: textBlob(html, 'text/html') }];
  },
});

register({
  id: 'html-md',
  from: ['html'],
  to: ['md'],
  async convert(input) {
    const html = await readText(input);
    return [{ name: outName(input.name, 'md'), blob: textBlob(htmlToMarkdown(html), 'text/markdown') }];
  },
});

register({
  id: 'html-txt',
  from: ['html'],
  to: ['txt'],
  async convert(input) {
    const html = await readText(input);
    return [{ name: outName(input.name, 'txt'), blob: textBlob(htmlToText(html)) }];
  },
});

register({
  id: 'txt-fix',
  from: ['txt'],
  to: ['txt'],
  sameFormat: true,
  chainable: false,
  labels: { txt: { en: 'TXT in UTF-8 (fix encoding)', uz: 'TXT UTF-8 da (kodirovkani tuzatish)', ru: 'TXT в UTF-8 (исправить кодировку)' } },
  options: [
    { id: 'encoding', type: 'select', default: 'auto', choices: ['auto', ...ENCODINGS], targets: ['txt'],
      choiceLabels: { auto: { en: 'Detect automatically', uz: 'Avtomatik aniqlash', ru: 'Определить автоматически' } },
      label: { en: 'Source encoding', uz: 'Asl kodirovka', ru: 'Исходная кодировка' } },
  ],
  async convert(input, target, opts) {
    if (input.blob.size > LIMITS.maxDocBytes) throw new ConvertError('fileTooLarge', { maxMb: LIMITS.maxDocBytes / 1048576 });
    const bytes = new Uint8Array(await input.blob.arrayBuffer());
    let { text } = decodeBytes(bytes, opts.encoding || 'auto');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    text = text.replace(/\r\n?/g, '\n');
    return [{ name: outName(input.name, 'txt', '-utf8'), blob: textBlob(text) }];
  },
});

