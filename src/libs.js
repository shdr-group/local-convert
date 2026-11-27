// Lazy loader for the third-party libraries in /vendor. Nothing is loaded until
// a converter asks for it. Paths are relative to this module, so the app works
// from any sub-path (e.g. GitHub Pages project sites) and in Node tests.

const VENDOR = new URL('../vendor/', import.meta.url);
export const vendorUrl = (path) => new URL(path, VENDOR).href;

const g = globalThis;

const LIBS = {
  xlsx: async () => {
    const XLSX = await import(vendorUrl('xlsx-0.20.3/xlsx.mjs'));
    const cp = await import(vendorUrl('xlsx-0.20.3/cpexcel.full.mjs'));
    XLSX.set_cptable(cp);
    return XLSX;
  },
  pdflib: () => import(vendorUrl('pdf-lib-1.17.1/pdf-lib.esm.min.js')),
  fflate: () => import(vendorUrl('fflate-0.8.2/browser.js')),
  marked: () => import(vendorUrl('marked-15.0.12/marked.esm.js')),
  yaml: async () => (await import(vendorUrl('js-yaml-4.1.0/js-yaml.mjs'))).default,
  // UMD bundles: loaded as modules, they attach themselves to the global object.
  mammoth: async () => {
    if (!g.self) g.self = g;
    await import(vendorUrl('mammoth-1.9.1/mammoth.browser.min.js'));
    return g.mammoth;
  },
  utif: async () => {
    if (!g.self) g.self = g;
    // UTIF expects pako for Deflate-compressed TIFFs; fflate provides the same zlib inflate.
    const fflate = await loadLib('fflate');
    if (!g.self.pako) g.self.pako = { inflate: (data) => fflate.unzlibSync(data) };
    await import(vendorUrl('utif-3.1.0/UTIF.js'));
    return g.self.UTIF;
  },
  // LGPL-3.0, loaded as a separate unmodified file only when a HEIC image is converted.
  libheif: async () => {
    const mod = await import(vendorUrl('libheif-js-1.19.8/libheif-bundle.mjs'));
    return mod.default();
  },
  pdfjs: async () => {
    const pdfjs = await import(vendorUrl('pdfjs-4.10.38/pdf.min.mjs'));
    pdfjs.GlobalWorkerOptions.workerSrc = vendorUrl('pdfjs-4.10.38/pdf.worker.min.mjs');
    return pdfjs;
  },
};

const cache = new Map();

/** Loads a vendored library once; later calls share the same promise. */
export function loadLib(name) {
  if (!LIBS[name]) return Promise.reject(new Error('Unknown library: ' + name));
  if (!cache.has(name)) {
    const p = LIBS[name]().catch((e) => { cache.delete(name); throw e; });
    cache.set(name, p);
  }
  return cache.get(name);
}

/** Lets plug-in converters add their own vendored library. */
export function defineLib(name, loader) {
  if (LIBS[name]) throw new Error('Library already defined: ' + name);
  LIBS[name] = loader;
}
