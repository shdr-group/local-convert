import { test } from 'node:test';
import assert from 'node:assert/strict';
import './helpers.mjs';
import { allConverters, findRoute, targetsFor, combineActions, optionsFor, register, _resetRegistry } from '../src/registry.js';
import { getFormat } from '../src/formats.js';

test('every registered converter is well formed', () => {
  const list = allConverters();
  assert.ok(list.length >= 15);
  for (const c of list) {
    assert.equal(typeof c.convert, 'function', c.id);
    assert.ok(['main', 'any'].includes(c.env), c.id);
    for (const o of c.options) {
      assert.ok(o.id && o.type && o.label && o.label.en && o.label.uz && o.label.ru, `${c.id}.${o.id} needs en/uz/ru labels`);
      if (o.type === 'select') assert.ok(o.choices.includes(o.default), `${c.id}.${o.id} default must be a choice`);
    }
    for (const l of Object.values(c.labels || {})) assert.ok(l.en && l.uz && l.ru, `${c.id} labels need en/uz/ru`);
  }
});

test('direct routes are preferred', () => {
  const r = findRoute('png', 'jpeg');
  assert.equal(r.length, 1);
  assert.equal(r[0].conv.id, 'image');
  assert.equal(findRoute('jpeg', 'pdf')[0].conv.id, 'image-to-pdf');
  assert.equal(findRoute('xlsx', 'csv')[0].conv.id, 'table');
});

test('one-hop chains are found when no direct converter exists', () => {
  const heicPdf = findRoute('heic', 'pdf');
  assert.equal(heicPdf.length, 2);
  assert.equal(heicPdf[0].to, 'jpeg', 'lossy sources go through JPEG');
  const webpPdf = findRoute('webp', 'pdf');
  assert.deepEqual(webpPdf.map((s) => s.to), ['jpeg', 'pdf']);
  const svgPdf = findRoute('svg', 'pdf');
  assert.deepEqual(svgPdf.map((s) => s.to), ['png', 'pdf'], 'lossless sources go through PNG');
  assert.deepEqual(findRoute('yaml', 'csv').map((s) => s.to), ['json', 'csv']);
  assert.deepEqual(findRoute('md', 'txt').map((s) => s.to), ['html', 'txt']);
});

test('never more than one hop, and no nonsense chains', () => {
  for (const f of ['png', 'heic', 'pdf', 'xlsx', 'md', 'docx', 'zip', 'yaml']) {
    for (const { route } of targetsFor(f)) assert.ok(route.length <= 2);
  }
  // No OCR: images must not reach text through a PDF.
  assert.equal(findRoute('png', 'txt'), null);
  // Extracting is final.
  assert.equal(findRoute('zip', 'pdf'), null);
  // Same-format only when a converter allows it.
  assert.equal(findRoute('zip', 'zip'), null);
  assert.equal(findRoute('json', 'json'), null);
  assert.ok(findRoute('pdf', 'pdf'));
  assert.ok(findRoute('txt', 'txt'));
});

test('targets match the stage 1 promise', () => {
  const to = (f) => targetsFor(f).map((x) => x.to).sort();
  for (const f of ['png', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'ico', 'avif', 'tiff', 'heic']) {
    for (const t of ['png', 'jpeg', 'webp', 'bmp', 'ico', 'pdf']) if (t !== f || ['png', 'jpeg', 'webp', 'bmp', 'ico'].includes(f)) assert.ok(to(f).includes(t), `${f} -> ${t}`);
  }
  assert.deepEqual(['jpeg', 'png', 'txt'].filter((x) => to('pdf').includes(x)), ['jpeg', 'png', 'txt']);
  for (const f of ['xlsx', 'xls', 'ods', 'csv', 'tsv', 'json']) {
    for (const t of ['xlsx', 'xls', 'ods', 'csv', 'tsv', 'json', 'html', 'md']) if (t !== f || ['csv', 'tsv'].includes(f)) assert.ok(to(f).includes(t), `${f} -> ${t}`);
  }
  assert.ok(to('md').includes('html'));
  assert.ok(to('html').includes('md') && to('html').includes('txt'));
  assert.deepEqual(['html', 'md', 'txt'].filter((x) => to('docx').includes(x)), ['html', 'md', 'txt']);
  assert.ok(to('json').includes('yaml') && to('yaml').includes('json'));
  assert.ok(to('json').includes('xml') && to('xml').includes('json'));
  assert.deepEqual(to('zip'), ['files']);
});

test('combine actions with pre-conversion of the same kind only', () => {
  const ids = (fs) => combineActions(fs).map((a) => `${a.conv.id}:${a.to}`).sort();
  assert.deepEqual(ids(['pdf', 'pdf']), ['pdf-merge:pdf', 'zip-pack-multi:zip']);
  assert.deepEqual(ids(['png', 'heic']), ['images-to-pdf:pdf', 'zip-pack-multi:zip']);
  const a = combineActions(['png', 'heic']).find((x) => x.conv.id === 'images-to-pdf');
  assert.equal(a.pre.get('png'), null);
  assert.equal(a.pre.get('heic')[0].to, 'jpeg');
  assert.deepEqual(ids(['pdf', 'png']), ['zip-pack-multi:zip']);
  assert.deepEqual(ids(['pdf']), []);
});

test('options are filtered by target', () => {
  const jpeg = optionsFor(findRoute('png', 'jpeg')).map((o) => o.id);
  assert.ok(jpeg.includes('quality') && jpeg.includes('background'));
  const png = optionsFor(findRoute('jpeg', 'png')).map((o) => o.id);
  assert.ok(!png.includes('quality') && !png.includes('background'));
  const csv = optionsFor(findRoute('xlsx', 'csv')).map((o) => o.id);
  assert.deepEqual(csv.sort(), ['bom', 'delimiter', 'sheets']);
});

test('register validates converters', () => {
  assert.throws(() => register({ id: 'bad' }));
  assert.throws(() => register({ id: 'image', from: ['png'], to: ['jpeg'], convert() {} }), /Duplicate/);
  assert.throws(() => register({ id: 'x-unknown', from: ['nope'], to: ['png'], convert() {} }), /unknown format/);
  assert.ok(getFormat('png'));
  assert.equal(typeof _resetRegistry, 'function');
});

test('audio/video (beta) routes are direct only and sensible', () => {
  const to = (f) => targetsFor(f).map((x) => x.to).sort();
  assert.deepEqual(to('mp3'), ['flac', 'm4a', 'ogg', 'wav', 'zip']);
  assert.deepEqual(to('mov'), ['gif', 'mp3', 'mp4', 'wav', 'webm', 'zip']);
  for (const f of ['mp3', 'mp4', 'webm']) for (const { route } of targetsFor(f)) assert.equal(route.length, 1, `${f} must not chain`);
  assert.ok(findRoute('mp4', 'mp3')[0].conv.beta);
  assert.equal(findRoute('mp3', 'gif'), null);
  assert.equal(findRoute('mp4', 'png'), null);
});
