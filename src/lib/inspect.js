// Cheap header inspection before expensive decoding: image dimensions and ZIP
// central-directory totals. Used to refuse decompression/pixel bombs early.

import { ConvertError, LIMITS } from '../util.js';

const u16le = (b, o) => b[o] | (b[o + 1] << 8);
const u32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u16be = (b, o) => (b[o] << 8) | b[o + 1];
const u32be = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

/** Returns {width, height} from the header of PNG/JPEG/GIF/BMP/WebP, or null. */
export function imageSize(b, format) {
  try {
    switch (format) {
      case 'png':
        return b.length >= 24 ? { width: u32be(b, 16), height: u32be(b, 20) } : null;
      case 'gif':
        return b.length >= 10 ? { width: u16le(b, 6), height: u16le(b, 8) } : null;
      case 'bmp': {
        if (b.length < 26) return null;
        if (u32le(b, 14) === 12) return { width: u16le(b, 18), height: u16le(b, 20) };
        return { width: Math.abs(u32le(b, 18) | 0), height: Math.abs(u32le(b, 22) | 0) };
      }
      case 'webp': {
        const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
        if (kind === 'VP8X') return { width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
        if (kind === 'VP8L') {
          const bits = u32le(b, 21);
          return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
        }
        if (kind === 'VP8 ') return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
        return null;
      }
      case 'jpeg': {
        let o = 2;
        while (o + 9 < b.length) {
          if (b[o] !== 0xff) { o++; continue; }
          const marker = b[o + 1];
          if (marker === 0xff) { o++; continue; }
          if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            return { width: u16be(b, o + 7), height: u16be(b, o + 5) };
          }
          if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { o += 2; continue; }
          o += 2 + u16be(b, o + 2);
        }
        return null;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/**
 * Removes metadata segments from a JPEG without re-encoding it: EXIF/XMP (APP1),
 * IPTC (APP13), other APPn and comments. Keeps APP0 (JFIF), APP2 (ICC colour
 * profile) and APP14 (Adobe colour transform), which affect how colours look.
 */
export function stripJpegMetadata(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return b;
  const keep = [b.subarray(0, 2)];
  let o = 2;
  while (o + 4 <= b.length) {
    if (b[o] !== 0xff) return b; // unexpected layout: leave the file untouched
    const m = b[o + 1];
    if (m === 0xff) { o++; continue; }
    if (m === 0xda) { keep.push(b.subarray(o)); break; } // start of scan: copy the rest
    const len = u16be(b, o + 2);
    if (len < 2 || o + 2 + len > b.length) return b;
    const isApp = m >= 0xe0 && m <= 0xef;
    const drop = (isApp && m !== 0xe0 && m !== 0xe2 && m !== 0xee) || m === 0xfe;
    if (!drop) keep.push(b.subarray(o, o + 2 + len));
    o += 2 + len;
  }
  const out = new Uint8Array(keep.reduce((n, p) => n + p.length, 0));
  let p = 0;
  for (const part of keep) { out.set(part, p); p += part.length; }
  return out;
}

/** Throws when an image would be too large to decode safely. */
export function checkPixels(width, height) {
  if (!(width > 0 && height > 0)) return;
  if (width * height > LIMITS.maxImagePixels) {
    throw new ConvertError('imageTooLarge', { width, height, maxMp: Math.round(LIMITS.maxImagePixels / 1e6) });
  }
}

/**
 * Reads a ZIP central directory and returns { entries, total } (declared
 * uncompressed bytes). Throws on obvious bombs. Data is not decompressed.
 */
export function zipStats(b) {
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x05 && b[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) throw new ConvertError('badZip');
  let count = u16le(b, eocd + 10);
  let cdOff = u32le(b, eocd + 16);
  if (cdOff === 0xffffffff || count === 0xffff) {
    // ZIP64: read the ZIP64 end record via its locator.
    const loc = eocd - 20;
    if (loc >= 0 && u32le(b, loc) === 0x07064b50) {
      const z = Number(u32le(b, loc + 8)) + Number(u32le(b, loc + 12)) * 2 ** 32;
      if (z + 56 <= b.length && u32le(b, z) === 0x06064b50) {
        count = Number(u32le(b, z + 32)) + Number(u32le(b, z + 36)) * 2 ** 32;
        cdOff = Number(u32le(b, z + 48)) + Number(u32le(b, z + 52)) * 2 ** 32;
      }
    }
  }
  if (count > LIMITS.maxZipEntries) throw new ConvertError('zipTooMany', { max: LIMITS.maxZipEntries });
  let total = 0;
  let o = cdOff;
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (o + 46 > b.length || u32le(b, o) !== 0x02014b50) throw new ConvertError('badZip');
    const csize = u32le(b, o + 20);
    let usize = u32le(b, o + 24);
    const nlen = u16le(b, o + 28);
    const xlen = u16le(b, o + 30);
    const clen = u16le(b, o + 32);
    if (usize === 0xffffffff) {
      // ZIP64: the real size is in extra field 0x0001.
      usize = Infinity;
      let x = o + 46 + nlen;
      const xend = x + xlen;
      while (x + 4 <= xend && x + 4 <= b.length) {
        const id = u16le(b, x);
        const sz = u16le(b, x + 2);
        if (id === 1 && sz >= 8 && x + 12 <= b.length) { usize = u32le(b, x + 4) + u32le(b, x + 8) * 2 ** 32; break; }
        x += 4 + sz;
      }
    }
    const name = new TextDecoder().decode(b.subarray(o + 46, o + 46 + nlen));
    entries.push({ name, csize, usize });
    total += usize;
    if (total > LIMITS.maxZipTotal) throw new ConvertError('zipTooBig', { maxMb: Math.round(LIMITS.maxZipTotal / 1048576) });
    if (usize > 50 * 1048576 && csize > 0 && usize / csize > LIMITS.maxZipRatio) throw new ConvertError('zipBomb');
    o += 46 + nlen + xlen + clen;
  }
  return { entries, total };
}
