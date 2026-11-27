// Shared helpers for the Node tests.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import '../src/converters/index.js';
import { getConverter, findRoute } from '../src/registry.js';
import { loadLib } from '../src/libs.js';
import { detectFormat } from '../src/formats.js';

export const fixture = (name) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));

export function input(name, format) {
  const bytes = fixture(name);
  const fmt = format || detectFormat(new Uint8Array(bytes.subarray(0, 65536)), name).id;
  return { blob: new Blob([bytes]), name, format: fmt };
}

export const ctx = { env: 'node', loadLib, progress() {} };

/** Runs one converter by id. */
export function run(convId, inp, target, opts = {}) {
  const conv = getConverter(convId);
  if (!conv) throw new Error('no converter ' + convId);
  return conv.convert(inp, target, opts, ctx);
}

/** Runs the registry route from the input's format to `target` (one or two steps). */
export async function convert(inp, target, opts = {}) {
  const route = findRoute(inp.format, target);
  if (!route) throw new Error(`no route ${inp.format} -> ${target}`);
  let items = [inp];
  for (const step of route) {
    const next = [];
    for (const it of items) for (const o of await step.conv.convert({ ...it, format: step.from }, step.to, opts, ctx)) next.push({ ...o, format: step.to });
    items = next;
  }
  return items;
}

export const text = async (blob) => new TextDecoder().decode(await blob.arrayBuffer());
export const bytes = async (blob) => new Uint8Array(await blob.arrayBuffer());
