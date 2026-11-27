// Scan mode: photos -> page detection -> corner editor -> flat, cleaned pages
// -> PDF or images. Heavy image work runs in the scan Worker (client.js).
// DOM is built with createElement/textContent only; photos are shown through
// blob URLs of our own re-encoded previews, never the original file.

import { h, icon, svgEl, store } from '../dom.js';
import { t } from '../i18n.js';
import { scanOp } from './client.js';
import { fullQuad, isConvex } from './geometry.js';
import { FILTERS, DEFAULT_FILTER } from './filters.js';
import { readHead, detectFormat, getFormat } from '../formats.js';
import { findRoute } from '../registry.js';
import { convertFile } from '../run.js';
import { loadLib } from '../libs.js';
import { packZip } from '../converters/archive.js';
import { ConvertError, LIMITS } from '../util.js';

const $ = (sel) => document.querySelector(sel);
const NATIVE = new Set(['jpeg', 'png', 'webp', 'gif', 'bmp', 'avif']);
const PREVIEW_SIDE = 1400;
const OPT_DEFAULTS = { format: 'pdf', pageSize: 'a4', margin: 'none', quality: 85 };
const OPT_CHOICES = { format: ['pdf', 'jpeg', 'png'], pageSize: ['a4', 'letter', 'fit'], margin: ['none', 'small'] };

let deps = { announce: () => {}, errorText: (e) => String(e) };

const S = {
  pages: [],        // { id, src, srcPreview, srcW, srcH, quad, base, baseW, baseH, filter, rot, url, token, rendering }
  current: -1,
  queue: [],        // photos waiting for the corner editor
  batch: null,      // { n, total } for "Photo n of total"
  edit: null,       // corner editor state, see openEditor()
  saving: false,
  result: null,     // { name, blob, url }
  error: null,
  opts: loadOpts(),
};
let nextId = 1;

function loadOpts() {
  const o = { ...OPT_DEFAULTS };
  try {
    const saved = JSON.parse(store.get('scan.export') || '{}');
    for (const k of Object.keys(OPT_CHOICES)) if (OPT_CHOICES[k].includes(saved[k])) o[k] = saved[k];
    const q = Number(saved.quality);
    if (q >= 40 && q <= 100) o.quality = q;
  } catch { /* defaults */ }
  return o;
}
const saveOpts = () => store.set('scan.export', JSON.stringify(S.opts));

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const scrollTo = (el) => el && el.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });

// ---------- input

/** Brings a picked file into a format the browser decodes (HEIC/TIFF are converted first). */
async function prepare(file) {
  if (file.size > LIMITS.maxInputBytes) throw new ConvertError('fileTooLarge', { maxMb: Math.round(LIMITS.maxInputBytes / 1048576) });
  const d = detectFormat(await readHead(file), file.name || '');
  if (d && NATIVE.has(d.id)) return file;
  const fmt = d && getFormat(d.id);
  if (fmt && fmt.category === 'image' && d.id !== 'svg') {
    const route = findRoute(d.id, 'jpeg');
    if (route) {
      const [out] = await convertFile({ blob: file, name: file.name || 'photo' }, route, { quality: 95 });
      return out.blob;
    }
  }
  throw new ConvertError('scanNotImage');
}

export function addFiles(list) {
  const files = [...list].filter(Boolean);
  if (!files.length) return;
  S.error = null;
  if (!S.batch) S.batch = { n: 0, total: 0 };
  S.batch.total += files.length;
  S.queue.push(...files);
  if (!S.edit) nextPhoto();
  else render();
}

async function nextPhoto() {
  const file = S.queue.shift();
  if (!file) {
    S.batch = null;
    closeEditor();
    render();
    const pagesEl = $('#scan-pages');
    if (!pagesEl.hidden) { scrollTo(pagesEl); $('#scan-save').focus({ preventScroll: true }); }
    return;
  }
  S.batch.n++;
  S.edit = { loading: true };
  render();
  scrollTo($('#scan-edit'));
  try {
    const blob = await prepare(file);
    const r = await scanOp('load', { blob });
    openEditor({ blob, width: r.width, height: r.height, preview: r.preview, quad: r.quad, found: r.found, pageId: null });
  } catch (e) {
    S.error = deps.errorText(e);
    deps.announce(S.error);
    S.edit = null;
    nextPhoto();
  }
}

