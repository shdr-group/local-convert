import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeName, outName, uniqueNames, parsePageRange, assertTreeSize, formatBytes, ConvertError, escapeHtml } from '../src/util.js';
import { imageSize, zipStats } from '../src/lib/inspect.js';
import { fixture } from './helpers.mjs';

test('sanitizeName removes paths, control and reserved characters', () => {
  assert.equal(sanitizeName('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeName('C:\\Users\\x\\file.txt'), 'file.txt');
  assert.equal(sanitizeName('a<b>c:d"e|f?g*.png'), 'a_b_c_d_e_f_g_.png');
  assert.equal(sanitizeName('evil\u202Egnp.exe'), 'evil_gnp.exe');
  assert.equal(sanitizeName('..'), 'file');
  assert.equal(sanitizeName('   '), 'file');
  assert.equal(sanitizeName('.htaccess'), 'htaccess');
  assert.equal(sanitizeName('CON.txt'), '_CON.txt');
  assert.equal(sanitizeName('nul'), '_nul');
  assert.equal(sanitizeName('line\nbreak.txt'), 'line_break.txt');
  const long = sanitizeName('x'.repeat(400) + '.jpeg');
  assert.ok(long.length <= 150 && long.endsWith('.jpeg'));
});

test('outName and uniqueNames', () => {
  assert.equal(outName('photo.HEIC', 'jpg'), 'photo.jpg');
  assert.equal(outName('report.v2.pdf', 'png', '-page1'), 'report.v2-page1.png');
  assert.equal(outName('noext', 'zip'), 'noext.zip');
  assert.deepEqual(uniqueNames(['a.png', 'A.png', 'a.png', 'b']), ['a.png', 'A (2).png', 'a (3).png', 'b']);
});

test('parsePageRange', () => {
  assert.deepEqual(parsePageRange('', 3), [0, 1, 2]);
  assert.deepEqual(parsePageRange('1-3, 5', 6), [0, 1, 2, 4]);
  assert.deepEqual(parsePageRange('5-', 6), [4, 5]);
  assert.deepEqual(parsePageRange('-2', 6), [0, 1]);
  assert.deepEqual(parsePageRange('3-1', 6), [2, 1, 0]);
  assert.deepEqual(parsePageRange('2,2,2', 3), [1]);
  assert.throws(() => parsePageRange('7', 6), (e) => e instanceof ConvertError && e.code === 'rangeOut');
  assert.throws(() => parsePageRange('a-b', 6), (e) => e.code === 'badRange');
  assert.throws(() => parsePageRange('0', 6), (e) => e.code === 'rangeOut');
});

test('assertTreeSize stops alias/expansion bombs', () => {
  assert.equal(assertTreeSize({ a: [1, 2, { b: 3 }] }), 6);
  let x = [1];
  for (let i = 0; i < 30; i++) x = [x, x]; // 2^30 leaves when expanded
  assert.throws(() => assertTreeSize(x, 100000), (e) => e.code === 'tooComplex');
});

test('formatBytes and escapeHtml', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(5 * 1048576), '5.0 MB');
  assert.equal(escapeHtml('<a href="x">\'&'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
});

test('imageSize reads headers without decoding', () => {
  const sz = (f, fmt) => imageSize(new Uint8Array(fixture(f)), fmt);
  assert.deepEqual(sz('sample.png', 'png'), { width: 160, height: 100 });
  assert.deepEqual(sz('sample.jpg', 'jpeg'), { width: 160, height: 100 });
  assert.deepEqual(sz('sample.gif', 'gif'), { width: 160, height: 100 });
  assert.deepEqual(sz('sample.bmp', 'bmp'), { width: 160, height: 100 });
  assert.deepEqual(sz('sample.webp', 'webp'), { width: 160, height: 100 });
  assert.deepEqual(sz('huge.png', 'png'), { width: 60000, height: 60000 });
});

test('zipStats reads the central directory and refuses bombs', () => {
  const s = zipStats(new Uint8Array(fixture('sample.zip')));
  assert.equal(s.entries.length, 2);
  assert.throws(() => zipStats(new Uint8Array(fixture('bomb.zip'))), (e) => e.code === 'zipBomb');
  assert.throws(() => zipStats(new Uint8Array([1, 2, 3])), (e) => e.code === 'badZip');
});
