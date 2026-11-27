// Module Worker that runs converters off the main thread.
// Protocol: { type: 'run', id, convId, target, opts, input } ->
//           { type: 'progress', id, value } | { type: 'done', id, outputs } | { type: 'error', id, error }

import './converters/index.js';
import { getConverter } from './registry.js';
import { loadLib } from './libs.js';

self.onmessage = async (e) => {
  const msg = e.data || {};
  if (msg.type === 'ping') { self.postMessage({ type: 'pong' }); return; }
  if (msg.type !== 'run') return;
  const { id, convId, target, opts, input } = msg;
  try {
    const conv = getConverter(convId);
    if (!conv) throw Object.assign(new Error('Unknown converter'), { code: 'internal' });
    const ctx = {
      env: 'worker',
      loadLib,
      progress: (value) => self.postMessage({ type: 'progress', id, value }),
    };
    const outputs = await conv.convert(input, target, opts || {}, ctx);
    self.postMessage({ type: 'done', id, outputs });
  } catch (err) {
    self.postMessage({
      type: 'error',
      id,
      error: { code: err && err.code ? err.code : 'failed', params: (err && err.params) || {}, message: String((err && err.message) || err) },
    });
  }
};
