import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readmeWithTable } from '../tools/list-formats.mjs';

const root = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));

test('README conversions table matches the registry', () => {
  const readme = readFileSync(root('README.md'), 'utf8');
  assert.equal(readme, readmeWithTable(readme), 'run: node tools/list-formats.mjs');
});

test('service worker precaches every app module', () => {
  const sw = readFileSync(root('sw.js'), 'utf8');
  const files = [
    ...readdirSync(root('src')).filter((f) => f.endsWith('.js')).map((f) => `src/${f}`),
    ...readdirSync(root('src/lib')).map((f) => `src/lib/${f}`),
    ...readdirSync(root('src/converters')).map((f) => `src/converters/${f}`),
    ...readdirSync(root('src/scan')).map((f) => `src/scan/${f}`),
  ];
  for (const f of files) assert.ok(sw.includes(`'${f}'`), `${f} missing from sw.js SHELL`);
});

test('no forbidden runtime patterns in app code', () => {
  const files = [
    ...readdirSync(root('src')).filter((f) => f.endsWith('.js')).map((f) => `src/${f}`),
    ...readdirSync(root('src/lib')).map((f) => `src/lib/${f}`),
    ...readdirSync(root('src/converters')).map((f) => `src/converters/${f}`),
    ...readdirSync(root('src/scan')).map((f) => `src/scan/${f}`),
  ];
  for (const f of files) {
    const src = readFileSync(root(f), 'utf8');
    assert.ok(!/\.innerHTML\s*=|insertAdjacentHTML|document\.write|\beval\(|new Function\(/.test(src), `${f} uses a forbidden API`);
    assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(src.replace(/\/\/.*$/gm, '')), `${f} contains an absolute URL`);
  }
  const html = readFileSync(root('index.html'), 'utf8');
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html), 'no inline scripts');
  assert.ok(/default-src 'self'/.test(html));
  assert.ok(!/\sstyle=/.test(html), 'no inline style attributes');
});

test('every UI string exists in English, Uzbek and Russian', async () => {
  const { STRINGS } = await import('../src/i18n.js');
  const keys = (o) => Object.keys(o).sort().join('|');
  assert.equal(keys(STRINGS.uz), keys(STRINGS.en));
  assert.equal(keys(STRINGS.ru), keys(STRINGS.en));
  for (const k of Object.keys(STRINGS.en).filter((k) => k.startsWith('scan.'))) {
    for (const l of ['en', 'uz', 'ru']) assert.ok(STRINGS[l][k], `${l}: ${k}`);
  }
});
