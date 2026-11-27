// Main-thread side of the scan Worker. Falls back to running the same code on
// the main thread when module Workers or OffscreenCanvas are not available.

import { ConvertError } from '../util.js';
import { loadLib } from '../libs.js';

let worker = null;
let broken = false;
let seq = 0;
const pending = new Map();

function getWorker() {
  if (broken || typeof Worker === 'undefined') return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const { id, result, error } = e.data || {};
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (error) p.reject(Object.assign(new ConvertError(error.code, error.params), { message: error.message }));
      else p.resolve(result);
    };
    worker.onerror = (e) => {
      e.preventDefault?.();
      broken = true;
      worker = null;
      for (const [id, p] of pending) { pending.delete(id); p.reject(new ConvertError('needsMain')); }
    };
  } catch {
    broken = true;
    worker = null;
  }
  return worker;
}

async function local(op, args) {
  const m = await import('./process.js');
  if (op === 'load') return m.loadPhoto(args);
  if (op === 'warp') return m.warpPhoto(args);
  if (op === 'render') return m.renderPage(args);
  if (op === 'pdf') return m.buildPdf(args, loadLib);
  throw new ConvertError('internal');
}

/** Runs a scan operation ('load' | 'warp' | 'render' | 'pdf'), in the Worker when possible. */
export async function scanOp(op, args) {
  const w = getWorker();
  if (w) {
    try {
      return await new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        w.postMessage({ id, op, args });
      });
    } catch (e) {
      if (!(e instanceof ConvertError) || e.code !== 'needsMain') throw e;
      broken = true;
    }
  }
  return local(op, args);
}
