// Pure helpers for delimited text and simple table output (no dependencies).

import { escapeHtml } from '../util.js';

/** Guesses the delimiter of CSV-like text from its first lines. */
export function sniffDelimiter(text) {
  const sample = text.slice(0, 20000).split(/\r\n|\n|\r/).slice(0, 20).filter((l) => l.length);
  const cands = [',', ';', '\t', '|'];
  let best = ',';
  let bestScore = -1;
  for (const d of cands) {
    const counts = sample.map((l) => countOutsideQuotes(l, d));
    if (!counts.length || counts[0] === 0) continue;
    const consistent = counts.filter((c) => c === counts[0]).length;
    const score = consistent * 1000 + counts[0];
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

function countOutsideQuotes(line, d) {
  let n = 0;
  let q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === d && !q) n++;
  }
  return n;
}

/** RFC 4180 parser. Returns an array of rows (arrays of strings). */
export function parseDelimited(text, delimiter) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const d = delimiter || sniffDelimiter(text);
  const rows = [];
  let row = [];
  let field = '';
  let i = 0;
  let inQ = false;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQ = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === '') { inQ = true; i++; continue; }
    if (ch === d) { row.push(field); field = ''; i++; continue; }
    if (ch === '\r' || ch === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
      if (ch === '\r' && text[i + 1] === '\n') i++;
      i++; continue;
    }
    field += ch; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** Converts plain numeric strings to numbers (keeps leading zeros, long ids, dates as text). */
export function typeCells(rows) {
  const num = /^-?(0|[1-9]\d{0,14})(\.\d+)?$/;
  return rows.map((r) => r.map((v) => (typeof v === 'string' && num.test(v) ? Number(v) : v)));
}

function cellText(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return isNaN(v) ? '' : v.toISOString().replace('T00:00:00.000Z', '');
  return String(v);
}

/** Writes rows as CSV/TSV text. CRLF line ends (what Excel expects). */
export function toDelimited(rows, delimiter = ',', { guardFormulas = true } = {}) {
  const needs = new RegExp(`["\\r\\n${delimiter === '\t' ? '\\t' : delimiter.replace(/[|\\]/g, '\\$&')}]`);
  return rows.map((r) => r.map((v) => {
    let s = cellText(v);
    // Neutralise spreadsheet formula injection: text starting with = or @, or +/- followed
    // by something that is not a number (phone numbers like +998... stay untouched).
    if (guardFormulas && typeof v === 'string' && /^(=|@|[+-](?![\d\s.]))/.test(s)) s = "'" + s;
    return needs.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(delimiter)).join('\r\n') + (rows.length ? '\r\n' : '');
}

/** GitHub-flavoured Markdown table; the first row is the header. */
export function toMarkdownTable(rows) {
  if (!rows.length) return '';
  const width = Math.max(1, ...rows.map((r) => r.length));
  const esc = (v) => cellText(v).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
  const pad = (r) => Array.from({ length: width }, (_, i) => esc(r[i]));
  const lines = [`| ${pad(rows[0]).join(' | ')} |`, `| ${Array(width).fill('---').join(' | ')} |`];
  for (const r of rows.slice(1)) lines.push(`| ${pad(r).join(' | ')} |`);
  return lines.join('\n') + '\n';
}

/** HTML <table>; the first row becomes <thead>. */
export function toHtmlTable(rows, caption = '') {
  if (!rows.length) return '<table></table>';
  const width = Math.max(1, ...rows.map((r) => r.length));
  const cells = (r, tag) => Array.from({ length: width }, (_, i) => `<${tag}>${escapeHtml(cellText(r[i]))}</${tag}>`).join('');
  const body = rows.slice(1).map((r) => `    <tr>${cells(r, 'td')}</tr>`).join('\n');
  return `<table>\n${caption ? `  <caption>${escapeHtml(caption)}</caption>\n` : ''}  <thead>\n    <tr>${cells(rows[0], 'th')}</tr>\n  </thead>\n  <tbody>\n${body}\n  </tbody>\n</table>`;
}

/**
 * Finds the list of records inside parsed JSON: the value itself when it is an
 * array, otherwise the first array of objects found (breadth-first, 4 levels),
 * otherwise the object as a single record.
 */
export function findRecords(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    let level = [data];
    for (let depth = 0; depth < 4 && level.length; depth++) {
      const next = [];
      for (const o of level) {
        for (const v of Object.values(o)) {
          if (Array.isArray(v) && v.some((x) => x && typeof x === 'object')) return v;
          if (v && typeof v === 'object' && !Array.isArray(v)) next.push(v);
        }
      }
      level = next;
    }
    return [data];
  }
  return [{ value: data }];
}

/** Turns records into rows with a header; nested values become JSON text. */
export function recordsToRows(records) {
  const keys = [];
  const seen = new Set();
  const norm = records.map((r) => (r && typeof r === 'object' && !Array.isArray(r) ? r : { value: r }));
  for (const r of norm) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); keys.push(k); }
  const rows = [keys];
  for (const r of norm) {
    rows.push(keys.map((k) => {
      const v = r[k];
      if (v === undefined || v === null) return '';
      return typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v;
    }));
  }
  return rows;
}

/** Rows (first row = header) to an array of objects. */
export function rowsToRecords(rows) {
  if (!rows.length) return [];
  const header = rows[0].map((h, i) => {
    const s = cellText(h).trim();
    return s || `column${i + 1}`;
  });
  const uniq = [];
  const used = new Map();
  for (const h of header) {
    const n = used.get(h) || 0;
    used.set(h, n + 1);
    uniq.push(n ? `${h}_${n + 1}` : h);
  }
  return rows.slice(1)
    .filter((r) => r.some((v) => cellText(v) !== ''))
    .map((r) => Object.fromEntries(uniq.map((h, i) => [h, r[i] === undefined ? '' : r[i]])));
}
