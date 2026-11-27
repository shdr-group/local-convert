// A small, tolerant HTML parser and two serialisers (plain text, Markdown).
// Pure JavaScript: works in a Worker and in Node, never touches the page DOM,
// so hostile HTML cannot run anything.

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title', 'noscript', 'template', 'iframe', 'object', 'svg', 'math']);
const DROP = new Set(['script', 'style', 'noscript', 'template', 'head', 'iframe', 'object', 'embed', 'svg', 'math', 'button', 'select', 'input', 'form']);
const BLOCK = new Set(['address', 'article', 'aside', 'blockquote', 'body', 'dd', 'details', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'html', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul', 'caption']);
// Opening one of these closes an open <p> (and <li> closes a previous <li>, etc.).
const AUTO_CLOSE = {
  p: new Set(['p', 'div', 'ul', 'ol', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'section', 'article', 'header', 'footer', 'hr', 'dl']),
  li: new Set(['li']), dt: new Set(['dt', 'dd']), dd: new Set(['dt', 'dd']),
  tr: new Set(['tr']), td: new Set(['td', 'th', 'tr']), th: new Set(['td', 'th', 'tr']),
  option: new Set(['option']),
};

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', hellip: '\u2026', mdash: '\u2014', ndash: '\u2013', laquo: '\u00ab', raquo: '\u00bb', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', bull: '\u2022', middot: '\u00b7', euro: '\u20ac', deg: '\u00b0', times: '\u00d7', shy: '' };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);?/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\ufffd';
      return String.fromCodePoint(code);
    }
    const v = ENTITIES[e.toLowerCase()];
    return v !== undefined ? v : m;
  });
}

function parseAttrs(src) {
  const attrs = {};
  const re = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[1].toLowerCase();
    if (!(name in attrs)) attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

/** Parses HTML into a tree of { tag, attrs, children } and text strings. */
export function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const re = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<![^>]*>|<\?[^>]*>|<\/\s*([a-zA-Z][\w:-]*)[^>]*>|<([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let last = 0;
  let m;
  const pushText = (t) => { if (t) top().children.push(decodeEntities(t)); };
  while ((m = re.exec(html))) {
    pushText(html.slice(last, m.index));
    last = re.lastIndex;
    if (m[1] !== undefined) { top().children.push(m[1]); continue; }
    if (m[2]) {
      const tag = m[2].toLowerCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === tag) { stack.length = i; break; }
      }
      continue;
    }
    if (!m[3]) continue; // comment, doctype, processing instruction
    const tag = m[3].toLowerCase();
    const attrStr = m[4] || '';
    const selfClose = /\/\s*$/.test(attrStr);
    for (let i = stack.length - 1; i > 0; i--) {
      const closers = AUTO_CLOSE[stack[i].tag];
      if (closers && closers.has(tag)) { stack.length = i; break; }
      if (BLOCK.has(stack[i].tag) && !closers) break;
    }
    const node = { tag, attrs: parseAttrs(attrStr), children: [] };
    top().children.push(node);
    if (RAW.has(tag) && !selfClose) {
      const end = new RegExp(`</${tag}\\s*>`, 'ig');
      end.lastIndex = last;
      const e = end.exec(html);
      const content = html.slice(last, e ? e.index : html.length);
      if (tag === 'textarea' || tag === 'title') node.children.push(decodeEntities(content));
      last = e ? end.lastIndex : html.length;
      re.lastIndex = last;
      continue;
    }
    if (!VOID.has(tag) && !selfClose) stack.push(node);
  }
  pushText(html.slice(last));
  return root;
}

function findTag(node, tag) {
  if (typeof node === 'string') return null;
  if (node.tag === tag) return node;
  for (const c of node.children) { const f = findTag(c, tag); if (f) return f; }
  return null;
}

const collapse = (s) => s.replace(/[ \t\r\n\f]+/g, ' ');

/** Plain text from HTML: block structure kept as line breaks, lists get bullets. */
export function htmlToText(html) {
  const root = parseHtml(html);
  const body = findTag(root, 'body') || root;
  const out = [];
  let line = '';
  const flush = (blank = false) => {
    const t = line.replace(/[ \t]+$/g, '').replace(/^ +/, '');
    if (t) out.push(t);
    else if (blank && out.length && out[out.length - 1] !== '') out.push('');
    line = '';
  };
  const walk = (n, ctx) => {
    if (typeof n === 'string') {
      line += ctx.pre ? n : collapse(n);
      return;
    }
    if (DROP.has(n.tag)) return;
    const t = n.tag;
    if (t === 'br') { if (ctx.pre) line += '\n'; else flush(); return; }
    if (t === 'hr') { flush(); out.push('----------'); return; }
    if (t === 'img') { if (n.attrs.alt) line += n.attrs.alt; return; }
    const isCell = t === 'td' || t === 'th';
    const block = BLOCK.has(t) && !isCell;
    const spaced = SPACED.has(t);
    if (block) flush(spaced);
    if (t === 'li') line += ctx.ol ? `${ctx.ol.n++}. ` : '- ';
    if (isCell && line) line += '\t';
    const next = { ...ctx };
    if (t === 'pre') next.pre = true;
    if (t === 'ol') next.ol = { n: parseInt(n.attrs.start, 10) || 1 };
    if (t === 'ul') next.ol = null;
    for (const c of n.children) walk(c, next);
    if (t === 'pre') { out.push(...line.split('\n')); line = ''; return; }
    if (block) flush(spaced);
  };
  walk(body, { pre: false, ol: null });
  flush();
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\n') + (out.length ? '\n' : '');
}

