// TIFF images through UTIF.js (MIT). Multi-page TIFFs give one image per page.

import { register } from '../registry.js';
import { ConvertError, outName } from '../util.js';
import { encodeImage, rgbaCanvas, IMAGE_OPTIONS, METADATA_NOTE, hasOffscreen } from '../lib/raster.js';
import { checkPixels } from '../lib/inspect.js';

register({
  id: 'tiff',
  from: ['tiff'],
  to: ['png', 'jpeg'],
  env: 'any',
  note: METADATA_NOTE,
  workerCheck: hasOffscreen,
  options: IMAGE_OPTIONS,
  async convert(input, target, opts, ctx) {
    const UTIF = await ctx.loadLib('utif');
    const buf = await input.blob.arrayBuffer();
    let ifds;
    try {
      ifds = UTIF.decode(buf);
    } catch {
      throw new ConvertError('cannotDecode', { format: 'TIFF' });
    }
    // Keep real pages (skip thumbnails / sub-IFDs without image size).
    const pages = ifds.filter((ifd) => ifd.t256 && ifd.t257);
    if (!pages.length) throw new ConvertError('cannotDecode', { format: 'TIFF' });
    const out = [];
    const ext = target === 'jpeg' ? 'jpg' : target;
    for (let i = 0; i < pages.length; i++) {
      const ifd = pages[i];
      checkPixels(ifd.t256[0], ifd.t257[0]);
      try { UTIF.decodeImage(buf, ifd, ifds); } catch { throw new ConvertError('cannotDecode', { format: 'TIFF' }); }
      const rgba = UTIF.toRGBA8(ifd);
      const w = ifd.width;
      const h = ifd.height;
      const blob = await encodeImage(rgbaCanvas(rgba, w, h), w, h, target, opts);
      out.push({ name: outName(input.name, ext, pages.length > 1 ? `-p${i + 1}` : ''), blob });
      ctx.progress((i + 1) / pages.length);
    }
    return out;
  },
});
