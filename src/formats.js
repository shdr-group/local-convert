// Format registry: every file type LocalConvert knows about.
// Detection uses magic bytes first and the file extension second.

const ascii = (bytes, start, len) => {
  let s = '';
  const end = Math.min(bytes.length, start + len);
  for (let i = start; i < end; i++) s += String.fromCharCode(bytes[i]);
  return s;
};
const startsWith = (bytes, sig, offset = 0) => {
  if (bytes.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (bytes[offset + i] !== sig[i]) return false;
  return true;
};
const latin1Head = (bytes, max = 65536) => ascii(bytes, 0, max);

/** Reads the ISO-BMFF `ftyp` box: returns [majorBrand, ...compatibleBrands] or null. */
export function ftypBrands(bytes) {
  if (bytes.length < 16 || ascii(bytes, 4, 4) !== 'ftyp') return null;
  const size = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  const end = Math.min(bytes.length, size >= 16 ? size : 16);
  const brands = [ascii(bytes, 8, 4)];
  for (let i = 16; i + 4 <= end; i += 4) brands.push(ascii(bytes, i, 4));
  return brands;
}

const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs'];
const AVIF_BRANDS = ['avif', 'avis'];
const MP4_BRANDS = ['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'dash', 'M4V ', 'M4VH', 'M4VP', 'mmp4', 'MSNV', 'f4v '];

function textStart(bytes) {
  // Skip a UTF-8 BOM and leading whitespace; return lowercase start of the text.
  let i = startsWith(bytes, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) i++;
  return ascii(bytes, i, 4096).toLowerCase();
}

/**
 * Each format: id, label, ext (first is the default for output), mime, category,
 * optional `sniff(bytes, ext)` (strong = binary magic) and `sniffText` (weak, only
 * used when the extension is unknown), optional `lossy` (prefers JPEG when chaining).
 */
export const FORMATS = [
  // ---- images
  { id: 'png', label: 'PNG', ext: ['png'], mime: 'image/png', category: 'image',
    sniff: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { id: 'jpeg', label: 'JPEG', ext: ['jpg', 'jpeg', 'jfif', 'jpe'], mime: 'image/jpeg', category: 'image', lossy: true,
    sniff: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  { id: 'webp', label: 'WebP', ext: ['webp'], mime: 'image/webp', category: 'image', lossy: true,
    sniff: (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP' },
  { id: 'gif', label: 'GIF', ext: ['gif'], mime: 'image/gif', category: 'image',
    sniff: (b) => ascii(b, 0, 4) === 'GIF8' },
  { id: 'bmp', label: 'BMP', ext: ['bmp', 'dib'], mime: 'image/bmp', category: 'image',
    sniff: (b) => ascii(b, 0, 2) === 'BM' && b.length > 18 && [12, 40, 52, 56, 64, 108, 124].includes(b[14] | (b[15] << 8)) },
  { id: 'ico', label: 'ICO', ext: ['ico'], mime: 'image/x-icon', category: 'image',
    sniff: (b) => startsWith(b, [0, 0, 1, 0]) && b.length > 6 && (b[4] | (b[5] << 8)) > 0 && (b[4] | (b[5] << 8)) < 256 },
  { id: 'tiff', label: 'TIFF', ext: ['tif', 'tiff'], mime: 'image/tiff', category: 'image',
    sniff: (b) => startsWith(b, [0x49, 0x49, 0x2a, 0]) || startsWith(b, [0x4d, 0x4d, 0, 0x2a]) },
  { id: 'heic', label: 'HEIC/HEIF', ext: ['heic', 'heif', 'hif'], mime: 'image/heic', category: 'image', lossy: true,
    sniff: (b) => {
      const br = ftypBrands(b);
      if (!br) return false;
      if (br.some((x) => AVIF_BRANDS.includes(x))) return false;
      return br.some((x) => HEIC_BRANDS.includes(x)) || br[0] === 'mif1' || br[0] === 'msf1';
    } },
  { id: 'avif', label: 'AVIF', ext: ['avif'], mime: 'image/avif', category: 'image', lossy: true,
    sniff: (b) => { const br = ftypBrands(b); return !!br && br.some((x) => AVIF_BRANDS.includes(x)); } },
  { id: 'svg', label: 'SVG', ext: ['svg'], mime: 'image/svg+xml', category: 'image',
    sniffText: (b) => { const t = textStart(b); return t.startsWith('<') && t.includes('<svg'); } },

  // ---- documents
  { id: 'pdf', label: 'PDF', ext: ['pdf'], mime: 'application/pdf', category: 'document',
    sniff: (b) => ascii(b, 0, 1024).includes('%PDF-') },
  { id: 'docx', label: 'DOCX', ext: ['docx'], mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', category: 'document',
    sniff: (b) => isZip(b) && latin1Head(b).includes('word/') },
  { id: 'md', label: 'Markdown', ext: ['md', 'markdown', 'mdown'], mime: 'text/markdown', category: 'document' },
  { id: 'html', label: 'HTML', ext: ['html', 'htm', 'xhtml'], mime: 'text/html', category: 'document',
    sniffText: (b) => { const t = textStart(b); return t.startsWith('<!doctype html') || t.startsWith('<html'); } },
  { id: 'txt', label: 'TXT', ext: ['txt', 'text', 'log'], mime: 'text/plain', category: 'document' },

  // ---- tables
  { id: 'xlsx', label: 'XLSX', ext: ['xlsx', 'xlsm'], mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', category: 'table',
    sniff: (b) => isZip(b) && latin1Head(b).includes('xl/') },
  { id: 'xls', label: 'XLS', ext: ['xls'], mime: 'application/vnd.ms-excel', category: 'table',
    // Compound File Binary: also used by .doc/.ppt/.msg, so require a matching or missing extension.
    sniff: (b, ext) => startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) && (ext === 'xls' || ext === '') },
  { id: 'ods', label: 'ODS', ext: ['ods'], mime: 'application/vnd.oasis.opendocument.spreadsheet', category: 'table',
    sniff: (b) => isZip(b) && ascii(b, 30, 80).startsWith('mimetypeapplication/vnd.oasis.opendocument.spreadsheet') },
  { id: 'csv', label: 'CSV', ext: ['csv'], mime: 'text/csv', category: 'table' },
  { id: 'tsv', label: 'TSV', ext: ['tsv', 'tab'], mime: 'text/tab-separated-values', category: 'table' },

  // ---- data
  { id: 'json', label: 'JSON', ext: ['json'], mime: 'application/json', category: 'data',
    sniffText: (b) => { const t = textStart(b); return t.startsWith('{') || t.startsWith('['); } },
  { id: 'yaml', label: 'YAML', ext: ['yaml', 'yml'], mime: 'application/yaml', category: 'data' },
  { id: 'xml', label: 'XML', ext: ['xml'], mime: 'application/xml', category: 'data',
    sniffText: (b) => { const t = textStart(b); return t.startsWith('<?xml') && !t.includes('<svg'); } },

  // ---- archives
  { id: 'zip', label: 'ZIP', ext: ['zip'], mime: 'application/zip', category: 'archive',
    sniff: (b) => isZip(b) },
  // Pseudo format: "extract the files from an archive".
  { id: 'files', label: 'Files', ext: [], mime: 'application/octet-stream', category: 'archive', pseudo: true },

  // ---- audio / video (stage 2, beta)
  { id: 'mp3', label: 'MP3', ext: ['mp3'], mime: 'audio/mpeg', category: 'audio',
    sniff: (b) => ascii(b, 0, 3) === 'ID3' || (b.length > 2 && b[0] === 0xff && (b[1] & 0xe6) === 0xe2) },
  { id: 'wav', label: 'WAV', ext: ['wav', 'wave'], mime: 'audio/wav', category: 'audio',
    sniff: (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WAVE' },
  { id: 'ogg', label: 'OGG', ext: ['ogg', 'oga', 'opus'], mime: 'audio/ogg', category: 'audio',
    sniff: (b) => ascii(b, 0, 4) === 'OggS' },
  { id: 'flac', label: 'FLAC', ext: ['flac'], mime: 'audio/flac', category: 'audio',
    sniff: (b) => ascii(b, 0, 4) === 'fLaC' },
  { id: 'm4a', label: 'M4A', ext: ['m4a'], mime: 'audio/mp4', category: 'audio',
    sniff: (b) => { const br = ftypBrands(b); return !!br && (br[0] === 'M4A ' || br[0] === 'M4B '); } },
  { id: 'mp4', label: 'MP4', ext: ['mp4', 'm4v'], mime: 'video/mp4', category: 'video', lossy: true,
    sniff: (b) => { const br = ftypBrands(b); return !!br && MP4_BRANDS.includes(br[0]); } },
  { id: 'mov', label: 'MOV', ext: ['mov', 'qt'], mime: 'video/quicktime', category: 'video', lossy: true,
    sniff: (b) => { const br = ftypBrands(b); return !!br && br[0] === 'qt  '; } },
  { id: 'webm', label: 'WebM', ext: ['webm'], mime: 'video/webm', category: 'video', lossy: true,
    sniff: (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]) && ascii(b, 0, 64).includes('webm') },
  { id: 'mkv', label: 'MKV', ext: ['mkv'], mime: 'video/x-matroska', category: 'video', lossy: true,
    sniff: (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]) && !ascii(b, 0, 64).includes('webm') },
];

function isZip(b) {
  return startsWith(b, [0x50, 0x4b, 0x03, 0x04]) || startsWith(b, [0x50, 0x4b, 0x05, 0x06]);
}

const BY_ID = new Map(FORMATS.map((f) => [f.id, f]));
const BY_EXT = new Map();
for (const f of FORMATS) for (const e of f.ext) if (!BY_EXT.has(e)) BY_EXT.set(e, f);

// Container formats whose magic bytes are shared by several real formats.
const ZIP_FAMILY = new Set(['zip', 'docx', 'xlsx', 'ods']);
const ISO_FAMILY = new Set(['mp4', 'mov', 'm4a']);

export const getFormat = (id) => BY_ID.get(id) || null;
export const formatsByCategory = (cat) => FORMATS.filter((f) => f.category === cat);

/** Lowercase extension of a file name, without the dot ('' if none). */
export function extOf(name) {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

/** Registers an extra format at runtime (used by plug-in converters). */
export function addFormat(fmt) {
  if (!fmt || !fmt.id || BY_ID.has(fmt.id)) throw new Error('Invalid or duplicate format: ' + (fmt && fmt.id));
  FORMATS.push(fmt);
  BY_ID.set(fmt.id, fmt);
  for (const e of fmt.ext || []) if (!BY_EXT.has(e)) BY_EXT.set(e, fmt);
}

/**
 * Detects a file format.
 * @param {Uint8Array} head first bytes of the file (64 KiB recommended)
 * @param {string} name file name
 * @returns {{id: string, by: 'magic'|'extension'|'content'} | null}
 */
export function detectFormat(head, name) {
  const ext = extOf(name);
  const byExt = BY_EXT.get(ext) || null;

  let magic = null;
  for (const f of FORMATS) {
    if (f.sniff && f.sniff(head, ext)) { magic = f; break; }
  }
  if (magic) {
    // A generic container may hide a more specific type that the extension names.
    if (byExt && byExt.id !== magic.id) {
      if (magic.id === 'zip' && ZIP_FAMILY.has(byExt.id)) return { id: byExt.id, by: 'extension' };
      if (ISO_FAMILY.has(magic.id) && ISO_FAMILY.has(byExt.id)) return { id: byExt.id, by: 'extension' };
      if (magic.id === 'heic' && byExt.id === 'avif') return { id: 'avif', by: 'extension' };
    }
    return { id: magic.id, by: 'magic' };
  }
  if (byExt && !byExt.pseudo) {
    // A known binary format with the wrong magic bytes is not trusted.
    if (byExt.sniff && !['md', 'txt', 'csv', 'tsv', 'json', 'yaml', 'xml', 'html', 'svg'].includes(byExt.id)) {
      // e.g. "photo.png" that is not a PNG. MP3 without ID3 may start with junk: allow it.
      if (byExt.id !== 'mp3') return null;
    }
    return { id: byExt.id, by: 'extension' };
  }
  for (const f of FORMATS) {
    if (f.sniffText && f.sniffText(head)) return { id: f.id, by: 'content' };
  }
  return null;
}

/** Reads the first `n` bytes of a Blob as Uint8Array. */
export async function readHead(blob, n = 65536) {
  return new Uint8Array(await blob.slice(0, n).arrayBuffer());
}
