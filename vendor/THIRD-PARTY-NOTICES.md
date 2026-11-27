# Third-party notices

LocalConvert bundles the following libraries **unmodified**, each in a folder named
after the package and its exact version. They were taken from the official npm
packages (SheetJS from its official CDN tarball). Each folder contains the
library's own licence file where the package ships one.

Libraries are loaded lazily: a file is downloaded only when a conversion needs it.

## Permissive licences (default path)

| Library | Version | Licence | Files | Source |
| --- | --- | --- | --- | --- |
| pdf.js (`pdfjs-dist`) | 4.10.38 | Apache-2.0 | `pdfjs-4.10.38/pdf.min.mjs`, `pdf.worker.min.mjs`, `standard_fonts/`, `cmaps/` | https://github.com/mozilla/pdf.js |
| pdf-lib | 1.17.1 | MIT | `pdf-lib-1.17.1/pdf-lib.esm.min.js` | https://github.com/Hopding/pdf-lib |
| SheetJS Community Edition (`xlsx`) | 0.20.3 | Apache-2.0 | `xlsx-0.20.3/xlsx.mjs`, `cpexcel.full.mjs` | https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz , https://git.sheetjs.com/sheetjs/sheetjs |
| mammoth | 1.9.1 | BSD-2-Clause | `mammoth-1.9.1/mammoth.browser.min.js` | https://github.com/mwilliamson/mammoth.js |
| fflate | 0.8.2 | MIT | `fflate-0.8.2/browser.js` | https://github.com/101arrowz/fflate |
| marked | 15.0.12 | MIT | `marked-15.0.12/marked.esm.js` | https://github.com/markedjs/marked |
| js-yaml | 4.1.0 | MIT | `js-yaml-4.1.0/js-yaml.mjs` | https://github.com/nodeca/js-yaml |
| UTIF.js (`utif`) | 3.1.0 | MIT | `utif-3.1.0/UTIF.js` | https://github.com/photopea/UTIF.js |
| ffmpeg.wasm wrapper (`@ffmpeg/ffmpeg`) | 0.12.15 | MIT | `ffmpeg-ffmpeg-0.12.15/*.js` | https://github.com/ffmpegwasm/ffmpeg.wasm |

The pdf.js standard fonts (`standard_fonts/`) ship with pdf.js: the Foxit fonts
(BSD-style licence, `LICENSE_FOXIT`) and the Liberation fonts (SIL Open Font
License 1.1, `LICENSE_LIBERATION`). They are only used to draw PDFs that refer to
the standard PDF fonts without embedding them.

## Copyleft components (separate files, loaded only on demand)

These are kept as separate, unmodified files. The application code does not
include or link them at build time; the browser downloads them only when the
user starts a conversion that needs them. Removing the folder (and the converter
module named below) removes the feature without affecting anything else.

| Library | Version | Licence | Files | Used by | Source |
| --- | --- | --- | --- | --- | --- |
| libheif-js (libheif + libde265 compiled to WebAssembly) | 1.19.8 | **LGPL-3.0** | `libheif-js-1.19.8/libheif-bundle.mjs` (WebAssembly embedded) | `src/converters/heic.js` (HEIC/HEIF input) | https://github.com/catdad-experiments/libheif-js , https://github.com/strukturag/libheif |
| FFmpeg core for ffmpeg.wasm (`@ffmpeg/core`, single-thread) | 0.12.10 | **GPL-2.0-or-later** (FFmpeg built with GPL parts such as x264) | `ffmpeg-core-0.12.10/ffmpeg-core.js`, `ffmpeg-core.wasm` | `src/converters/media.js` (audio/video, beta) | https://github.com/ffmpegwasm/ffmpeg.wasm (tag v0.12.10, `packages/core`) , https://ffmpeg.org/download.html |

You may replace either file with your own build of the same version (LGPL/GPL
relinking right): keep the file name and the exported API.

**Corresponding source:** the complete source code and build scripts for these
binaries are in the upstream repositories linked above, at the listed versions
(the files here are byte-for-byte the files published on npm by those projects).

## Licence texts

- MIT, BSD-2-Clause, Apache-2.0: see the `LICENSE`/`LICENSE.md` file in each folder.
  `@ffmpeg/ffmpeg` declares MIT in its package.json but ships no licence file:
  https://github.com/ffmpegwasm/ffmpeg.wasm/blob/main/LICENSE
- LGPL-3.0: `libheif-js-1.19.8/LICENSE` and https://www.gnu.org/licenses/lgpl-3.0.txt
- GPL-2.0: https://www.gnu.org/licenses/old-licenses/gpl-2.0.txt (the npm package
  does not ship a licence file).
