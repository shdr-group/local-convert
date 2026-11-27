// ZIP archives with fflate (MIT): pack files, list and extract.

import { register } from '../registry.js';
import { ConvertError, LIMITS, outName, sanitizeName, uniqueNames } from '../util.js';
import { zipStats } from '../lib/inspect.js';

const ALREADY_COMPRESSED = /\.(zip|gz|7z|rar|xz|bz2|jpe?g|png|gif|webp|avif|heic|mp3|mp4|m4a|mov|webm|mkv|ogg|flac|docx|xlsx|pptx|ods|odt|pdf)$/i;

/** Packs [{name, blob}] into a ZIP Blob. */
export async function packZip(files, fflate, progress = () => {}) {
  const names = uniqueNames(files.map((f) => sanitizeName(f.name)));
  const data = {};
  for (let i = 0; i < files.length; i++) {
    const bytes = new Uint8Array(await files[i].blob.arrayBuffer());
    data[names[i]] = [bytes, { level: ALREADY_COMPRESSED.test(names[i]) ? 0 : 6, mtime: new Date() }];
    progress((i + 1) / (files.length + 1));
  }
  const out = fflate.zipSync(data);
  return new Blob([out], { type: 'application/zip' });
}

register({
  id: 'zip-pack',
  from: ['*'],
  to: ['zip'],
  labels: { zip: { en: 'ZIP (compress)', uz: 'ZIP (siqish)', ru: 'ZIP (сжать)' } },
  async convert(input, target, opts, ctx) {
    const fflate = await ctx.loadLib('fflate');
    return [{ name: outName(input.name, 'zip'), blob: await packZip([input], fflate, ctx.progress) }];
  },
});

register({
  id: 'zip-pack-multi',
  multi: true,
  from: ['*'],
  to: ['zip'],
  labels: { zip: { en: 'Pack all into one ZIP', uz: 'Hammasini bitta ZIP ga', ru: 'Упаковать всё в один ZIP' } },
  async convert(inputs, target, opts, ctx) {
    const fflate = await ctx.loadLib('fflate');
    return [{ name: 'files.zip', blob: await packZip(inputs, fflate, ctx.progress) }];
  },
});

/** Turns a path inside an archive into a safe flat download name. */
export function entryName(path) {
  const parts = String(path).split(/[\\/]+/).filter((p) => p && p !== '.' && p !== '..');
  return sanitizeName(parts.join('_'), 'file');
}

register({
  id: 'zip-extract',
  from: ['zip'],
  to: ['files'],
  chainable: false,
  labels: { files: { en: 'Extract files', uz: 'Fayllarni chiqarish', ru: 'Извлечь файлы' } },
  async convert(input, target, opts, ctx) {
    const bytes = new Uint8Array(await input.blob.arrayBuffer());
    zipStats(bytes); // entry count, declared sizes and ratio checks
    const fflate = await ctx.loadLib('fflate');
    const out = [];
    let total = 0;
    let failed = false;
    await new Promise((resolve, rejectRaw) => {
      const reject = (e) => { failed = true; rejectRaw(e); };
      const unzip = new fflate.Unzip();
      unzip.register(fflate.UnzipInflate);
      unzip.onfile = (file) => {
        if (file.name.endsWith('/')) return; // directory
        const chunks = [];
        let size = 0;
        file.ondata = (err, chunk, final) => {
          if (err) { reject(new ConvertError('badZip', { detail: err.message })); return; }
          size += chunk.length;
          total += chunk.length;
          // Enforce limits on the real decompressed bytes, not the declared ones.
          if (total > LIMITS.maxZipTotal) { file.terminate(); reject(new ConvertError('zipTooBig', { maxMb: Math.round(LIMITS.maxZipTotal / 1048576) })); return; }
          chunks.push(chunk);
          if (final) out.push({ name: entryName(file.name), blob: new Blob(chunks), size });
        };
        if (file.compression !== 0 && file.compression !== 8) { reject(new ConvertError('zipMethod', { detail: file.name })); return; }
        file.start();
      };
      try {
        const step = 1 << 20;
        for (let i = 0; i < bytes.length && !failed; i += step) {
          unzip.push(bytes.subarray(i, Math.min(bytes.length, i + step)), i + step >= bytes.length);
          ctx.progress(Math.min(1, (i + step) / bytes.length));
        }
        resolve();
      } catch (e) {
        reject(e instanceof ConvertError ? e : new ConvertError('badZip', { detail: e && e.message }));
      }
    });
    if (!out.length) throw new ConvertError('zipEmpty');
    const names = uniqueNames(out.map((f) => f.name));
    return out.map((f, i) => ({ name: names[i], blob: f.blob }));
  },
});
