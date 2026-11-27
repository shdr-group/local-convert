// Text encoding detection for the "fix encoding" converter. Pure JavaScript.

export const ENCODINGS = ['utf-8', 'utf-16le', 'utf-16be', 'windows-1251', 'koi8-r', 'ibm866', 'windows-1252', 'iso-8859-1'];

function isValidUtf8(b) {
  let i = 0;
  const n = b.length;
  while (i < n) {
    const c = b[i];
    if (c < 0x80) { i++; continue; }
    let need;
    if (c >= 0xc2 && c <= 0xdf) need = 1;
    else if (c >= 0xe0 && c <= 0xef) need = 2;
    else if (c >= 0xf0 && c <= 0xf4) need = 3;
    else return false;
    for (let k = 1; k <= need; k++) if (i + k >= n || (b[i + k] & 0xc0) !== 0x80) return i + k >= n ? 'truncated' : false;
    i += need + 1;
  }
  return true;
}

// Frequent Russian/Uzbek-Cyrillic lower-case letters: о е а и н т с р в л к.
const FREQ = 'оеаинтсрвлкмдпуяыьгзбчйхжшюцщэфъёўқғҳ';

function cyrScore(text) {
  let good = 0;
  let bad = 0;
  for (const ch of text) {
    const lower = ch.toLowerCase();
    const idx = FREQ.indexOf(lower);
    if (idx >= 0) good += idx < 11 ? 3 : 1;
    else if (ch >= 'Ѐ' && ch <= 'ӿ') good += 0.5;
    else if (/[─-◿ -¿]/.test(ch)) bad += 2; // box drawing, Latin-1 symbols
  }
  return good - bad;
}

/**
 * Detects the encoding of a byte array.
 * @returns {{ encoding: string, bom: number }} bom = number of BOM bytes to skip
 */
export function detectEncoding(bytes) {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { encoding: 'utf-8', bom: 3 };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: 'utf-16le', bom: 2 };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: 'utf-16be', bom: 2 };
  const sample = bytes.subarray(0, 65536);
  // UTF-16 without BOM: many zero bytes on one side.
  let zEven = 0;
  let zOdd = 0;
  for (let i = 0; i < sample.length; i++) if (sample[i] === 0) (i % 2 ? zOdd++ : zEven++);
  const half = sample.length / 2;
  if (half > 2 && zOdd > half * 0.3 && zEven < half * 0.05) return { encoding: 'utf-16le', bom: 0 };
  if (half > 2 && zEven > half * 0.3 && zOdd < half * 0.05) return { encoding: 'utf-16be', bom: 0 };
  const utf8 = isValidUtf8(sample);
  if (utf8 === true || (utf8 === 'truncated' && sample.length < bytes.length)) return { encoding: 'utf-8', bom: 0 };
  // Single-byte: pick the Cyrillic code page that produces the most natural text.
  let best = 'windows-1251';
  let bestScore = -Infinity;
  for (const enc of ['windows-1251', 'koi8-r', 'ibm866']) {
    const s = cyrScore(new TextDecoder(enc).decode(sample));
    if (s > bestScore) { bestScore = s; best = enc; }
  }
  if (bestScore <= 0) best = 'windows-1252';
  return { encoding: best, bom: 0 };
}

/** Decodes bytes to a string with the given encoding, or auto-detects it. */
export function decodeBytes(bytes, encoding = 'auto') {
  if (encoding === 'auto') {
    const d = detectEncoding(bytes);
    return { text: new TextDecoder(d.encoding).decode(bytes.subarray(d.bom)), encoding: d.encoding };
  }
  const td = new TextDecoder(encoding);
  return { text: td.decode(bytes), encoding };
}
