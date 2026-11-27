// Spreadsheets and tables. Binary workbooks (XLSX, XLS, ODS) go through SheetJS
// Community Edition (Apache-2.0); CSV/TSV/JSON/Markdown/HTML output is our own code
// so encoding, BOM and quoting are predictable.

import { register } from '../registry.js';
import { ConvertError, LIMITS, assertTreeSize, blobText, htmlDocument, outName, sanitizeName, textBlob } from '../util.js';
import { findRecords, parseDelimited, recordsToRows, rowsToRecords, toDelimited, toHtmlTable, toMarkdownTable, typeCells } from '../lib/table-text.js';
import { zipStats } from '../lib/inspect.js';
import { decodeBytes } from '../lib/encoding.js';

const BOOK_TYPES = { xlsx: 'xlsx', xls: 'biff8', ods: 'ods' };
const MIME = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
};

/** Reads any supported input into [{ name, rows }] (rows[0] = header). */
export async function readSheets(input, ctx) {
  if (input.blob.size > LIMITS.maxDocBytes) throw new ConvertError('fileTooLarge', { maxMb: LIMITS.maxDocBytes / 1048576 });
  const f = input.format;
  if (f === 'csv' || f === 'tsv') {
    // Auto-detect the encoding: CSV files saved by Excel are often windows-1251 or UTF-16.
    const { text } = decodeBytes(new Uint8Array(await input.blob.arrayBuffer()), 'auto');
    return [{ name: 'Sheet1', rows: typeCells(parseDelimited(text, f === 'tsv' ? '\t' : undefined)) }];
  }
  if (f === 'json') {
    let data;
    try { data = JSON.parse(await blobText(input.blob)); } catch (e) { throw new ConvertError('badJson', { detail: e.message }); }
    assertTreeSize(data);
    return [{ name: 'Sheet1', rows: recordsToRows(findRecords(data)) }];
  }
  const bytes = new Uint8Array(await input.blob.arrayBuffer());
  if (f === 'xlsx' || f === 'ods') zipStats(bytes); // refuse decompression bombs before parsing
  const XLSX = await ctx.loadLib('xlsx');
  let wb;
  try {
    wb = XLSX.read(bytes, { type: 'array', cellDates: true, dense: true, WTF: false });
  } catch (e) {
    if (/password|encrypt/i.test(String(e && e.message))) throw new ConvertError('encrypted');
    throw new ConvertError('badTable', { detail: e && e.message });
  }
  return wb.SheetNames.map((name) => ({
    name,
    rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '', blankrows: false }),
  }));
}

function trimRows(rows) {
  // Drop trailing empty columns so files do not get padded with blanks.
  let width = 0;
  for (const r of rows) for (let i = r.length - 1; i >= width; i--) if (r[i] !== '' && r[i] !== null && r[i] !== undefined) { width = i + 1; break; }
  return rows.map((r) => r.slice(0, width));
}

register({
  id: 'table',
  from: ['xlsx', 'xls', 'ods', 'csv', 'tsv', 'json'],
  to: ['xlsx', 'xls', 'ods', 'csv', 'tsv', 'json', 'html', 'md'],
  sameFormat: ['csv', 'tsv'],
  labels: {
    html: { en: 'HTML table', uz: 'HTML jadval', ru: 'HTML-таблица' },
    md: { en: 'Markdown table', uz: 'Markdown jadval', ru: 'Таблица Markdown' },
    json: { en: 'JSON (array of objects)', uz: 'JSON (obyektlar ro\'yxati)', ru: 'JSON (массив объектов)' },
  },
  options: [
    { id: 'sheets', type: 'select', default: 'all', choices: ['all', 'first'], targets: ['csv', 'tsv', 'json', 'md', 'html'],
      choiceLabels: {
        all: { en: 'All sheets (one file each)', uz: 'Barcha varaqlar (har biri alohida fayl)', ru: 'Все листы (по файлу на лист)' },
        first: { en: 'First sheet only', uz: 'Faqat birinchi varaq', ru: 'Только первый лист' },
      },
      label: { en: 'Sheets', uz: 'Varaqlar', ru: 'Листы' } },
    { id: 'delimiter', type: 'select', default: ',', choices: [',', ';'], targets: ['csv'],
      choiceLabels: {
        ',': { en: 'Comma ,', uz: 'Vergul ,', ru: 'Запятая ,' },
        ';': { en: 'Semicolon ; (Excel in many locales)', uz: 'Nuqtali vergul ; (Excel uchun)', ru: 'Точка с запятой ; (Excel в RU)' },
      },
      label: { en: 'Delimiter', uz: 'Ajratuvchi', ru: 'Разделитель' } },
    { id: 'bom', type: 'checkbox', default: true, targets: ['csv', 'tsv'],
      label: { en: 'Add BOM (Excel opens UTF-8 correctly)', uz: 'BOM qo\'shish (Excel UTF-8 ni to\'g\'ri ochadi)', ru: 'Добавить BOM (Excel правильно откроет UTF-8)' } },
  ],
  async convert(input, target, opts, ctx) {
    const sheets = (await readSheets(input, ctx)).map((s) => ({ ...s, rows: trimRows(s.rows) }));
    ctx.progress(0.5);
    if (target in BOOK_TYPES) {
      const XLSX = await ctx.loadLib('xlsx');
      const wb = XLSX.utils.book_new();
      const used = new Set();
      for (const s of sheets) {
        // Sheet names: max 31 chars, no []:*?/\ and unique.
        let name = String(s.name || 'Sheet').replace(/[[\]:*?/\\]/g, '_').slice(0, 31) || 'Sheet';
        let n = 2;
        while (used.has(name.toLowerCase())) name = `${name.slice(0, 27)} (${n++})`;
        used.add(name.toLowerCase());
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s.rows, { cellDates: true }), name);
      }
      const data = XLSX.write(wb, { type: 'array', bookType: BOOK_TYPES[target], compression: true });
      return [{ name: outName(input.name, target), blob: new Blob([data], { type: MIME[target] }) }];
    }
    const list = opts.sheets === 'first' ? sheets.slice(0, 1) : sheets.filter((s) => s.rows.length || sheets.length === 1);
    const many = list.length > 1;
    return list.map((s) => {
      const suffix = many ? '-' + sanitizeName(s.name, 'sheet').replace(/\.+/g, '_') : '';
      const name = outName(input.name, target, suffix);
      switch (target) {
        case 'csv': return { name, blob: textBlob(toDelimited(s.rows, opts.delimiter === ';' ? ';' : ','), 'text/csv', opts.bom !== false) };
        case 'tsv': return { name, blob: textBlob(toDelimited(s.rows, '\t'), 'text/tab-separated-values', opts.bom !== false) };
        case 'json': return { name, blob: textBlob(JSON.stringify(rowsToRecords(s.rows), null, 2) + '\n', 'application/json') };
        case 'md': return { name, blob: textBlob(toMarkdownTable(s.rows), 'text/markdown') };
        case 'html': {
          const style = '<style>table{border-collapse:collapse;font:14px system-ui,sans-serif}th,td{border:1px solid #ccc;padding:4px 8px;text-align:left}th{background:#f3f3f3}</style>\n';
          return { name, blob: textBlob(htmlDocument(s.name, toHtmlTable(s.rows, many ? s.name : ''), style), 'text/html') };
        }
        default: throw new ConvertError('unsupportedTarget', { detail: target });
      }
    });
  },
});