// ---------- corner editor

function openEditor(edit) {
  closeEditor();
  S.edit = { ...edit, previewUrl: URL.createObjectURL(edit.preview), quad: edit.quad.map((p) => p.slice()) };
  render();
  scrollTo($('#scan-edit'));
  $('#scan-edit-title').focus({ preventScroll: true });
}

function closeEditor() {
  if (S.edit && S.edit.previewUrl) URL.revokeObjectURL(S.edit.previewUrl);
  S.edit = null;
}

function buildStage() {
  const e = S.edit;
  const stage = $('#crop-stage');
  if (e.loading) {
    stage.replaceChildren(h('p', { class: 'busy static' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), t('scan.loading')));
    stage.dataset.for = '';
    return;
  }
  if (stage.dataset.for === e.previewUrl) { updateStage(); return; }
  stage.dataset.for = e.previewUrl;
  const W = e.width;
  const H = e.height;
  const img = h('img', { class: 'crop-img', src: e.previewUrl, alt: '', draggable: 'false' });
  const svg = svgEl('svg', { class: 'crop-svg', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  svg.append(svgEl('path', { class: 'crop-shade', 'fill-rule': 'evenodd' }), svgEl('polygon', { class: 'crop-line', 'vector-effect': 'non-scaling-stroke' }));
  const loupe = h('canvas', { class: 'loupe', width: 240, height: 240, hidden: true, 'aria-hidden': 'true' });
  const frame = h('div', { class: 'crop-frame' }, img, svg, loupe);
  for (let i = 0; i < 4; i++) {
    const btn = h('button', { type: 'button', class: 'handle', dataset: { corner: String(i) }, 'aria-label': t(`scan.corner.${i}`), 'aria-describedby': 'crop-help', title: t(`scan.corner.${i}`) },
      h('span', { class: 'handle-dot', 'aria-hidden': 'true' }));
    wireHandle(btn, i, frame, img, loupe);
    frame.append(btn);
  }
  stage.replaceChildren(frame, h('p', { id: 'crop-help', class: 'sr-only', text: t('scan.corner.help') }));
  updateStage();
}

function updateStage() {
  const e = S.edit;
  if (!e || e.loading) return;
  const frame = $('#crop-stage .crop-frame');
  if (!frame) return;
  const pts = e.quad.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  frame.querySelector('.crop-line').setAttribute('points', pts);
  frame.querySelector('.crop-shade').setAttribute('d', `M0 0H${e.width}V${e.height}H0Z M${e.quad.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L')}Z`);
  frame.classList.toggle('invalid', !isConvex(e.quad));
  frame.querySelectorAll('.handle').forEach((b, i) => {
    b.style.left = `${(e.quad[i][0] / e.width) * 100}%`;
    b.style.top = `${(e.quad[i][1] / e.height) * 100}%`;
  });
}

function moveCorner(i, x, y) {
  const e = S.edit;
  e.quad[i] = [Math.min(e.width, Math.max(0, x)), Math.min(e.height, Math.max(0, y))];
  updateStage();
}

function wireHandle(btn, i, frame, img, loupe) {
  let drag = null;
  btn.addEventListener('pointerdown', (ev) => {
    if (ev.button !== undefined && ev.button > 0) return;
    ev.preventDefault();
    btn.focus({ preventScroll: true });
    const r = img.getBoundingClientRect();
    const e = S.edit;
    const cx = r.left + (e.quad[i][0] / e.width) * r.width;
    const cy = r.top + (e.quad[i][1] / e.height) * r.height;
    drag = { id: ev.pointerId, dx: cx - ev.clientX, dy: cy - ev.clientY };
    btn.setPointerCapture?.(ev.pointerId);
    btn.classList.add('dragging');
    drawLoupe(i, frame, img, loupe);
  });
  btn.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const r = img.getBoundingClientRect();
    const e = S.edit;
    moveCorner(i, ((ev.clientX + drag.dx - r.left) / r.width) * e.width, ((ev.clientY + drag.dy - r.top) / r.height) * e.height);
    drawLoupe(i, frame, img, loupe);
  });
  const end = (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    drag = null;
    btn.classList.remove('dragging');
    loupe.hidden = true;
  };
  btn.addEventListener('pointerup', end);
  btn.addEventListener('pointercancel', end);
  btn.addEventListener('keydown', (ev) => {
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key];
    if (!dir) return;
    ev.preventDefault();
    const e = S.edit;
    const step = (Math.max(e.width, e.height) / 250) * (ev.shiftKey ? 8 : 1);
    moveCorner(i, e.quad[i][0] + dir[0] * step, e.quad[i][1] + dir[1] * step);
  });
}

