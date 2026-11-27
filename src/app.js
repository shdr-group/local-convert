// LocalConvert user interface. Everything shown here is derived from the format
// and converter registries; adding a converter never requires changes in this file.
// DOM is built with createElement/textContent only (no innerHTML with file data).

import './converters/index.js';
import { FORMATS, getFormat, detectFormat, readHead, extOf } from './formats.js';
import { targetsFor, combineActions, optionsFor } from './registry.js';
import { convertFile, convertMany } from './run.js';
import { t, pick, setLang, getLang, initialLang, LANGS } from './i18n.js';
import { formatBytes, LIMITS, sanitizeName } from './util.js';
import { loadLib } from './libs.js';
import { packZip } from './converters/archive.js';

// ---------- small DOM helpers
const $ = (sel) => document.querySelector(sel);
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const store = {
  get(k) { try { return localStorage.getItem('lc.' + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('lc.' + k, v); } catch { /* private mode */ } },
};
const announce = (msg) => { const r = $('#live'); if (r) { r.textContent = ''; setTimeout(() => { r.textContent = msg; }, 50); } };

// ---------- state
// SVG is not previewed: opened in a tab of its own it would be an active document.
const VIEWABLE = new Set(['png', 'jpeg', 'webp', 'gif', 'bmp', 'ico', 'avif']);
const state = {
  files: [],
  mode: 'each',
  bulk: null,          // common target in "each" mode
  combine: null,       // "convId:to" in "combine" mode
  combineJob: null,    // { status, progress, results, error }
  opts: {},
  busy: false,
};
let nextId = 1;

// ---------- files
async function addFiles(list) {
  const incoming = [...list];
  if (!incoming.length) return;
  for (const file of incoming) {
    const entry = {
      id: nextId++, blob: file, name: sanitizeName(file.name || 'file'), size: file.size,
      format: null, by: null, thumb: null, target: null, status: 'ready', progress: 0, error: null, detail: null, results: [],
    };
    if (file.size > LIMITS.maxInputBytes) {
      entry.status = 'failed';
      entry.error = t('err.fileTooLarge', { maxMb: Math.round(LIMITS.maxInputBytes / 1048576) });
    } else {
      try {
        const d = detectFormat(await readHead(file), entry.name);
        if (d) { entry.format = d.id; entry.by = d.by; }
      } catch { /* unreadable: stays unknown */ }
      if (entry.format && VIEWABLE.has(entry.format) && file.size < 40 * 1048576) {
        // Re-typed with the detected image MIME: the browser's own file type comes from the
        // extension and must never let "open image in new tab" render a disguised HTML page.
        entry.thumb = URL.createObjectURL(new Blob([file], { type: getFormat(entry.format).mime }));
      }
    }
    state.files.push(entry);
  }
  state.combineJob = clearResults(state.combineJob);
  if (state.mode === 'combine' && !currentCombineActions().length) state.mode = 'each';
  render();
  announce(t('result.count', { n: state.files.length }));
  $('#work').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
}

function revokeResults(results) { for (const r of results || []) if (r.url) URL.revokeObjectURL(r.url); }
function clearResults(job) { if (job) revokeResults(job.results); return null; }

function removeFile(id) {
  const i = state.files.findIndex((f) => f.id === id);
  if (i < 0) return;
  const [f] = state.files.splice(i, 1);
  if (f.thumb) URL.revokeObjectURL(f.thumb);
  revokeResults(f.results);
  state.combineJob = clearResults(state.combineJob);
  render();
  const next = document.querySelector('.card .icon-btn[data-role="remove"]');
  (next || $('#pick')).focus();
}

function clearAll() {
  for (const f of state.files) { if (f.thumb) URL.revokeObjectURL(f.thumb); revokeResults(f.results); }
  state.files = [];
  state.combineJob = clearResults(state.combineJob);
  state.bulk = null;
  state.combine = null;
  state.mode = 'each';
  render();
  $('#pick').focus();
}

function moveFile(id, delta) {
  const i = state.files.findIndex((f) => f.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= state.files.length) return;
  [state.files[i], state.files[j]] = [state.files[j], state.files[i]];
  state.combineJob = clearResults(state.combineJob);
  render();
  const btn = document.querySelector(`.card[data-id="${id}"] [data-role="${delta < 0 ? 'up' : 'down'}"]`);
  if (btn && !btn.disabled) btn.focus();
}

// ---------- registry-derived data
const usable = () => state.files.filter((f) => f.format && targetsFor(f.format).length);

function sortedTargets(format) {
  const list = targetsFor(format);
  const rank = (x) => (x.to === 'zip' ? 2 : x.route.length > 1 ? 1 : 0);
  return list.map((x, i) => ({ ...x, i })).sort((a, b) => rank(a) - rank(b) || a.i - b.i);
}

function targetLabel(route, to, from) {
  const conv = route[route.length - 1].conv;
  const custom = conv.labels && conv.labels[to];
  let label = custom ? pick(custom) : (getFormat(to)?.label || to);
  if (!custom && to === from) label += ` (${t('resave')})`;
  return label;
}

function commonTargets() {
  const files = usable();
  if (!files.length) return [];
  const formats = [...new Set(files.map((f) => f.format))];
  let common = sortedTargets(formats[0]);
  for (const fmt of formats.slice(1)) {
    const set = new Set(targetsFor(fmt).map((x) => x.to));
    common = common.filter((x) => set.has(x.to));
  }
  return common.map((x) => ({
    to: x.to,
    label: formats.length === 1 ? targetLabel(x.route, x.to, formats[0]) : (getFormat(x.to)?.label || x.to),
    beta: formats.some((fmt) => routeFor(fmt, x.to)?.some((s) => s.conv.beta)),
  }));
}

function routeFor(format, to) {
  const hit = targetsFor(format).find((x) => x.to === to);
  return hit ? hit.route : null;
}

function currentCombineActions() {
  const files = usable();
  if (files.length < 2) return [];
  return combineActions(files.map((f) => f.format));
}
const actionKey = (a) => `${a.conv.id}:${a.to}`;

function selectedSteps() {
  if (state.mode === 'combine') {
    const a = currentCombineActions().find((x) => actionKey(x) === state.combine);
    if (!a) return [];
    const steps = [{ conv: a.conv, to: a.to }];
    for (const pre of a.pre.values()) if (pre) steps.push(...pre);
    return steps;
  }
  const steps = [];
  for (const f of usable()) {
    const r = f.target && routeFor(f.format, f.target);
    if (r) steps.push(...r);
  }
  return steps;
}

// ---------- rendering
function render() {
  const has = state.files.length > 0;
  $('#work').hidden = !has;
  $('#drop').classList.toggle('compact', has);
  if (!has) { $('#files').replaceChildren(); return; }
  const focusKey = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.focus : null;

  $('#files-count').textContent = String(state.files.length);
  renderMode();
  renderTargets();
  renderFiles();
  renderOptions();
  renderActions();

  if (focusKey) {
    const el = document.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`);
    if (el) el.focus();
  }
}

function renderMode() {
  const actions = currentCombineActions();
  const box = $('#mode');
  box.hidden = actions.length === 0;
  if (!actions.length) { state.mode = 'each'; box.replaceChildren(); return; }
  const opt = (value, label) => {
    const id = `mode-${value}`;
    return h('span', { class: 'seg' },
      h('input', { type: 'radio', name: 'mode', id, value, checked: state.mode === value, dataset: { focus: id },
        onchange: () => { state.mode = value; state.combineJob = clearResults(state.combineJob); render(); } }),
      h('label', { for: id, text: label }));
  };
  box.replaceChildren(
    h('legend', { class: 'sr-only', text: t('mode.label') }),
    opt('each', t('mode.each')), opt('combine', t('mode.combine')),
  );
}

function chip(name, value, label, checked, onPick, beta) {
  const id = `${name}-${value}`.replace(/[^\w-]/g, '_');
  return h('span', { class: 'chip' },
    h('input', { type: 'radio', name, id, value, checked, dataset: { focus: id }, onchange: () => onPick(value) }),
    h('label', { for: id }, label, beta ? h('span', { class: 'tag', text: t('beta') }) : null));
}

function renderTargets() {
  const box = $('#targets');
  const title = $('#targets-title');
  const files = usable();
  if (state.mode === 'combine') {
    const actions = currentCombineActions();
    if (!actions.some((a) => actionKey(a) === state.combine)) state.combine = actions.length ? actionKey(actions[0]) : null;
    title.textContent = t('to.combine');
    box.replaceChildren(...actions.map((a) => chip('combine', actionKey(a), a.conv.labels?.[a.to] ? pick(a.conv.labels[a.to]) : getFormat(a.to).label,
      state.combine === actionKey(a), (v) => { state.combine = v; state.combineJob = clearResults(state.combineJob); render(); }, a.conv.beta)));
    $('#targets-wrap').hidden = !actions.length;
    return;
  }
  const common = commonTargets();
  const mixed = new Set(files.map((f) => f.format)).size > 1;
  title.textContent = mixed ? t('to.setAll') : t('to.label');
  if (state.bulk && !common.some((c) => c.to === state.bulk)) state.bulk = null;
  box.replaceChildren(...common.map((c) => chip('target', c.to, c.label, state.bulk === c.to, (v) => {
    state.bulk = v;
    for (const f of usable()) if (f.target !== v) { f.target = v; resetFile(f); }
    render();
  }, c.beta)));
  $('#targets-wrap').hidden = !common.length;
}

function resetFile(f) {
  revokeResults(f.results);
  f.results = [];
  if (f.status !== 'failed' || f.format) { f.status = 'ready'; f.error = null; f.detail = null; f.progress = 0; }
}

function renderFiles() {
  const list = $('#files');
  const mixed = new Set(usable().map((f) => f.format)).size > 1;
  const combine = state.mode === 'combine';
  list.replaceChildren(...state.files.map((f, idx) => fileCard(f, idx, mixed && !combine, combine)));
  const cj = state.combineJob;
  if (combine && cj) list.append(combineCard(cj));
}

function fileCard(f, idx, showSelect, combine) {
  const fmt = f.format ? getFormat(f.format) : null;
  const badge = fmt ? (fmt.ext[0] || fmt.id).toUpperCase().slice(0, 4) : '?';
  const thumb = h('div', { class: 'thumb', 'aria-hidden': 'true' });
  if (f.thumb) thumb.append(h('img', { src: f.thumb, alt: '', loading: 'lazy', decoding: 'async', onerror: (e) => { e.target.remove(); thumb.textContent = badge; } }));
  else thumb.textContent = badge;

  const sub = [fmt ? fmt.label : t('unknown'), formatBytes(f.size)];
  // Mention detection only when the content disagrees with the file extension.
  if (fmt && f.by !== 'extension' && !fmt.ext.includes(extOf(f.name))) sub.push(t(`detected.${f.by}`));

  const actions = h('div', { class: 'card-actions' });
  if (combine && state.files.length > 1) {
    actions.append(
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${t('move.up')}: ${f.name}`, title: t('move.up'), disabled: idx === 0, dataset: { role: 'up' }, onclick: () => moveFile(f.id, -1) }, icon('up')),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${t('move.down')}: ${f.name}`, title: t('move.down'), disabled: idx === state.files.length - 1, dataset: { role: 'down' }, onclick: () => moveFile(f.id, 1) }, icon('down')));
  }
  actions.append(h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('remove', { name: f.name }), title: t('remove', { name: '' }).trim(), dataset: { role: 'remove' }, onclick: () => removeFile(f.id) }, icon('x')));

  const meta = h('div', { class: 'meta' }, h('p', { class: 'fname', title: f.name, text: f.name }), h('p', { class: 'fsub', text: sub.join(' · ') }));
  const card = h('li', { class: `card is-${f.status}`, dataset: { id: String(f.id) } },
    h('div', { class: 'card-main' }, thumb,
      meta, actions));

  const targets = f.format ? sortedTargets(f.format) : [];
  if (!f.format && f.status !== 'failed') card.append(h('p', { class: 'note warn', text: t('unknown') }));
  else if (f.format && !targets.length) card.append(h('p', { class: 'note warn', text: t('noTargets') }));
  else if (showSelect && targets.length) {
    const id = `sel-${f.id}`;
    const sel = h('select', { id, dataset: { focus: id }, onchange: (e) => { f.target = e.target.value || null; state.bulk = null; resetFile(f); render(); } },
      h('option', { value: '', text: '—' }),
      ...targets.map((x) => h('option', { value: x.to, selected: f.target === x.to, text: targetLabel(x.route, x.to, f.format) })));
    meta.append(h('div', { class: 'file-target' }, h('label', { for: id, class: 'sr-only', text: t('to.file') }), h('span', { class: 'arrow', 'aria-hidden': 'true', text: '→' }), sel));
  }

  if (!combine) card.append(statusBlock(f));
  if (f.format && f.target) {
    const r = routeFor(f.format, f.target);
    if (r && r.some((s) => s.conv.beta) && f.size > LIMITS.mediaWarnBytes) card.append(h('p', { class: 'note warn', text: t('media.warn', { mb: Math.round(LIMITS.mediaWarnBytes / 1048576) }) }));
  }
  return card;
}

function statusBlock(job) {
  const box = h('div', { class: 'status', 'aria-live': 'polite' });
  if (job.status === 'working') {
    box.append(h('div', { class: 'progress-row' },
      h('progress', { max: 100, value: Math.round(job.progress * 100), 'aria-label': t('status.working') }),
      h('span', { class: 'muted', text: t('status.working') })));
  } else if (job.status === 'failed' && job.error) {
    box.append(h('p', { class: 'note error', role: 'alert', text: job.error }));
    if (job.detail) box.append(h('p', { class: 'detail', text: job.detail }));
  } else if (job.status === 'done') {
    box.append(h('ul', { class: 'results' }, ...job.results.map((r) => h('li', {},
      h('a', { class: 'result-link', href: r.url, download: r.name },
        icon('download'), h('span', { class: 'rname', text: r.name }), h('span', { class: 'rsize', text: formatBytes(r.blob.size) }))))));
  }
  return box;
}

function combineCard(job) {
  return h('li', { class: `card result-card is-${job.status}` },
    h('p', { class: 'fname', text: t('to.combine') }), statusBlock(job));
}

function renderOptions() {
  const box = $('#opts');
  const steps = selectedSteps();
  const descs = optionsFor(steps);
  $('#options').hidden = descs.length === 0;
  $('#opts-count').textContent = descs.length ? String(descs.length) : '';
  // Notes declared by the converters in use (e.g. "metadata is removed").
  const notes = [...new Set(steps.map((s) => s.conv.note).filter(Boolean).map(pick))];
  $('#meta-note').hidden = !notes.length;
  $('#meta-note').textContent = notes.join(' ');
  const sig = descs.map((d) => d.id).join('|') + '|' + getLang();
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.replaceChildren(...descs.map(optionField));
}

function optionField(d) {
  const id = `opt-${d.id}`;
  if (!(d.id in state.opts)) state.opts[d.id] = d.default;
  const val = state.opts[d.id];
  const set = (v) => { state.opts[d.id] = v; markStale(); };
  const label = h('label', { for: id, text: pick(d.label) });
  switch (d.type) {
    case 'range': {
      const out = h('output', { for: id, text: String(val) });
      return h('div', { class: 'field' }, h('div', { class: 'field-head' }, label, out),
        h('input', { type: 'range', id, min: d.min, max: d.max, step: d.step || 1, value: val, dataset: { focus: id },
          oninput: (e) => { out.textContent = e.target.value; set(Number(e.target.value)); } }));
    }
    case 'number':
      return h('div', { class: 'field' }, label, h('input', { type: 'number', id, inputmode: 'numeric', min: d.min, max: d.max, step: d.step || 1, value: val, dataset: { focus: id },
        onchange: (e) => { let v = Number(e.target.value); if (!Number.isFinite(v)) v = d.default; v = Math.min(d.max ?? v, Math.max(d.min ?? v, v)); e.target.value = v; set(v); } }));
    case 'color':
      return h('div', { class: 'field inline' }, label, h('input', { type: 'color', id, value: val, dataset: { focus: id }, oninput: (e) => set(e.target.value) }));
    case 'checkbox':
      return h('div', { class: 'field check' }, h('input', { type: 'checkbox', id, checked: !!val, dataset: { focus: id }, onchange: (e) => set(e.target.checked) }), label);
    case 'select':
      return h('div', { class: 'field' }, label, h('select', { id, dataset: { focus: id }, onchange: (e) => set(e.target.value) },
        ...d.choices.map((c) => h('option', { value: c, selected: String(val) === String(c), text: d.choiceLabels?.[c] ? pick(d.choiceLabels[c]) : String(c) }))));
    case 'text':
    default:
      return h('div', { class: 'field' }, label, h('input', { type: 'text', id, value: val ?? '', placeholder: d.placeholder || '', autocomplete: 'off', spellcheck: 'false', dataset: { focus: id },
        oninput: (e) => set(e.target.value) }));
  }
}

function markStale() {
  // Options changed after a run: the next click converts again.
  renderActions();
}

function renderActions() {
  const go = $('#go');
  const ready = state.mode === 'combine' ? !!state.combine && usable().length > 1 : usable().some((f) => f.target);
  go.disabled = !ready || state.busy;
  const ranBefore = state.mode === 'combine' ? !!state.combineJob : state.files.some((f) => f.status === 'done' || (f.status === 'failed' && f.format));
  $('#go-label').textContent = ranBefore ? t('convert.again') : t('convert');
  $('#hint').textContent = ready ? '' : t('pick.target');
  const all = allResults();
  $('#dlall').hidden = all.length < 2 || state.busy;
}

function allResults() {
  if (state.mode === 'combine') return state.combineJob?.results || [];
  return state.files.flatMap((f) => (f.status === 'done' ? f.results : []));
}

// ---------- conversion
function errorText(e) {
  if (e && e.code) {
    const key = `err.${e.code}`;
    const s = t(key, e.params || {});
    if (s !== key) return s;
  }
  const msg = String((e && e.message) || e);
  if (/dynamically imported|Failed to fetch|Importing a module script failed|NetworkError|error loading/i.test(msg)) return t('err.libLoad');
  return t('err.failed');
}
function errorDetail(e) {
  const d = e && e.params && e.params.detail;
  return d ? String(d).slice(0, 200) : null;
}

/** Keeps result names unique across one batch ("photo.pdf", "photo (2).pdf"). */
function claimName(name, taken) {
  let cand = name;
  const dot = name.lastIndexOf('.');
  for (let i = 2; taken.has(cand.toLowerCase()); i++) cand = dot > 0 ? `${name.slice(0, dot)} (${i})${name.slice(dot)}` : `${name} (${i})`;
  taken.add(cand.toLowerCase());
  return cand;
}

// Download links always point at application/octet-stream copies, so a result (for
// example an HTML file or an extracted archive entry) is saved, never rendered in
// this origin, even when someone opens the link in a new tab.
const withUrls = (outs) => outs.map((o) => ({ ...o, url: URL.createObjectURL(new Blob([o.blob], { type: 'application/octet-stream' })) }));

async function run() {
  if (state.busy) return;
  state.busy = true;
  const opts = { ...state.opts };
  for (const d of optionsFor(selectedSteps())) if (!(d.id in opts)) opts[d.id] = d.default;
  try {
    if (state.mode === 'combine') {
      const action = currentCombineActions().find((a) => actionKey(a) === state.combine);
      if (!action) return;
      clearResults(state.combineJob);
      const job = { status: 'working', progress: 0, results: [], error: null };
      state.combineJob = job;
      render();
      try {
        job.results = withUrls(await convertMany(usable(), action, opts, throttle((v) => { job.progress = v; updateProgress(); })));
        job.status = 'done';
        announce(t('status.done'));
      } catch (e) {
        job.status = 'failed';
        job.error = errorText(e);
        job.detail = errorDetail(e);
        announce(job.error);
      }
      render();
      return;
    }
    const jobs = usable().filter((f) => f.target);
    const taken = new Set();
    let ok = 0;
    for (const f of jobs) {
      const route = routeFor(f.format, f.target);
      revokeResults(f.results);
      Object.assign(f, { status: 'working', progress: 0, results: [], error: null, detail: null });
      render();
      try {
        const outs = await convertFile(f, route, opts, throttle((v) => { f.progress = v; updateProgress(); }));
        f.results = withUrls(outs.map((o) => ({ ...o, name: claimName(o.name, taken) })));
        f.status = 'done';
        ok++;
      } catch (e) {
        f.status = 'failed';
        f.error = errorText(e);
        f.detail = errorDetail(e);
        if (typeof console !== 'undefined') console.warn('Conversion failed:', f.name, e);
      }
      render();
    }
    announce(t('status.summary', { ok, total: jobs.length }));
  } finally {
    state.busy = false;
    render();
  }
}

function throttle(fn) {
  let last = 0;
  return (v) => { const now = performance.now(); if (v >= 1 || now - last > 100) { last = now; fn(v); } };
}

function updateProgress() {
  for (const f of state.files) {
    const bar = document.querySelector(`.card[data-id="${f.id}"] progress`);
    if (bar) bar.value = Math.round(f.progress * 100);
  }
  const cbar = document.querySelector('.result-card progress');
  if (cbar && state.combineJob) cbar.value = Math.round(state.combineJob.progress * 100);
}

async function downloadAll() {
  const results = allResults();
  if (results.length < 2) return;
  const btn = $('#dlall');
  btn.disabled = true;
  try {
    const fflate = await loadLib('fflate');
    const blob = await packZip(results, fflate);
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const name = `localconvert-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.zip`;
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: name, hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) {
    announce(errorText(e));
  } finally {
    btn.disabled = false;
  }
}

// ---------- supported formats table (from the registry)
function renderFormatsTable() {
  const box = $('#fmt-list');
  if (box.dataset.lang === getLang()) return;
  box.dataset.lang = getLang();
  const groups = new Map();
  for (const f of FORMATS) {
    if (f.pseudo) continue;
    const targets = sortedTargets(f.id);
    if (!targets.length) continue;
    if (!groups.has(f.category)) groups.set(f.category, []);
    groups.get(f.category).push({ f, targets });
  }
  const out = [h('p', { class: 'muted', text: t('formats.intro') })];
  for (const [cat, rows] of groups) {
    out.push(h('h3', { text: t(`cat.${cat}`) }));
    const tbl = h('table', { class: 'fmt-table' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: t('formats.from') }), h('th', { scope: 'col', text: t('formats.to') }))),
      h('tbody', {}, ...rows.map(({ f, targets }) => h('tr', {},
        h('th', { scope: 'row', text: f.label }),
        h('td', {}, targets.map((x) => (x.route.length > 1 ? `${targetLabel(x.route, x.to, f.id)} (${t('formats.via')} ${getFormat(x.route[0].to).label})` : targetLabel(x.route, x.to, f.id))).join(', '))))));
    out.push(h('div', { class: 'table-scroll' }, tbl));
  }
  box.replaceChildren(...out);
}

// ---------- icons (static paths, no file data)
const ICONS = {
  x: 'M6 6l12 12M18 6L6 18',
  up: 'M12 19V5M5 12l7-7 7 7',
  down: 'M12 5v14M5 12l7 7 7-7',
  download: 'M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19h14',
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', ICONS[name]);
  svg.append(p);
  return svg;
}

// ---------- language and theme
function applyLanguage(lang) {
  setLang(lang);
  document.documentElement.lang = lang;
  document.title = t('app.title');
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-attr]')) {
    for (const pair of el.dataset.i18nAttr.split(';')) {
      const [attr, key] = pair.split(':');
      el.setAttribute(attr, t(key));
    }
  }
  applyTheme(currentTheme);
  $('#opts').dataset.sig = '';
  if (!$('#formats').open) $('#fmt-list').dataset.lang = '';
  else renderFormatsTable();
  render();
}

let currentTheme = 'auto';
function applyTheme(theme) {
  currentTheme = theme;
  const root = document.documentElement;
  if (theme === 'auto') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
  const btn = $('#theme');
  btn.setAttribute('aria-label', t(`theme.${theme}`));
  btn.title = t(`theme.${theme}`);
  for (const s of btn.querySelectorAll('svg')) s.hidden = s.dataset.theme !== theme;
  const dark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#14171a' : '#f6f5f1');
}

// ---------- wiring
function init() {
  const sel = $('#lang');
  sel.replaceChildren(...Object.entries(LANGS).map(([code, name]) => h('option', { value: code, text: name })));
  const lang = initialLang(store.get('lang'), navigator.languages || [navigator.language]);
  sel.value = lang;
  sel.addEventListener('change', () => { store.set('lang', sel.value); applyLanguage(sel.value); });

  const savedTheme = store.get('theme');
  currentTheme = ['auto', 'light', 'dark'].includes(savedTheme) ? savedTheme : 'auto';
  $('#theme').addEventListener('click', () => {
    const next = { auto: 'light', light: 'dark', dark: 'auto' }[currentTheme];
    store.set('theme', next);
    applyTheme(next);
    announce(t(`theme.${next}`));
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyTheme(currentTheme));

  const picker = $('#picker');
  const open = () => picker.click();
  $('#pick').addEventListener('click', (e) => { e.stopPropagation(); open(); });
  $('#add').addEventListener('click', open);
  // The whole drop zone is clickable with a mouse; keyboard users use the button inside it.
  $('#drop').addEventListener('click', (e) => { if (!e.target.closest('button, a, input, select')) open(); });
  picker.addEventListener('change', () => { addFiles(picker.files); picker.value = ''; });

  let depth = 0;
  const zone = $('#drop');
  document.addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; zone.classList.add('over'); } });
  document.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) zone.classList.remove('over'); });
  document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    zone.classList.remove('over');
    addFiles(e.dataTransfer.files);
  });
  document.addEventListener('paste', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length) return;
    e.preventDefault();
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
    addFiles(files.map((f, i) => (f.name && f.name !== 'image.png' ? f : new File([f], `${t('pasted')}-${stamp}${i ? '-' + (i + 1) : ''}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '')}`, { type: f.type }))));
  });

  $('#clear').addEventListener('click', clearAll);
  $('#go').addEventListener('click', run);
  $('#dlall').addEventListener('click', downloadAll);
  $('#formats').addEventListener('toggle', () => { if ($('#formats').open) renderFormatsTable(); });

  applyLanguage(lang);

  if ('serviceWorker' in navigator && location.protocol !== 'file:' && !new URLSearchParams(location.search).has('nosw')) {
    navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => { /* offline support is optional */ });
  }
  document.documentElement.classList.add('ready');
}

const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');

init();
