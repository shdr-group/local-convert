import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectFormat, extOf, ftypBrands, FORMATS } from '../src/formats.js';
import { fixture } from './helpers.mjs';

const head = (name) => new Uint8Array(fixture(name).subarray(0, 65536));
const detect = (name, as = name) => detectFormat(head(name), as);

test('extension parsing', () => {
  assert.equal(extOf('photo.JPG'), 'jpg');
  assert.equal(extOf('archive.tar.gz'), 'gz');
  assert.equal(extOf('README'), '');
  assert.equal(extOf('.hidden'), 'hidden');
});

test('detects binary formats by magic bytes', () => {
  const cases = { 'sample.png': 'png', 'sample.jpg': 'jpeg', 'sample.webp': 'webp', 'sample.gif': 'gif', 'sample.bmp': 'bmp',
    'sample.tiff': 'tiff', 'sample.ico': 'ico', 'sample.avif': 'avif', 'sample.pdf': 'pdf', 'sample.xlsx': 'xlsx',
    'sample.docx': 'docx', 'sample.zip': 'zip' };
  for (const [file, id] of Object.entries(cases)) {
    const d = detect(file);
    assert.equal(d?.id, id, file);
    assert.equal(d.by, 'magic', file);
  }
});

test('magic bytes win over a wrong extension', () => {
  assert.deepEqual(detect('sample.png', 'photo.jpg'), { id: 'png', by: 'magic' });
  assert.deepEqual(detect('sample.xlsx', 'data.csv'), { id: 'xlsx', by: 'magic' });
  assert.deepEqual(detect('sample.pdf', 'file.txt'), { id: 'pdf', by: 'magic' });
});

test('extension decides inside container families and for text formats', () => {
  assert.equal(detect('sample.csv').id, 'csv');
  assert.equal(detect('sample.md').id, 'md');
  assert.equal(detect('sample.yaml').id, 'yaml');
  assert.equal(detect('sample.json').id, 'json');
  assert.equal(detect('sample.xml').id, 'xml');
  assert.equal(detect('sample.svg').id, 'svg');
  // A ZIP named .docx without the word/ marker in the first bytes is trusted as DOCX.
  assert.equal(detectFormat(head('sample.zip'), 'x.docx').id, 'docx');
});

test('content sniffing when the extension is unknown', () => {
  const enc = (s) => new TextEncoder().encode(s);
  assert.equal(detectFormat(enc('  {"a":1}'), 'data').id, 'json');
  assert.equal(detectFormat(enc('<!DOCTYPE html><html></html>'), 'page').id, 'html');
  assert.equal(detectFormat(enc('<?xml version="1.0"?><svg xmlns="x"></svg>'), 'pic').id, 'svg');
  assert.equal(detectFormat(enc('<?xml version="1.0"?><root/>'), 'feed').id, 'xml');
  assert.equal(detectFormat(enc('just text'), 'noext'), null);
});

test('a binary format with wrong magic bytes is not trusted', () => {
  assert.equal(detectFormat(new TextEncoder().encode('not really a png'), 'fake.png'), null);
  assert.equal(detectFormat(new TextEncoder().encode('not a pdf'), 'fake.pdf'), null);
});

test('ISO-BMFF brands separate HEIC, AVIF, MP4, MOV and M4A', () => {
  const box = (major, ...compat) => {
    const brands = [major, '\0\0\0\0', ...compat];
    const size = 8 + brands.length * 4;
    const b = new Uint8Array(size + 8);
    new DataView(b.buffer).setUint32(0, size);
    b.set(new TextEncoder().encode('ftyp' + brands.join('')), 4);
    return b;
  };
  assert.deepEqual(ftypBrands(box('heic', 'mif1')), ['heic', 'mif1']);
  assert.equal(detectFormat(box('heic', 'mif1', 'heic'), 'IMG_0001.HEIC').id, 'heic');
  assert.equal(detectFormat(box('mif1', 'heic'), 'x').id, 'heic');
  assert.equal(detectFormat(box('avif', 'mif1'), 'x').id, 'avif');
  assert.equal(detectFormat(box('isom', 'mp41'), 'clip.mp4').id, 'mp4');
  assert.equal(detectFormat(box('qt  '), 'clip.mov').id, 'mov');
  assert.equal(detectFormat(box('M4A ', 'isom'), 'song.m4a').id, 'm4a');
});

test('every format has id, label, mime and category', () => {
  const ids = new Set();
  for (const f of FORMATS) {
    assert.ok(f.id && f.label && f.mime && f.category, f.id);
    assert.ok(!ids.has(f.id), 'duplicate ' + f.id);
    ids.add(f.id);
  }
});