/** Magnifier above the finger: the photo around the corner, enlarged, with a cross-hair. */
function drawLoupe(i, frame, img, loupe) {
  const e = S.edit;
  if (!img.naturalWidth) return;
  const r = img.getBoundingClientRect();
  const size = 120; // CSS px
  const zoom = 2.5;
  const perCss = e.width / r.width; // photo px per CSS px
  const span = (size / zoom) * perCss; // photo px shown
  const nat = img.naturalWidth / e.width;
  const [x, y] = e.quad[i];
  const g = loupe.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, loupe.width, loupe.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, (x - span / 2) * nat, (y - span / 2) * nat, span * nat, span * nat, 0, 0, loupe.width, loupe.height);
  g.strokeStyle = '#ffffff';
  g.lineWidth = 4;
  g.beginPath();
  g.moveTo(loupe.width / 2, loupe.height / 2 - 26); g.lineTo(loupe.width / 2, loupe.height / 2 + 26);
  g.moveTo(loupe.width / 2 - 26, loupe.height / 2); g.lineTo(loupe.width / 2 + 26, loupe.height / 2);
  g.stroke();
  g.strokeStyle = '#e0302a';
  g.lineWidth = 2;
  g.stroke();
  const px = (x / e.width) * r.width;
  const py = (y / e.height) * r.height;
  // Above the finger; below it near the top edge. Kept within the frame horizontally.
  const top = py - size - 44 >= -40 ? py - size - 44 : py + 44;
  loupe.style.left = `${Math.min(r.width - size / 2, Math.max(size / 2, px)) - size / 2}px`;
  loupe.style.top = `${top}px`;
  loupe.hidden = false;
}

async function applyEdit() {
  const e = S.edit;
  if (!e || e.loading || e.working) return;
  if (!isConvex(e.quad)) {
    S.error = t('err.scanBadCorners');
    renderEditNote();
    deps.announce(S.error);
    return;
  }
  e.working = true;
  renderEditActions();
  try {
    const r = await scanOp('warp', { blob: e.blob, quad: e.quad });
    let page = e.pageId ? S.pages.find((p) => p.id === e.pageId) : null;
    if (!page) {
      page = { id: nextId++, filter: DEFAULT_FILTER, rot: 0, url: null, token: 0 };
      S.pages.push(page);
      S.current = S.pages.length - 1;
    } else S.current = S.pages.indexOf(page);
    Object.assign(page, { src: e.blob, srcPreview: e.preview, srcW: e.width, srcH: e.height, quad: e.quad.map((p) => p.slice()), base: r.base, baseW: r.width, baseH: r.height });
    clearResult();
    S.error = null;
    renderPreview(page);
    if (e.pageId) { closeEditor(); render(); scrollTo($('#scan-pages')); return; }
    nextPhoto();
  } catch (err) {
    e.working = false;
    S.error = deps.errorText(err);
    deps.announce(S.error);
    render();
  }
}

function cancelEdit() {
  const reedit = S.edit && S.edit.pageId;
  closeEditor();
  if (reedit) { render(); scrollTo($('#scan-pages')); return; }
  nextPhoto();
}

// ---------- pages

async function renderPreview(page) {
  const token = ++page.token;
  page.rendering = true;
  render();
  try {
    const r = await scanOp('render', { base: page.base, filter: page.filter, rotation: page.rot, maxSide: PREVIEW_SIDE, type: 'jpeg', quality: 0.85 });
    if (token !== page.token || !S.pages.includes(page)) return;
    if (page.url) URL.revokeObjectURL(page.url);
    page.url = URL.createObjectURL(r.blob);
  } catch (err) {
    if (token !== page.token) return;
    S.error = deps.errorText(err);
  }
  page.rendering = false;
  render();
}

