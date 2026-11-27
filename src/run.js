// Runs a planned conversion: chains steps, picks the Worker or the main thread
// for each step, and normalises results and errors.

import { getFormat } from './formats.js';
import { loadLib } from './libs.js';
import { ConvertError, sanitizeName, uniqueNames } from './util.js';

let worker = null;
let workerBroken = false;
let seq = 0;
const pending = new Map();

function getWorker() {
  if (workerBroken || typeof Worker === 'undefined') return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const m = e.data || {};
      const p = pending.get(m.id);
      if (!p) return;
      if (m.type === 'progress') p.progress(m.value);
      else if (m.type === 'done') { pending.delete(m.id); p.resolve(m.outputs); }
      else if (m.type === 'error') { pending.delete(m.id); p.reject(Object.assign(new ConvertError(m.error.code, m.error.params), { message: m.error.message })); }
    };
    worker.onerror = (e) => {
      // A crashed or unsupported module worker: fall back to the main thread for good.
      e.preventDefault?.();
      workerBroken = true;
      worker = null;
      for (const [id, p] of pending) { pending.delete(id); p.reject(new ConvertError('needsMain')); }
    };
  } catch {
    workerBroken = true;
    worker = null;
  }
  return worker;
}

function runInWorker(conv, input, target, opts, progress) {
  const w = getWorker();
  if (!w) return Promise.reject(new ConvertError('needsMain'));
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, progress });
    w.postMessage({ type: 'run', id, convId: conv.id, target, opts, input });
  });
}

async function runStep(conv, input, target, opts, progress) {
  const canWorker = conv.env !== 'main' && (!conv.workerCheck || conv.workerCheck());
  if (canWorker) {
    try {
      return await runInWorker(conv, input, target, opts, progress);
    } catch (e) {
      if (!(e instanceof ConvertError) || e.code !== 'needsMain') throw e;
    }
  }
  return conv.convert(input, target, opts, { env: 'main', loadLib, progress });
}

const toInput = (o, format) => ({ blob: o.blob, name: o.name, format });

/**
 * Converts one file along a route ([{conv, from, to}], one or two steps).
 * @returns {Promise<Array<{name: string, blob: Blob}>>}
 */
export async function convertFile(file, route, opts, onProgress = () => {}) {
  let items = [toInput({ blob: file.blob, name: file.name }, route[0].from)];
  for (let s = 0; s < route.length; s++) {
    const step = route[s];
    const next = [];
    for (let i = 0; i < items.length; i++) {
      const base = (s + i / items.length) / route.length;
      const span = 1 / route.length / items.length;
      const outs = await runStep(step.conv, items[i], step.to, opts, (v) => onProgress(base + span * Math.min(1, Math.max(0, v))));
      for (const o of outs) next.push(toInput(o, step.to));
    }
    items = next;
  }
  onProgress(1);
  return finalize(items);
}

/**
 * Runs a multi-file action. `pre` maps an input format to a one-step route that
 * first brings that file into a format the action accepts (or null).
 */
export async function convertMany(files, action, opts, onProgress = () => {}) {
  const inputs = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const pre = action.pre.get(f.format);
    if (pre) {
      const outs = await convertFile(f, pre, opts, (v) => onProgress((i + v) / files.length / 2));
      for (const o of outs) inputs.push(toInput(o, pre[pre.length - 1].to));
    } else inputs.push(toInput(f, f.format));
  }
  const outs = await runStep(action.conv, inputs, action.to, opts, (v) => onProgress(0.5 + v / 2));
  onProgress(1);
  return finalize(outs);
}

function finalize(items) {
  if (!Array.isArray(items) || !items.length) throw new ConvertError('noOutput');
  const names = uniqueNames(items.map((o) => sanitizeName(o.name)));
  return items.map((o, i) => ({ name: names[i], blob: o.blob }));
}

/** MIME type for a result file name (for nicer downloads). */
export function mimeFor(formatId) {
  return getFormat(formatId)?.mime || 'application/octet-stream';
}
