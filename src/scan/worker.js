// Module Worker for the scanner: decoding, detection, warp, filters and PDF run
// here so a 12 MP photo never freezes the page.
// Protocol: { id, op, args } -> { id, result } | { id, error: { code, params, message } }

import { loadPhoto, warpPhoto, renderPage, buildPdf } from './process.js';
import { loadLib } from '../libs.js';

const OPS = {
  load: loadPhoto,
  warp: warpPhoto,
  render: renderPage,
  pdf: (args) => buildPdf(args, loadLib),
};

self.onmessage = async (e) => {
  const { id, op, args } = e.data || {};
  try {
    if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function') {
      throw Object.assign(new Error('no OffscreenCanvas'), { code: 'needsMain' });
    }
    if (!OPS[op]) throw Object.assign(new Error('unknown op'), { code: 'internal' });
    self.postMessage({ id, result: await OPS[op](args) });
  } catch (err) {
    self.postMessage({ id, error: { code: (err && err.code) || 'failed', params: (err && err.params) || {}, message: String((err && err.message) || err) } });
  }
};