const mdEscape = (s) => s
  .replace(/([\\`*_[\]#<>|])/g, '\\$1')
  .replace(/^(\s*)([-+])(\s)/, '$1\\$2$3')
  .replace(/^(\s*)(\d+)\.(\s)/, '$1$2\\.$3');

// Blocks separated from their neighbours by an empty line in plain text.
const SPACED = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'ul', 'ol', 'pre', 'blockquote', 'dl', 'figure']);

function safeUrl(u) {
  const s = String(u || '').trim();
  if (/^(javascript|vbscript|data):/i.test(s.replace(/[\s\u0000-\u001f]/g, ''))) return '';
  return s.replace(/[()\s]/g, (c) => encodeURIComponent(c));
}

/** Converts HTML to (GitHub-flavoured) Markdown. */
export function htmlToMarkdown(html) {
  const root = parseHtml(html);
  const body = findTag(root, 'body') || root;

  const inline = (nodes, ctx = {}) => nodes.map((n) => inlineNode(n, ctx)).join('');
  const inlineNode = (n, ctx) => {
    if (typeof n === 'string') return ctx.code ? n : mdEscape(collapse(n));
    if (DROP.has(n.tag)) return '';
    const kids = () => inline(n.children, ctx);
    switch (n.tag) {
      case 'br': return '  \n';
      case 'strong': case 'b': { const k = kids().trim(); return k ? `**${k}**` : ''; }
      case 'em': case 'i': { const k = kids().trim(); return k ? `*${k}*` : ''; }
      case 's': case 'del': case 'strike': { const k = kids().trim(); return k ? `~~${k}~~` : ''; }
      case 'code': { const k = inline(n.children, { ...ctx, code: true }); return k ? '`' + k.replace(/`/g, '\u02cb') + '`' : ''; }
      case 'a': {
        const k = kids().trim();
        const href = safeUrl(n.attrs.href);
        return href && k ? `[${k}](${href})` : k;
      }
      case 'img': {
        const src = safeUrl(n.attrs.src);
        return src && !/^data:/i.test(src) ? `![${mdEscape(n.attrs.alt || '')}](${src})` : (n.attrs.alt ? mdEscape(n.attrs.alt) : '');
      }
      default:
        if (BLOCK.has(n.tag)) return ' ' + blocks([n], ctx).trim() + ' ';
        return kids();
    }
  };

  const textOf = (n) => (typeof n === 'string' ? n : n.children.map(textOf).join(''));

  const table = (n) => {
    const rows = [];
    const collect = (x) => {
      if (typeof x === 'string') return;
      if (x.tag === 'tr') rows.push(x.children.filter((c) => typeof c !== 'string' && (c.tag === 'td' || c.tag === 'th')).map((c) => inline(c.children).trim().replace(/\|/g, '\\|').replace(/\n+/g, ' ')));
      else x.children.forEach(collect);
    };
    collect(n);
    if (!rows.length) return '';
    const w = Math.max(...rows.map((r) => r.length));
    const pad = (r) => Array.from({ length: w }, (_, i) => r[i] ?? '');
    const lines = [`| ${pad(rows[0]).join(' | ')} |`, `| ${Array(w).fill('---').join(' | ')} |`, ...rows.slice(1).map((r) => `| ${pad(r).join(' | ')} |`)];
    return lines.join('\n');
  };

  const blocks = (nodes, ctx = {}) => {
    const parts = [];
    let buf = [];
    const flushInline = () => {
      const t = inline(buf, ctx).replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
      if (t) parts.push(t);
      buf = [];
    };
    for (const n of nodes) {
      if (typeof n === 'string' || !BLOCK.has(n.tag)) { buf.push(n); continue; }
      flushInline();
      const t = n.tag;
      if (/^h[1-6]$/.test(t)) { const k = inline(n.children).trim(); if (k) parts.push('#'.repeat(+t[1]) + ' ' + k); }
      else if (t === 'p' || t === 'div' || t === 'section' || t === 'article' || t === 'main' || t === 'header' || t === 'footer' || t === 'nav' || t === 'aside' || t === 'figure' || t === 'figcaption' || t === 'address' || t === 'details' || t === 'summary' || t === 'body' || t === 'html' || t === 'fieldset' || t === 'caption' || t === 'dl' || t === 'dt' || t === 'dd') {
        const k = blocks(n.children, ctx); if (k) parts.push(k);
      } else if (t === 'hr') parts.push('---');
      else if (t === 'pre') {
        const code = textOf(n).replace(/\n$/, '');
        const fence = code.includes('```') ? '~~~' : '```';
        parts.push(`${fence}\n${code}\n${fence}`);
      } else if (t === 'blockquote') {
        const k = blocks(n.children, ctx);
        if (k) parts.push(k.split('\n').map((l) => (l ? '> ' + l : '>')).join('\n'));
      } else if (t === 'ul' || t === 'ol') {
        let i = parseInt(n.attrs.start, 10) || 1;
        const items = [];
        for (const li of n.children) {
          if (typeof li === 'string') { if (li.trim()) items.push('- ' + mdEscape(li.trim())); continue; }
          const marker = t === 'ol' ? `${i++}. ` : '- ';
          const k = blocks(li.tag === 'li' ? li.children : [li], ctx) || '';
          const lines = k.split('\n');
          items.push(marker + lines[0] + (lines.length > 1 ? '\n' + lines.slice(1).map((l) => (l ? ' '.repeat(marker.length) + l : '')).join('\n') : ''));
        }
        if (items.length) parts.push(items.join('\n'));
      } else if (t === 'table') { const k = table(n); if (k) parts.push(k); }
      else { const k = blocks(n.children, ctx); if (k) parts.push(k); }
    }
    flushInline();
    return parts.join('\n\n');
  };

  const md = blocks(body.children).replace(/\n{3,}/g, '\n\n').trim();
  return md ? md + '\n' : '';
}
