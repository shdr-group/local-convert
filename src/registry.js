// Converter registry and route finding.
//
// A converter is a plain object:
//   {
//     id: 'unique-id',
//     from: ['png', 'jpeg'] | ['*'],   // input format ids ('*' = any known format)
//     to: ['webp', 'pdf'],              // output format ids
//     env: 'main' | 'any',              // 'main' needs the DOM/canvas; 'any' may run in a Worker
//     multi: false,                     // true: takes all selected files at once (merge, pack)
//     chainable: true,                  // false: never used as the second step of a chain
//     chainStart: true,                 // false: never used as the first step of a chain
//     sameFormat: false,                // true or [ids]: allow from === to (re-save, split, fix)
//     beta: false,
//     labels: { pdf: { en, uz, ru } },  // optional label override per target
//     options: [ { id, type, default, label: { en, uz, ru }, targets?: [...] , ... } ],
//     async convert(input, target, opts, ctx) -> [{ name, blob }]
//   }
// `input` is { blob, name, format } (or an array of those when `multi` is true).

import { getFormat } from './formats.js';

const converters = [];

export function register(conv) {
  if (!conv || typeof conv.id !== 'string' || !Array.isArray(conv.from) || !Array.isArray(conv.to) || typeof conv.convert !== 'function') {
    throw new Error('Invalid converter: ' + (conv && conv.id));
  }
  if (converters.some((c) => c.id === conv.id)) throw new Error('Duplicate converter id: ' + conv.id);
  for (const f of [...conv.from, ...conv.to]) {
    if (f !== '*' && !getFormat(f)) throw new Error(`Converter ${conv.id}: unknown format "${f}"`);
  }
  const c = { env: 'any', multi: false, chainable: true, beta: false, options: [], labels: {}, ...conv };
  converters.push(c);
  return c;
}

export const allConverters = () => converters.slice();
export const getConverter = (id) => converters.find((c) => c.id === id) || null;

/** For tests: removes every converter. */
export function _resetRegistry() { converters.length = 0; }

const allowsSame = (c, f) => c.sameFormat === true || (Array.isArray(c.sameFormat) && c.sameFormat.includes(f));
const accepts = (c, from) => c.from.includes(from) || (c.from.includes('*') && !getFormat(from)?.pseudo);

/** Single-file converters that turn `from` into `to` directly. */
export function directConverters(from, to) {
  return converters.filter((c) => !c.multi && accepts(c, from) && c.to.includes(to));
}

function midPreference(from) {
  return getFormat(from)?.lossy ? ['jpeg', 'png', 'html', 'json', 'csv', 'txt'] : ['png', 'jpeg', 'html', 'json', 'csv', 'txt'];
}

/**
 * Finds how to convert `from` into `to`: a direct converter, or a chain of two
 * single-file converters through one intermediate format (at most one hop).
 * Returns [{ conv, from, to }] or null.
 */
export function findRoute(from, to) {
  if (!getFormat(from) || !getFormat(to)) return null;
  // Same-format "conversions" (re-save an image, split a PDF, fix a text encoding) need `sameFormat`.
  const direct = directConverters(from, to).filter((c) => from !== to || allowsSame(c, from));
  if (direct.length) return [{ conv: direct[0], from, to }];
  if (from === to) return null;

  const candidates = [];
  for (const c1 of converters) {
    if (c1.multi || c1.chainStart === false || !accepts(c1, from) || c1.from.includes('*')) continue;
    for (const mid of c1.to) {
      if (mid === from || mid === to || getFormat(mid)?.pseudo) continue;
      const c2 = converters.find((c) => !c.multi && c.chainable && !c.from.includes('*') && c.from.includes(mid) && c.to.includes(to));
      if (c2) candidates.push({ mid, c1, c2 });
    }
  }
  if (!candidates.length) return null;
  const pref = midPreference(from);
  const rank = (m) => { const i = pref.indexOf(m); return i < 0 ? pref.length : i; };
  candidates.sort((a, b) => rank(a.mid) - rank(b.mid));
  const best = candidates[0];
  return [{ conv: best.c1, from, to: best.mid }, { conv: best.c2, from: best.mid, to }];
}

/** Every format reachable from `from`, with its route. Same-format targets only when a converter lists them explicitly. */
export function targetsFor(from) {
  const out = new Map();
  const tos = new Set();
  for (const c of converters) if (!c.multi && accepts(c, from)) c.to.forEach((t) => tos.add(t));
  // Second-step targets.
  for (const c1 of converters) {
    if (c1.multi || c1.chainStart === false || !accepts(c1, from) || c1.from.includes('*')) continue;
    for (const mid of c1.to) {
      for (const c2 of converters) if (!c2.multi && c2.chainable && !c2.from.includes('*') && c2.from.includes(mid)) c2.to.forEach((t) => tos.add(t));
    }
  }
  for (const to of tos) {
    const route = findRoute(from, to);
    if (route) out.set(to, route);
  }
  return [...out.entries()].map(([to, route]) => ({ to, route }));
}

/**
 * Multi-file actions available for a set of input formats. Every input must be
 * accepted directly or after one single-file step (pre-route).
 * Returns [{ conv, to, pre: Map(format -> route|null) }].
 */
export function combineActions(formats) {
  const res = [];
  if (!formats.length) return res;
  for (const c of converters) {
    if (!c.multi) continue;
    const min = c.minInputs ?? 2;
    if (formats.length < min) continue;
    for (const to of c.to) {
      const pre = new Map();
      let ok = true;
      for (const f of new Set(formats)) {
        if (accepts(c, f)) { pre.set(f, null); continue; }
        // Only bring files of the same kind into line (HEIC -> JPEG for "images to PDF"), never e.g. PDF -> PNG.
        const via = c.from.filter((m) => m !== '*' && getFormat(m)?.category === getFormat(f)?.category).map((m) => (m === '*' ? null : directConverters(f, m)[0] ? { conv: directConverters(f, m)[0], from: f, to: m } : null)).filter(Boolean);
        const pick = via.find((v) => getFormat(f)?.lossy ? v.to === 'jpeg' : v.to === 'png') || via[0];
        if (!pick) { ok = false; break; }
        pre.set(f, [pick]);
      }
      if (ok) res.push({ conv: c, to, pre });
    }
  }
  return res;
}

/** Options to show for a set of routes/converters, de-duplicated by option id. */
export function optionsFor(steps) {
  const seen = new Map();
  for (const { conv, to } of steps) {
    for (const o of conv.options || []) {
      if (o.targets && !o.targets.includes(to)) continue;
      if (o.when && !o.when({ to })) continue;
      if (!seen.has(o.id)) seen.set(o.id, o);
    }
  }
  return [...seen.values()];
}

/** Default option values for a list of option descriptors. */
export function defaultOptions(options) {
  const o = {};
  for (const d of options) o[d.id] = d.default;
  return o;
}
