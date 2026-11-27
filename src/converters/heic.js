// HEIC/HEIF photos (iPhone) through libheif compiled to WebAssembly (LGPL-3.0,
// loaded as a separate, unmodified file only when a HEIC file is converted).

import { register } from '../registry.js';
import { ConvertError, outName } from '../util.js';
import { encodeImage, rgbaCanvas, IMAGE_OPTIONS, METADATA_NOTE, hasOffscreen } from '../lib/raster.js';
import { checkPixels } from '../lib/inspect.js';

register({
  id: 'heic',
  from: ['heic'],
  to: ['png', 'jpeg'],
  env: 'any',
  note: METADATA_NOTE,
  workerCheck: hasOffscreen,
  options: IMAGE_OPTIONS,
  async convert(input, target, opts, ctx) {
    const libheif = await ctx.loadLib('libheif');
    ctx.progress(0.2);
    const decoder = new libheif.HeifDecoder();
    let images;
    try {
      images = decoder.decode(new Uint8Array(await input.blob.arrayBuffer()));
    } catch {
      throw new ConvertError('cannotDecode', { format: 'HEIC' });
    }
    if (!images || !images.length) throw new ConvertError('cannotDecode', { format: 'HEIC' });
    const image = images[0];
    const w = image.get_width();
    const h = image.get_height();
    checkPixels(w, h);
    const rgba = await new Promise((resolve, reject) => {
      image.display({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }, (out) => {
        if (!out) reject(new ConvertError('cannotDecode', { format: 'HEIC' }));
        else resolve(out.data);
      });
    });
    for (const im of images) { try { im.free(); } catch { /* ignore */ } }
    ctx.progress(0.7);
    const canvas = rgbaCanvas(rgba, w, h);
    const blob = await encodeImage(canvas, w, h, target, opts);
    return [{ name: outName(input.name, target === 'jpeg' ? 'jpg' : target), blob }];
  },
});
