import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDelimited, sniffDelimiter, toDelimited, toMarkdownTable, toHtmlTable, findRecords, recordsToRows, rowsToRecords, typeCells } from '../src/lib/table-text.js';
import { htmlToText, htmlToMarkdown, parseHtml } from '../src/lib/html.js';
import { xmlToJson, jsonToXml, xmlName } from '../src/lib/xml.js';
import { detectEncoding, decodeBytes } from '../src/lib/encoding.js';
import { fixture } from './helpers.mjs';

test('CSV parsing: quotes, newlines, delimiters, BOM', () => {
  assert.deepEqual(parseDelimited('a,b\r\n"x, y","he said ""hi"""\n'), [['a', 'b'], ['x, y', 'he said "hi"']]);
  assert.deepEqual(parseDelimited('﻿a;b\n1;2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseDelimited('"multi\nline",z'), [['multi\nline', 'z']]);
  assert.equal(sniffDelimiter('a\tb\tc\n1\t2\t3'), '\t');
  assert.equal(sniffDelimiter('a;b;c\n1;2;3'), ';');
  assert.deepEqual(parseDelimited('a,,c\n'), [['a', '', 'c']]);
});

test('CSV writing round-trips and guards formulas', () => {
  const rows = [['n', 'v'], ['x, y', 'q"uote'], ['line\nbreak', ' pad']];
  assert.deepEqual(parseDelimited(toDelimited(rows)), rows);
  const out = toDelimited([['=HYPERLINK("x")', '+998901234567', '-5', '@SUM(A1)', '-abc']]);
  assert.equal(out, '"\'=HYPERLINK(""x"")",+998901234567,-5,\'@SUM(A1),\'-abc\r\n');
  assert.equal(toDelimited([[1, 2.5]], ';'), '1;2.5\r\n');
});

test('typeCells keeps ids and leading zeros as text', () => {
  assert.deepEqual(typeCells([['007', '12', '-3.5', '1e5', '12345678901234567', 'x']]), [['007', 12, -3.5, '1e5', '12345678901234567', 'x']]);
});

test('Markdown and HTML tables escape content', () => {
  assert.equal(toMarkdownTable([['a|b', 'c'], ['1', '<x>']]), '| a\\|b | c |\n| --- | --- |\n| 1 | <x> |\n');
  const html = toHtmlTable([['<h>'], ['<script>alert(1)</script>']]);
  assert.ok(html.includes('&lt;script&gt;') && !html.includes('<script>'));
});

test('records <-> rows', () => {
  assert.deepEqual(recordsToRows([{ a: 1 }, { b: { c: 2 } }]), [['a', 'b'], [1, ''], ['', '{"c":2}']]);
  assert.deepEqual(rowsToRecords([['a', '', 'a'], [1, 2, 3], ['', '', '']]), [{ a: 1, column2: 2, a_2: 3 }]);
  assert.deepEqual(findRecords({ meta: 1, data: { items: [{ x: 1 }] } }), [{ x: 1 }]);
  assert.deepEqual(findRecords({ a: 1 }), [{ a: 1 }]);
});

test('HTML to text drops scripts and keeps structure', () => {
  const html = fixture('sample.html').toString();
  const txt = htmlToText(html);
  assert.ok(!txt.includes('alert') && !txt.includes('color:red'));
  assert.match(txt, /^Title\n\nHello world & friends\.\n\n- One\n- Two\n\nA\tB\n1\t2\n$/);
});

test('HTML to Markdown', () => {
  const md = htmlToMarkdown('<h2>Hi</h2><p>A <strong>b</strong> <a href="https://e.org">link</a> <a href="javascript:alert(1)">bad</a></p><ol><li>x</li><li>y</li></ol><pre><code>a &lt; b</code></pre><blockquote><p>q</p></blockquote>');
  assert.equal(md, '## Hi\n\nA **b** [link](https://e.org) bad\n\n1. x\n2. y\n\n```\na < b\n```\n\n> q\n');
  assert.equal(htmlToMarkdown('<p>1. not a list *star*</p>'), '1\\. not a list \\*star\\*\n');
});

test('HTML parser is tolerant', () => {
  const root = parseHtml('<p>one<p>two<ul><li>a<li>b</ul><br><img src=x alt="y">');
  const tags = root.children.map((n) => n.tag);
  assert.deepEqual(tags, ['p', 'p', 'ul', 'br', 'img']);
  assert.equal(htmlToText('<div>unclosed <b>bold'), 'unclosed bold\n');
});

test('XML <-> JSON', () => {
  const j = xmlToJson(fixture('sample.xml').toString());
  assert.equal(j.catalog['@lang'], 'en');
  assert.equal(j.catalog.book.length, 2);
  assert.equal(j.catalog.book[0].title, 'First & best');
  assert.equal(j.catalog.book[1]['@id'], '2');
  const back = xmlToJson(jsonToXml(j));
  assert.deepEqual(JSON.parse(JSON.stringify(back)), JSON.parse(JSON.stringify(j)));
  assert.match(jsonToXml([{ 'bad key': '<x>' }]), /<root>\n {2}<item>\n {4}<bad_key>&lt;x&gt;<\/bad_key>/);
  assert.equal(xmlName('1abc'), '_1abc');
  assert.throws(() => xmlToJson('<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>'), (e) => e.code === 'xmlDoctype');
  assert.throws(() => xmlToJson('<a><b></a>'), (e) => e.code === 'badXml');
  const proto = xmlToJson('<r><__proto__>1</__proto__></r>');
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf(proto.r), null);
});

test('encoding detection', () => {
  assert.equal(detectEncoding(new Uint8Array(fixture('cp1251.txt'))).encoding, 'windows-1251');
  assert.equal(decodeBytes(new Uint8Array(fixture('cp1251.txt'))).text, 'Привет, мир\r\n');
  assert.equal(decodeBytes(new Uint8Array(fixture('utf16.txt'))).text, 'Salom, dunyo! Привет\n');
  assert.equal(detectEncoding(new TextEncoder().encode('Ўзбек тили')).encoding, 'utf-8');
  const noBom16 = new Uint8Array(Buffer.from('hello world, plain', 'utf16le'));
  assert.equal(detectEncoding(noBom16).encoding, 'utf-16le');
  // KOI8-R "Привет мир, как дела"
  const koi = new Uint8Array([0xf0, 0xd2, 0xc9, 0xd7, 0xc5, 0xd4, 0x20, 0xcd, 0xc9, 0xd2, 0x2c, 0x20, 0xcb, 0xc1, 0xcb, 0x20, 0xc4, 0xc5, 0xcc, 0xc1]);
  assert.equal(detectEncoding(koi).encoding, 'koi8-r');
});
