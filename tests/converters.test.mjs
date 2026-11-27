// End-to-end tests of the converters that do not need a browser canvas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { input, run, convert, text, bytes, ctx } from './helpers.mjs';
import { loadLib } from '../src/libs.js';

const XLSX = await loadLib('xlsx');
const { PDFDocument } = await loadLib('pdflib');
const fflate = await loadLib('fflate');

test('XLSX -> CSV: one file per sheet, BOM, delimiter, Cyrillic', async () => {
  const out = await convert(input('sample.xlsx'), 'csv', { sheets: 'all', bom: true, delimiter: ';' });
  assert.deepEqual(out.map((o) => o.name), ['sample-People.csv', 'sample-Stock.csv']);
  const raw = await bytes(out[0].blob);
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const csv = new TextDecoder().decode(raw);
  assert.ok(csv.includes('Дилноза;Бухоро;7;Кириллица'));
  assert.ok(csv.includes('"line\nbreak"'));
  const first = await convert(input('sample.xlsx'), 'csv', { sheets: 'first', bom: false, delimiter: ',' });
  assert.equal(first.length, 1);
  assert.equal(first[0].name, 'sample.csv');
  assert.ok((await text(first[0].blob)).startsWith('Name,City,Amount,Note\r\n'));
});

test('CSV -> XLSX keeps numbers as numbers and text as text', async () => {
  const [out] = await convert(input('sample.csv'), 'xlsx');
  const wb = XLSX.read(await bytes(out.blob), { type: 'array' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  assert.equal(ws.C2.v, 1200.5);
  assert.equal(ws.C2.t, 'n');
  assert.equal(ws.B3.v, 'Samarqand, UZ');
  assert.equal(ws.A4.v, 'Дилноза');
});

test('semicolon CSV is sniffed', async () => {
  const [out] = await convert(input('sample-semicolon.csv'), 'json');
  assert.deepEqual(JSON.parse(await text(out.blob)), [{ a: 1, b: 2, c: 3 }, { a: 4, b: '5;5', c: 6 }]);
});

test('table formats round-trip through XLS and ODS', async () => {
  for (const fmt of ['xls', 'ods']) {
    const [book] = await convert(input('sample.csv'), fmt);
    const [csv] = await convert({ blob: book.blob, name: book.name, format: fmt }, 'csv', { bom: false });
    assert.ok((await text(csv.blob)).includes('Дилноза,Бухоро,7'), fmt);
  }
});

test('JSON <-> table, HTML and Markdown tables', async () => {
  const [xlsx] = await convert(input('sample.json'), 'xlsx');
  const [back] = await convert({ blob: xlsx.blob, name: 'x.xlsx', format: 'xlsx' }, 'json');
  const data = JSON.parse(await text(back.blob));
  assert.equal(data[0].name, 'Alice');
  assert.equal(data[0].tags, '["a","b"]');
  const [md] = await convert(input('sample.csv'), 'md');
  assert.ok((await text(md.blob)).startsWith('| Name | City | Amount |\n| --- | --- | --- |'));
  const [html] = await convert(input('sample.csv'), 'html');
  const h = await text(html.blob);
  assert.ok(h.includes('<meta charset="utf-8">') && h.includes('<td>Samarqand, UZ</td>'));
});

test('Markdown -> HTML is safe to open', async () => {
  const [out] = await convert(input('sample.md'), 'html');
  const html = await text(out.blob);
  assert.ok(html.includes('<h1>Hello LocalConvert</h1>'));
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<a href="https://example.org">link</a>'));
  assert.ok(html.includes('<table>'));
  assert.ok(!html.includes('<script>'), 'raw HTML must be escaped');
  assert.ok(!/href="javascript/i.test(html), 'javascript: links must be dropped');
  assert.ok(html.includes('<title>Hello LocalConvert</title>'));
});

test('Markdown -> TXT goes through HTML', async () => {
  const [out] = await convert(input('sample.md'), 'txt');
  const t = await text(out.blob);
  assert.ok(t.startsWith('Hello LocalConvert\n\nSome bold and italic text with a link.'));
});

test('HTML -> Markdown / TXT', async () => {
  const [md] = await convert(input('sample.html'), 'md');
  assert.ok((await text(md.blob)).startsWith('# Title\n\nHello **world** & friends.'));
  const [txt] = await convert(input('sample.html'), 'txt');
  assert.ok(!(await text(txt.blob)).includes('alert'));
});

test('TXT encoding fix-up', async () => {
  const [a] = await run('txt-fix', input('cp1251.txt'), 'txt', { encoding: 'auto' });
  assert.equal(a.name, 'cp1251-utf8.txt');
  assert.equal(await text(a.blob), 'Привет, мир\n');
  const [b] = await run('txt-fix', input('utf16.txt'), 'txt', { encoding: 'auto' });
  assert.equal(await text(b.blob), 'Salom, dunyo! Привет\n');
  const [c] = await run('txt-fix', input('cp1251.txt'), 'txt', { encoding: 'koi8-r' });
  assert.notEqual(await text(c.blob), 'Привет, мир\n');
});

test('JSON <-> YAML <-> XML', async () => {
  const [y] = await convert(input('sample.json'), 'yaml');
  const yaml = await text(y.blob);
  assert.ok(yaml.includes('name: Alice'));
  const [j] = await convert({ blob: y.blob, name: 'x.yaml', format: 'yaml' }, 'json');
  assert.deepEqual(JSON.parse(await text(j.blob)), JSON.parse((await text(input('sample.json').blob))));
  const [x] = await convert(input('sample.json'), 'xml');
  assert.ok((await text(x.blob)).includes('<name>Alice</name>'));
  const [j2] = await convert(input('sample.xml'), 'json');
  assert.equal(JSON.parse(await text(j2.blob)).catalog.book[0].price, '10');
  const [csv] = await convert(input('sample.yaml'), 'csv', { bom: false });
  assert.equal(await text(csv.blob), 'id,name\r\n1,Alice\r\n2,Bob\r\n');
});

test('YAML alias bomb is refused', async () => {
  let src = 'a0: &a0 [x, x, x, x, x, x, x, x, x, x]\n';
  for (let i = 1; i < 9; i++) src += `a${i}: &a${i} [${Array(10).fill(`*a${i - 1}`).join(', ')}]\n`;
  const inp = { blob: new Blob([src]), name: 'bomb.yaml', format: 'yaml' };
  await assert.rejects(run('yaml-json', inp, 'json'), (e) => e.code === 'tooComplex');
  const tagged = { blob: new Blob(['x: !!js/function "function(){}"']), name: 't.yaml', format: 'yaml' };
  await assert.rejects(run('yaml-json', tagged, 'json'), (e) => e.code === 'badYaml');
});

test('DOCX -> HTML / Markdown / TXT', async () => {
  const [html] = await convert(input('sample.docx'), 'html');
  const h = await text(html.blob);
  assert.ok(h.includes('<h1>Quarterly note</h1>') && h.includes('<strong>bold words</strong>'));
  const [md] = await convert(input('sample.docx'), 'md');
  const m = await text(md.blob);
  assert.ok(m.startsWith('# Quarterly note\n\nPlain paragraph with **bold words**.'));
  assert.ok(m.includes('| Cell A | Cell B |'));
  const [txt] = await convert(input('sample.docx'), 'txt');
  const t = await text(txt.blob);
  assert.ok(t.includes('Quarterly note') && t.includes('Второй абзац'));
});

test('PDF tools: merge, extract, split, images -> PDF', async () => {
  const merged = await run('pdf-merge', [input('sample.pdf'), input('second.pdf')], 'pdf');
  assert.equal(merged[0].name, 'sample-merged.pdf');
  assert.equal((await PDFDocument.load(await bytes(merged[0].blob))).getPageCount(), 4);

  const [ex] = await run('pdf-pages', input('sample.pdf'), 'pdf', { pages: '3,1', split: 'one' });
  assert.equal((await PDFDocument.load(await bytes(ex.blob))).getPageCount(), 2);

  const each = await run('pdf-pages', input('sample.pdf'), 'pdf', { pages: '', split: 'each' });
  assert.deepEqual(each.map((o) => o.name), ['sample-page1.pdf', 'sample-page2.pdf', 'sample-page3.pdf']);

  await assert.rejects(run('pdf-pages', input('sample.pdf'), 'pdf', { pages: '9' }), (e) => e.code === 'rangeOut');

  const [one] = await run('images-to-pdf', [input('sample.png'), input('sample.jpg')], 'pdf', { pageSize: 'a4' });
  const doc = await PDFDocument.load(await bytes(one.blob), { updateMetadata: false });
  assert.equal(doc.getPageCount(), 2);
  assert.equal(Math.round(doc.getPage(0).getWidth()), 842, 'landscape image gets a landscape A4 page');
  assert.equal(doc.getProducer(), 'LocalConvert');

  const [single] = await convert(input('sample.jpg'), 'pdf', { pageSize: 'image' });
  assert.equal((await PDFDocument.load(await bytes(single.blob))).getPage(0).getWidth(), 120);

  await assert.rejects(run('pdf-merge', [input('sample.pdf'), { blob: new Blob(['%PDF-1.4 garbage']), name: 'x.pdf', format: 'pdf' }], 'pdf'), (e) => e.code === 'badPdf');
});

test('ZIP: pack, extract with safe names, refuse bombs', async () => {
  const [zip] = await run('zip-pack-multi', [input('sample.png'), input('sample.csv'), { blob: new Blob(['x']), name: 'sample.png', format: 'png' }], 'zip');
  const files = fflate.unzipSync(await bytes(zip.blob));
  assert.deepEqual(Object.keys(files).sort(), ['sample (2).png', 'sample.csv', 'sample.png']);

  const out = await run('zip-extract', input('sample.zip'), 'files');
  assert.deepEqual(out.map((o) => o.name).sort(), ['docs_readme.txt', 'evil_name.txt']);
  assert.equal(await text(out.find((o) => o.name === 'docs_readme.txt').blob), 'hello from zip\n');

  await assert.rejects(run('zip-extract', input('bomb.zip'), 'files'), (e) => e.code === 'zipBomb');
});

test('XLSX decompression bomb is refused before parsing', async () => {
  const bomb = fflate.zipSync({ 'xl/workbook.xml': [new Uint8Array(80 * 1024 * 1024), { level: 9 }] });
  const inp = { blob: new Blob([bomb]), name: 'bomb.xlsx', format: 'xlsx' };
  await assert.rejects(run('table', inp, 'csv'), (e) => e.code === 'zipBomb');
});

test('context is passed through', () => assert.equal(typeof ctx.loadLib, 'function'));

test('HEIC decoder loads (libheif wasm) and rejects a damaged file cleanly', async () => {
  const junk = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0, 0x6d, 0x69, 0x66, 0x31, 0x68, 0x65, 0x69, 0x63, 1, 2, 3]);
  await assert.rejects(run('heic', { blob: new Blob([junk]), name: 'x.heic', format: 'heic' }, 'jpeg'), (e) => e.code === 'cannotDecode');
});

test('ffmpeg arguments strip metadata and pick the right codecs', async () => {
  const { ffmpegArgs } = await import('../src/converters/media.js');
  assert.deepEqual(ffmpegArgs('wav', 'mp3', { bitrate: '320' }), ['-vn', '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '320k']);
  assert.ok(ffmpegArgs('mp4', 'mp4', {}).includes('libx264'));
  assert.ok(ffmpegArgs('mov', 'webm', {}).includes('libvpx'));
  const gif = ffmpegArgs('mp4', 'gif', { gifSeconds: 5, gifFps: 99, gifWidth: 99999 }).join(' ');
  assert.match(gif, /^-t 5 -an -vf fps=30,scale=1280:-1/);
});
