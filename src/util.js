// Small pure helpers shared by the UI, the worker and the converters.

/** A conversion error with a translatable code. `params` fill {placeholders}. */
export class ConvertError extends Error {
  constructor(code, params = {}) {
    super(params.detail ? `${code}: ${params.detail}` : code);
    this.name = 'ConvertError';
    this.code = code;
    this.params = params;
  }
}

/** Hard limits that protect the tab from hostile or oversized input. */
export const LIMITS = {
  maxInputBytes: 1024 * 1024 * 1024,      // 1 GiB per file
  maxImagePixels: 100_000_000,            // 100 MP decoded image
  maxCanvasSide: 16384,                   // browsers refuse larger canvases
  maxDocBytes: 200 * 1024 * 1024,         // tables, DOCX, text, data
  maxZipEntries: 10000,
  maxZipTotal: 1024 * 1024 * 1024,        // total uncompressed bytes we will extract
  maxZipRatio: 500,                       // compression ratio that smells like a bomb
  maxTreeNodes: 2_000_000,                // parsed YAML/JSON/XML nodes (alias bombs)
  maxPdfPages: 2000,
  mediaWarnBytes: 200 * 1024 * 1024,
};

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/**
 * Makes a file name safe to offer as a download: no path parts, no control or
 * reserved characters, no leading dots, bounded length, never empty.
 */
export function sanitizeName(name, fallback = 'file') {
  let s = String(name ?? '');
  s = s.split(/[\\/]/).pop();                       // drop any path
  s = s.normalize('NFC');
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u001f\u007f-\u009f<>:"|?*‪-‮⁦-⁩‎‏]/g, '_');
  s = s.replace(/^[\s.]+/, '').replace(/[\s.]+$/, '');
  s = s.replace(/\s+/g, ' ');
  if (!s) s = fallback;
  const dot = s.lastIndexOf('.');
  const stem = dot > 0 ? s.slice(0, dot) : s;
  if (RESERVED.test(stem)) s = '_' + s;
  if (s.length > 150) {
    const ext = dot > 0 && s.length - dot <= 12 ? s.slice(dot) : '';
    s = s.slice(0, 150 - ext.length) + ext;
  }
  return s;
}

/** File name without its last extension. */
export function baseName(name) {
  const s = sanitizeName(name);
  const dot = s.lastIndexOf('.');
  return dot > 0 ? s.slice(0, dot) : s;
}

/** Builds an output name: "<base><suffix>.<ext>", sanitised. */
export function outName(inputName, ext, suffix = '') {
  return sanitizeName(`${baseName(inputName)}${suffix}${ext ? '.' + ext : ''}`);
}

/** Makes names unique inside one batch: "a.png", "a (2).png", ... */
export function uniqueNames(names) {
  const seen = new Map();
  return names.map((n) => {
    const key = n.toLowerCase();
    if (!seen.has(key)) { seen.set(key, 1); return n; }
    let i = seen.get(key) + 1;
    const dot = n.lastIndexOf('.');
    const stem = dot > 0 ? n.slice(0, dot) : n;
    const ext = dot > 0 ? n.slice(dot) : '';
    let cand;
    do { cand = `${stem} (${i})${ext}`; i++; } while (seen.has(cand.toLowerCase()));
    seen.set(key, i - 1);
    seen.set(cand.toLowerCase(), 1);
    return cand;
  });
}

/**
 * Parses a page range such as "1-3, 5, 8-" against `total` pages.
 * Returns 0-based indices in the given order, duplicates removed.
 * Empty input means all pages.
 */
export function parsePageRange(text, total) {
  const src = String(text ?? '').trim();
  if (!src) return Array.from({ length: total }, (_, i) => i);
  const out = [];
  const seen = new Set();
  for (const raw of src.split(/[,;]/)) {
    const part = raw.trim();
    if (!part) continue;
    const m = /^(\d*)\s*(?:[-–]\s*(\d*))?$/.exec(part);
    if (!m || (m[1] === '' && m[2] === undefined)) throw new ConvertError('badRange', { detail: part });
    let a = m[1] === '' ? 1 : parseInt(m[1], 10);
    let b = m[2] === undefined ? a : (m[2] === '' ? total : parseInt(m[2], 10));
    if (a < 1 || b < 1 || a > total || b > total) throw new ConvertError('rangeOut', { detail: part, total });
    const step = a <= b ? 1 : -1;
    for (let p = a; step > 0 ? p <= b : p >= b; p += step) {
      if (!seen.has(p)) { seen.add(p); out.push(p - 1); }
    }
  }
  if (!out.length) throw new ConvertError('badRange', { detail: src });
  return out;
}

/** Human-readable size. */
export function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** Counts nodes of a parsed tree; throws when it is suspiciously large (alias bombs). */
export function assertTreeSize(value, max = LIMITS.maxTreeNodes) {
  let count = 0;
  const stack = [value];
  while (stack.length) {
    const v = stack.pop();
    if (++count > max) throw new ConvertError('tooComplex');
    if (v && typeof v === 'object') {
      if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) stack.push(v[i]); }
      else for (const k in v) stack.push(v[k]);
    }
  }
  return count;
}

/** Escapes text for HTML element content and attribute values. */
export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Reads a Blob as text with the given encoding (default UTF-8, BOM removed). */
export async function blobText(blob, encoding = 'utf-8') {
  const buf = new Uint8Array(await blob.arrayBuffer());
  return new TextDecoder(encoding).decode(buf);
}

/** Text blob helper. */
export function textBlob(text, mime = 'text/plain', bom = false) {
  const parts = bom ? ['﻿', text] : [text];
  return new Blob(parts, { type: `${mime};charset=utf-8` });
}

/** Wraps an HTML fragment in a minimal standalone document. */
export function htmlDocument(title, body, extraHead = '') {
  return `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escapeHtml(title)}</title>\n${extraHead}</head>\n<body>\n${body}\n</body>\n</html>\n`;
}
