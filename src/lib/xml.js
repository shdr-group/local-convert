// Simple JSON <-> XML mapping. Pure JavaScript, no DTD support at all (so no
// external entities and no entity-expansion bombs).
//
// XML -> JSON: attributes become "@name", text next to attributes or children
// becomes "#text", repeated child elements become arrays, numbers stay strings.
// JSON -> XML: object keys become elements, arrays repeat the element,
// "@name" keys become attributes and "#text" becomes text content.

import { ConvertError, LIMITS } from '../util.js';
import { decodeEntities } from './html.js';

const XML_ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeXml(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') return decodeEntities(m);
    const v = XML_ENT[e.toLowerCase()];
    return v !== undefined ? v : m;
  });
}

/** Parses XML text into a JSON-friendly value: { rootName: content }. */
export function xmlToJson(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new ConvertError('xmlDoctype');
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<\/\s*([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  const root = { name: '#root', attrs: {}, kids: [], text: '' };
  const stack = [root];
  let last = 0;
  let m;
  let nodes = 0;
  const addText = (t) => { stack[stack.length - 1].text += t; };
  while ((m = re.exec(xml))) {
    const between = xml.slice(last, m.index);
    if (between.trim()) addText(decodeXml(between));
    else if (between && stack.length > 1) addText(between);
    last = re.lastIndex;
    if (m[1] !== undefined) { addText(m[1]); continue; }
    if (m[2]) {
      const top = stack.pop();
      if (!top || top.name !== m[2] || stack.length === 0) throw new ConvertError('badXml', { detail: `</${m[2]}>` });
      continue;
    }
    if (!m[3]) continue;
    if (++nodes > LIMITS.maxTreeNodes) throw new ConvertError('tooComplex');
    const attrs = Object.create(null);
    const ar = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let a;
    while ((a = ar.exec(m[4]))) attrs[a[1]] = decodeXml(a[2] ?? a[3]);
    const node = { name: m[3], attrs, kids: [], text: '' };
    stack[stack.length - 1].kids.push(node);
    if (!m[5]) stack.push(node);
  }
  if (xml.slice(last).trim()) throw new ConvertError('badXml', { detail: 'trailing text' });
  if (stack.length !== 1) throw new ConvertError('badXml', { detail: `<${stack[stack.length - 1].name}> not closed` });
  const elems = root.kids;
  if (elems.length !== 1) throw new ConvertError('badXml', { detail: 'expected one root element' });

  const toValue = (n) => {
    const hasAttrs = Object.keys(n.attrs).length > 0;
    const text = n.kids.length ? n.text.trim() : n.text;
    if (!hasAttrs && !n.kids.length) return text;
    const o = Object.create(null);
    for (const [k, v] of Object.entries(n.attrs)) o['@' + k] = v;
    for (const k of n.kids) {
      const v = toValue(k);
      if (Object.prototype.hasOwnProperty.call(o, k.name)) {
        // toValue never returns an array, so an array here always means "repeated element".
        if (!Array.isArray(o[k.name])) o[k.name] = [o[k.name]];
        o[k.name].push(v);
      } else o[k.name] = v;
    }
    if (text.trim()) o['#text'] = text.trim();
    return o;
  };
  return { [elems[0].name]: toValue(elems[0]) };
}

const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => escText(s).replace(/"/g, '&quot;');

/** Makes any key a valid XML element name. */
export function xmlName(key) {
  let s = String(key).replace(/[^A-Za-z0-9_.\-À-￯]/g, '_');
  if (!/^[A-Za-z_À-￯]/.test(s)) s = '_' + s;
  if (/^xml/i.test(s)) s = '_' + s;
  return s;
}

/** Serialises a JSON value to XML text. */
export function jsonToXml(value, rootName = 'root') {
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>'];
  const scalar = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  const emit = (name, v, ind) => {
    const tag = xmlName(name);
    if (Array.isArray(v)) {
      for (const item of v) emit(name, item, ind);
      return;
    }
    if (v && typeof v === 'object') {
      const attrs = [];
      const kids = [];
      let text = null;
      for (const [k, val] of Object.entries(v)) {
        if (k.startsWith('@') && (val === null || typeof val !== 'object')) attrs.push(` ${xmlName(k.slice(1))}="${escAttr(scalar(val))}"`);
        else if (k === '#text') text = scalar(val);
        else kids.push([k, val]);
      }
      const open = `${ind}<${tag}${attrs.join('')}`;
      if (!kids.length) {
        lines.push(text === null || text === '' ? `${open}/>` : `${open}>${escText(text)}</${tag}>`);
        return;
      }
      lines.push(`${open}>`);
      if (text) lines.push(`${ind}  ${escText(text)}`);
      for (const [k, val] of kids) emit(k, val, ind + '  ');
      lines.push(`${ind}</${tag}>`);
      return;
    }
    const s = scalar(v);
    lines.push(s === '' ? `${ind}<${tag}/>` : `${ind}<${tag}>${escText(s)}</${tag}>`);
  };
  const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : [];
  if (keys.length === 1 && !keys[0].startsWith('@') && keys[0] !== '#text' && !Array.isArray(value[keys[0]])) emit(keys[0], value[keys[0]], '');
  else if (Array.isArray(value)) {
    lines.push(`<${rootName}>`);
    for (const item of value) emit('item', item, '  ');
    lines.push(`</${rootName}>`);
  } else emit(rootName, value, '');
  return lines.join('\n') + '\n';
}