const currentPage = () => S.pages[S.current] || null;

function setFilter(f) {
  const p = currentPage();
  if (!p || p.filter === f) return;
  p.filter = f;
  clearResult();
  renderPreview(p);
}

function rotate(d) {
  const p = currentPage();
  if (!p) return;
  p.rot = (p.rot + d + 4) % 4;
  clearResult();
  renderPreview(p);
}

function movePage(d) {
  const i = S.current;
  const j = i + d;
  if (i < 0 || j < 0 || j >= S.pages.length) return;
  [S.pages[i], S.pages[j]] = [S.pages[j], S.pages[i]];
  S.current = j;
  clearResult();
  render();
}

function deletePage() {
  const p = currentPage();
  if (!p) return;
  if (p.url) URL.revokeObjectURL(p.url);
  S.pages.splice(S.current, 1);
  S.current = Math.min(S.current, S.pages.length - 1);
  clearResult();
  deps.announce(t('scan.deleted'));
  render();
  if (!S.pages.length) $('#scan-take').focus();
}

function editCorners() {
  const p = currentPage();
  if (!p) return;
  openEditor({ blob: p.src, width: p.srcW, height: p.srcH, preview: p.srcPreview, quad: p.quad, found: true, pageId: p.id });
}

function resetAll() {
  if (S.pages.length && !confirm(t('scan.resetConfirm'))) return;
  for (const p of S.pages) if (p.url) URL.revokeObjectURL(p.url);
  S.pages = [];
  S.current = -1;
  S.error = null;
  clearResult();
  render();
  scrollTo($('#scan-view'));
  $('#scan-take').focus({ preventScroll: true });
}

function clearResult() {
  if (S.result) URL.revokeObjectURL(S.result.url);
  S.result = null;
}

// ---------- export

function stamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

async function save() {
  if (S.saving || !S.pages.length || S.pages.some((p) => !p.base)) return;
  S.saving = true;
  clearResult();
  S.error = null;
  render();
  try {
    const { format, pageSize, margin } = S.opts;
    const quality = S.opts.quality / 100;
    const name = `scan-${stamp()}`;
    let out;
    if (format === 'pdf') {
      const pages = [];
      for (const p of S.pages) {
        const type = p.filter === 'bw' ? 'png' : 'jpeg';
        const r = await scanOp('render', { base: p.base, filter: p.filter, rotation: p.rot, type, quality });
        pages.push({ blob: r.blob, width: r.width, height: r.height, type });
      }
      out = { name: `${name}.pdf`, blob: await scanOp('pdf', { pages, pageSize, margin }) };
    } else {
      const ext = format === 'png' ? 'png' : 'jpg';
      const files = [];
      for (let i = 0; i < S.pages.length; i++) {
        const p = S.pages[i];
        const r = await scanOp('render', { base: p.base, filter: p.filter, rotation: p.rot, type: format, quality });
        files.push({ name: S.pages.length > 1 ? `${name}-${i + 1}.${ext}` : `${name}.${ext}`, blob: r.blob });
      }
      out = files.length > 1 ? { name: `${name}.zip`, blob: await packZip(files, await loadLib('fflate')) } : files[0];
    }
    // Saved, never rendered in this origin (see app.js).
    S.result = { ...out, url: URL.createObjectURL(new Blob([out.blob], { type: 'application/octet-stream' })) };
    deps.announce(t('scan.saved', { name: out.name }));
  } catch (err) {
    S.error = deps.errorText(err);
    deps.announce(S.error);
  } finally {
    S.saving = false;
    render();
  }
  const link = document.querySelector('#scan-result .result-link');
  if (link) link.focus();
}

// ---------- rendering

function screen() {
  if (S.edit) return 'edit';
  return S.pages.length ? 'pages' : 'start';
}

