// Generates the non-image test fixtures in tests/fixtures/ (synthetic data only).
// Usage: node tests/make-fixtures.mjs   (images: python tests/make-fixtures.py)

import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('./fixtures/', import.meta.url));
mkdirSync(dir, { recursive: true });
const vendor = (p) => new URL(`../vendor/${p}`, import.meta.url).href;
const out = (name, data) => { writeFileSync(dir + name, data); console.log('wrote', name); };

const XLSX = await import(vendor('xlsx-0.20.3/xlsx.mjs'));
const { PDFDocument, StandardFonts, rgb } = await import(vendor('pdf-lib-1.17.1/pdf-lib.esm.min.js'));
const fflate = await import(vendor('fflate-0.8.2/browser.js'));

// ---- tables
const people = [
  ['Name', 'City', 'Amount', 'Note'],
  ['Alice', 'Tashkent', 1200.5, 'first, with comma'],
  ['Bob', 'Samarqand', 30, 'quote "inside"'],
  ['Дилноза', 'Бухоро', 7, 'Кириллица'],
  ['Zoë', 'Xiva', 0.25, 'line\nbreak'],
];
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(people), 'People');
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Item', 'Qty'], ['Bolt', 100], ['Nut', 250]]), 'Stock');
out('sample.xlsx', Buffer.from(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
out('sample.csv', 'Name,City,Amount\r\nAlice,Tashkent,1200.5\r\nBob,"Samarqand, UZ",30\r\nДилноза,Бухоро,7\r\n');
out('sample-semicolon.csv', 'a;b;c\n1;2;3\n4;"5;5";6\n');
out('sample.json', JSON.stringify([{ id: 1, name: 'Alice', tags: ['a', 'b'] }, { id: 2, name: 'Bob', active: true }], null, 2));
out('sample.yaml', 'title: Demo\nitems:\n  - id: 1\n    name: Alice\n  - id: 2\n    name: Bob\n');
out('sample.xml', '<?xml version="1.0"?>\n<catalog lang="en">\n  <book id="1"><title>First &amp; best</title><price>10</price></book>\n  <book id="2"><title>Second</title><price>12.5</price></book>\n</catalog>\n');

// ---- text
out('sample.md', '# Hello LocalConvert\n\nSome **bold** and *italic* text with a [link](https://example.org).\n\n- one\n- two\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1))\n');
out('sample.html', '<!doctype html><html><head><title>T</title><style>p{color:red}</style><script>alert(1)</script></head><body><h1>Title</h1><p>Hello <b>world</b> &amp; friends.</p><ul><li>One</li><li>Two</li></ul><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table></body></html>');
// "Привет, мир" in windows-1251
out('cp1251.txt', Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x2c, 0x20, 0xec, 0xe8, 0xf0, 0x0d, 0x0a]));
out('utf16.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Salom, dunyo! Привет\n', 'utf16le')]));

// ---- PDF (3 pages with text)
{
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 3; i++) {
    const page = doc.addPage([300, 200]);
    page.drawRectangle({ x: 10, y: 10, width: 280, height: 180, color: rgb(0.9, 0.95, 0.93) });
    page.drawText(`Page ${i} of LocalConvert sample`, { x: 24, y: 100, size: 14, font, color: rgb(0.1, 0.2, 0.2) });
  }
  out('sample.pdf', Buffer.from(await doc.save()));
}
{
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([200, 200]).drawText('Second file', { x: 20, y: 100, size: 14, font });
  out('second.pdf', Buffer.from(await doc.save()));
}

// ---- DOCX (minimal valid WordprocessingML)
{
  const enc = (s) => new TextEncoder().encode(s);
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const files = {
    '[Content_Types].xml': enc('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'),
    '_rels/.rels': enc('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/_rels/document.xml.rels': enc('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'),
    'word/styles.xml': enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W}><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`),
    'word/document.xml': enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>`
      + '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Quarterly note</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t xml:space="preserve">Plain paragraph with </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold words</w:t></w:r><w:r><w:t>.</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>Ikkinchi xatboshi — Второй абзац.</w:t></w:r></w:p>'
      + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Cell B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
      + '</w:body></w:document>'),
  };
  out('sample.docx', Buffer.from(fflate.zipSync(files)));
}

// ---- ZIP and a tiny "bomb" (declares a huge ratio)
out('sample.zip', Buffer.from(fflate.zipSync({ 'docs/readme.txt': new TextEncoder().encode('hello from zip\n'), '../evil/../name.txt': new TextEncoder().encode('path test\n') })));
out('bomb.zip', Buffer.from(fflate.zipSync({ 'zeros.bin': [new Uint8Array(60 * 1024 * 1024), { level: 9 }] })));
