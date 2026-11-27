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
  ];
  for (const f of files) assert.ok(sw.includes(`'${f}'`), `${f} missing from sw.js SHELL`);
});

test('no forbidden runtime patterns in app code', () => {
  const files = [
    ...readdirSync(root('src')).filter((f) => f.endsWith('.js')).map((f) => `src/${f}`),
    ...readdirSync(root('src/lib')).map((f) => `src/lib/${f}`),
    ...readdirSync(root('src/converters')).map((f) => `src/converters/${f}`),
  ];
  for (const f of files) {
    const src = readFileSync(root(f), 'utf8');
    assert.ok(!/\.innerHTML\s*=|insertAdjacentHTML|document\.write|\beval\(|new Function\(/.test(src), `${f} uses a forbidden API`);
    assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(src.replace(/\/\/.*$/gm, '')), `${f} contains an absolute URL`);
  }
  const html = readFileSync(root('index.html'), 'utf8');
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html), 'no inline scripts');
  assert.ok(/default-src 'self'/.test(html));
});