export function render() {
  const view = $('#scan-view');
  if (!view) return;
  const focusKey = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.focus : null;
  const sc = screen();
  $('#scan-drop').hidden = sc !== 'start';
  $('#scan-edit').hidden = sc !== 'edit';
  $('#scan-pages').hidden = sc !== 'pages';
  view.querySelector('.intro').hidden = sc !== 'start';
  if (sc === 'edit') {
    buildStage();
    renderEditNote();
    renderEditActions();
  } else {
    const stage = $('#crop-stage');
    if (stage.dataset.for) { stage.replaceChildren(); stage.dataset.for = ''; }
  }
  if (sc === 'pages') renderPages();
  if (sc === 'start') renderStartError();
  if (focusKey) {
    const el = document.querySelector(`#scan-view [data-focus="${CSS.escape(focusKey)}"]`);
    if (el && el !== document.activeElement) el.focus({ preventScroll: true });
  }
}

function renderStartError() {
  const box = $('#scan-drop');
  box.querySelector('.note.error')?.remove();
  if (S.error) box.append(h('p', { class: 'note error', role: 'alert', text: S.error }));
}

function renderEditNote() {
  const e = S.edit;
  const note = $('#scan-edit-note');
  const count = $('#scan-edit-count');
  const showCount = !e.pageId && S.batch && S.batch.total > 1;
  count.hidden = !showCount;
  count.textContent = showCount ? t('scan.edit.count', { n: S.batch.n, total: S.batch.total }) : '';
  if (e.loading) { note.hidden = true; return; }
  note.hidden = false;
  note.classList.toggle('error', !!S.error);
  note.classList.toggle('info', !S.error);
  note.textContent = S.error || t(e.pageId ? 'scan.edit.reedit' : e.found ? 'scan.edit.found' : 'scan.edit.notFound');
}

function renderEditActions() {
  const e = S.edit;
  const disabled = !!(e.loading || e.working);
  $('#scan-apply').disabled = disabled;
  $('#scan-full').disabled = disabled;
  // A photo that is still opening cannot be cancelled half-way (its result would reopen the editor).
  $('#scan-cancel').disabled = disabled;
  const label = $('#scan-apply span');
  label.textContent = e.working ? t('scan.working') : !e.pageId && S.queue.length ? t('scan.applyNext') : t('scan.apply');
}

function renderPages() {
  const total = S.pages.length;
  if (S.current < 0 || S.current >= total) S.current = total - 1;
  const p = currentPage();
  $('#scan-count').textContent = String(total);

  const img = $('#page-img');
  if (p && p.url) {
    if (img.getAttribute('src') !== p.url) img.src = p.url;
    img.hidden = false;
    img.alt = t('scan.thumb', { n: S.current + 1, total });
  } else {
    img.hidden = true;
    img.removeAttribute('src');
  }
  $('#page-busy').hidden = !(p && (p.rendering || !p.url));

  // Filters
  const fs = $('#scan-filter');
  fs.replaceChildren(h('legend', { class: 'sr-only', text: t('scan.filter.label') }),
    ...FILTERS.map((f) => {
      const id = `scan-filter-${f}`;
      return h('span', { class: 'seg' },
        h('input', { type: 'radio', name: 'scan-filter', id, value: f, checked: p && p.filter === f, dataset: { focus: id }, onchange: () => setFilter(f) }),
        h('label', { for: id, text: t(`scan.filter.${f}`) }));
    }));

  // Page tools
  const tool = (key, ic, fn, disabled) => h('button', { type: 'button', class: 'tool', dataset: { focus: `tool-${key}`, tool: key }, disabled, onclick: fn },
    icon(ic), h('span', { text: t(`scan.tool.${key}`) }));
  $('#page-tools').replaceChildren(
    tool('rotl', 'rotl', () => rotate(-1)),
    tool('rotr', 'rotr', () => rotate(1)),
    tool('corners', 'crop', editCorners),
    tool('earlier', 'left', () => movePage(-1), S.current <= 0),
    tool('later', 'right', () => movePage(1), S.current >= total - 1),
    tool('delete', 'trash', deletePage));

  // Thumbnails
  $('#scan-thumbs').replaceChildren(...S.pages.map((pg, i) => h('li', {},
    h('button', { type: 'button', class: 'thumb-btn', 'aria-label': t('scan.thumb', { n: i + 1, total }), 'aria-current': i === S.current ? 'true' : null, dataset: { focus: `thumb-${pg.id}` },
      onclick: () => { S.current = i; render(); } },
    pg.url ? h('img', { src: pg.url, alt: '' }) : h('span', { class: 'spinner', 'aria-hidden': 'true' }),
    h('span', { class: 'thumb-num', 'aria-hidden': 'true', text: String(i + 1) })))));

  renderExportOptions();

  // Result / error
  const res = $('#scan-result');
  const parts = [];
  if (S.error) parts.push(h('p', { class: 'note error', role: 'alert', text: S.error }));
  if (S.result) {
    parts.push(h('ul', { class: 'results' }, h('li', {}, h('a', { class: 'result-link', href: S.result.url, download: S.result.name },
      icon('download'), h('span', { class: 'rname', text: S.result.name }), h('span', { class: 'rsize', text: sizeText(S.result.blob.size) })))));
  }
  res.replaceChildren(...parts);

  const save = $('#scan-save');
  const busy = S.saving || S.pages.some((pg) => !pg.base);
  save.disabled = busy;
  $('#scan-save-label').textContent = S.saving ? t('scan.working') : S.opts.format === 'pdf' ? t('scan.save.pdf') : t('scan.save.images');
}

