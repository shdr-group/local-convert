// Where a scanned page image goes on a PDF page. Pure, so it can be unit tested.
// Units are PDF points (1/72 inch).

export const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] };
export const MARGINS = { none: 0, small: 28.35 }; // small = 10 mm

/**
 * @param {number} imgW image width in pixels
 * @param {number} imgH image height in pixels
 * @param {{pageSize?: 'a4'|'letter'|'fit', margin?: 'none'|'small'}} opts
 * @returns {{pageW, pageH, x, y, w, h}} page size and the image box (PDF origin is bottom-left)
 */
export function pageLayout(imgW, imgH, { pageSize = 'a4', margin = 'none' } = {}) {
  const m = MARGINS[margin] ?? 0;
  const landscape = imgW > imgH;
  let pageW;
  let pageH;
  if (PAGE_SIZES[pageSize]) {
    [pageW, pageH] = PAGE_SIZES[pageSize];
    if (landscape) [pageW, pageH] = [pageH, pageW];
  } else {
    // "Fit to image": the page has the image's proportions, long side as long as A4's.
    const long = PAGE_SIZES.a4[1] - 2 * m;
    const s = long / Math.max(imgW, imgH);
    pageW = imgW * s + 2 * m;
    pageH = imgH * s + 2 * m;
  }
  const boxW = pageW - 2 * m;
  const boxH = pageH - 2 * m;
  const s = Math.min(boxW / imgW, boxH / imgH);
  const w = imgW * s;
  const h = imgH * s;
  return { pageW, pageH, x: (pageW - w) / 2, y: (pageH - h) / 2, w, h };
}
