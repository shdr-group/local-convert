// Structured data: JSON <-> YAML (js-yaml, MIT) and JSON <-> XML (own simple mapping).

import { register } from '../registry.js';
import { ConvertError, LIMITS, assertTreeSize, blobText, outName, textBlob } from '../util.js';
import { jsonToXml, xmlToJson } from '../lib/xml.js';

async function readText(input) {
  if (input.blob.size > LIMITS.maxDocBytes) throw new ConvertError('fileTooLarge', { maxMb: LIMITS.maxDocBytes / 1048576 });
  return blobText(input.blob);
}

async function readJson(input) {
  try { return JSON.parse(await readText(input)); } catch (e) {
    if (e instanceof ConvertError) throw e;
    throw new ConvertError('badJson', { detail: e.message });
  }
}

register({
  id: 'json-yaml',
  from: ['json'],
  to: ['yaml'],
  async convert(input, target, opts, ctx) {
    const yaml = await ctx.loadLib('yaml');
    const data = await readJson(input);
    assertTreeSize(data);
    const text = yaml.dump(data, { noRefs: true, lineWidth: 120, sortKeys: false });
    return [{ name: outName(input.name, 'yaml'), blob: textBlob(text, 'application/yaml') }];
  },
});

register({
  id: 'yaml-json',
  from: ['yaml'],
  to: ['json'],
  async convert(input, target, opts, ctx) {
    const yaml = await ctx.loadLib('yaml');
    let docs;
    try {
      // JSON-compatible schema only: no custom tags, no functions.
      docs = yaml.loadAll(await readText(input), null, { schema: yaml.JSON_SCHEMA });
    } catch (e) {
      throw new ConvertError('badYaml', { detail: e.message });
    }
    const data = docs.length === 1 ? docs[0] : docs;
    assertTreeSize(data); // aliases can expand exponentially when serialised
    return [{ name: outName(input.name, 'json'), blob: textBlob(JSON.stringify(data, null, 2) + '\n', 'application/json') }];
  },
});

register({
  id: 'json-xml',
  from: ['json'],
  to: ['xml'],
  async convert(input) {
    const data = await readJson(input);
    assertTreeSize(data);
    return [{ name: outName(input.name, 'xml'), blob: textBlob(jsonToXml(data), 'application/xml') }];
  },
});

register({
  id: 'xml-json',
  from: ['xml'],
  to: ['json'],
  async convert(input) {
    const data = xmlToJson(await readText(input));
    return [{ name: outName(input.name, 'json'), blob: textBlob(JSON.stringify(data, null, 2) + '\n', 'application/json') }];
  },
});