function sizeText(n) {
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

function renderExportOptions() {
  const box = $('#scan-opts');
  const sig = `${S.opts.format}|${document.documentElement.lang}`;
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  const select = (key, labelKey, prefix) => {
    const id = `scan-opt-${key}`;
    return h('div', { class: 'field' }, h('label', { for: id, text: t(labelKey) }),
      h('select', { id, dataset: { focus: id }, onchange: (e) => { S.opts[key] = e.target.value; saveOpts(); clearResult(); render(); } },
        ...OPT_CHOICES[key].map((c) => h('option', { value: c, selected: S.opts[key] === c, text: t(`${prefix}.${c}`) }))));
  };
  const fields = [select('format', 'scan.opt.format', 'scan.fmt')];
  if (S.opts.format === 'pdf') fields.push(select('pageSize', 'scan.opt.pageSize', 'scan.size'), select('margin', 'scan.opt.margin', 'scan.margin'));
  if (S.opts.format !== 'png') {
    const id = 'scan-opt-quality';
    const out = h('output', { for: id, text: String(S.opts.quality) });
    fields.push(h('div', { class: 'field' }, h('div', { class: 'field-head' }, h('label', { for: id, text: t('scan.opt.quality') }), out),
      h('input', { type: 'range', id, min: 40, max: 100, step: 1, value: S.opts.quality, dataset: { focus: id },
        oninput: (e) => { out.textContent = e.target.value; S.opts.quality = Number(e.target.value); saveOpts(); clearResult(); renderResultOnly(); } })));
  }
  fields.push(h('p', { class: 'muted small scan-note', text: t('scan.note') }));
  box.replaceChildren(...fields);
}

function renderResultOnly() {
  const res = $('#scan-result');
  if (!S.result) res.querySelector('.results')?.remove();
}

// ---------- wiring

export function initScan(d) {
  deps = { ...deps, ...d };
  const camera = $('#scan-camera');
  const gallery = $('#scan-gallery');
  const pick = (input) => () => input.click();
  $('#scan-take').addEventListener('click', (e) => { e.stopPropagation(); camera.click(); });
  $('#scan-choose').addEventListener('click', (e) => { e.stopPropagation(); gallery.click(); });
  $('#scan-add-camera').addEventListener('click', pick(camera));
  $('#scan-add-gallery').addEventListener('click', pick(gallery));
  for (const input of [camera, gallery]) input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
  $('#scan-drop').addEventListener('click', (e) => { if (!e.target.closest('button, a, input, select')) gallery.click(); });
  $('#scan-apply').addEventListener('click', applyEdit);
  $('#scan-cancel').addEventListener('click', cancelEdit);
  $('#scan-full').addEventListener('click', () => { if (S.edit && !S.edit.loading) { S.edit.quad = fullQuad(S.edit.width, S.edit.height); S.error = null; updateStage(); renderEditNote(); } });
  $('#scan-save').addEventListener('click', save);
  $('#scan-reset').addEventListener('click', resetAll);
  $('#scan-edit-title').setAttribute('tabindex', '-1');
  return {
    addFiles,
    render: () => { $('#scan-opts').dataset.sig = ''; $('#crop-stage').dataset.for = ''; render(); },
    show: render,
  };
}
