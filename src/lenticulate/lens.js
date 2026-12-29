"use strict";

const { frameLookup } = require("./axis.js");
const { blend } = require("./preview.js");

const SPOT = 0.5; // Part of a view's strip that one lens sees at once.

/**
 * Simulate the finished print under its lens sheet. An ideal sheet at the
 * measured pitch lies on the print with a lens starting at the left edge. From
 * one viewing angle every lens shows one small part of its strip, so it takes
 * the colour printed there. Views fade into each other as the angle changes.
 *
 * Colours come from the finished raster, so wrong order and too few pixels per
 * view show up. Colour is smoothed between lenses, and fades follow the ideal
 * strips, so whole-pixel rounding does not band. Printer blur, lens quality and
 * misalignment are not simulated.
 */
function createLensView(raster, { lpi, ppi, phase, frames }, maxSide = 1200) {
  const scale = Math.min(1, maxSide / Math.max(raster.width, raster.height));
  const width = Math.max(1, Math.round(raster.width * scale));
  const height = Math.max(1, Math.round(raster.height * scale));
  const columns = raster.width;
  const pitch = Number(ppi) / Number(lpi); // Print pixels per lens.
  const shift = Number(phase);
  const lenses = Math.max(1, Math.ceil(columns / pitch));
  const lookup = frameLookup({ length: columns, lpi, ppi, frames, phase });
  const spot = Math.max(1, pitch / frames * SPOT); // Print pixels.

  // Shorten the raster to the preview's height but keep every print column.
  const strip = new Uint8Array(columns * height * 3);
  const sums = new Float64Array(columns * 3);
  for (let y = 0; y < height; y++) {
    const from = Math.floor(y * raster.height / height);
    const to = Math.max(from + 1, Math.floor((y + 1) * raster.height / height));
    sums.fill(0);
    for (let row = from; row < to; row++) {
      for (let i = 0, j = row * columns * 3; i < sums.length; i++, j++) sums[i] += raster.data[j];
    }
    for (let i = 0, j = y * columns * 3; i < sums.length; i++, j++) strip[j] = Math.round(sums[i] / (to - from));
  }

  /** Print columns, with weights adding up to 1, that a lens reads for a view. */
  function columnsUnder(lens, view) {
    const start = at => ((at + (view + 0.5) / frames - shift) * pitch) - spot / 2;
    // The sheet's outer lenses can overhang the print. Use the nearest whole one.
    let from = start(lens);
    if (from < 0) from = start(lens + Math.ceil(-from / pitch));
    if (from + spot > columns) from = start(lens - Math.ceil((from + spot - columns) / pitch));
    from = Math.max(0, Math.min(columns - spot, from));
    const read = [];
    for (let u = Math.floor(from); u < from + spot && u < columns; u++) {
      const share = (Math.min(u + 1, from + spot) - Math.max(u, from)) / spot;
      if (share > 1e-9) read.push({ u: Math.max(0, u), share });
    }
    return read;
  }

  const seen = new Map(); // One small image per view: a column per lens.
  function viewImage(view) {
    if (seen.has(view)) return seen.get(view);
    const data = new Float32Array(lenses * height * 3);
    for (let lens = 0; lens < lenses; lens++) {
      for (const { u, share } of columnsUnder(lens, view)) {
        for (let y = 0; y < height; y++) for (let c = 0; c < 3; c++) {
          data[(y * lenses + lens) * 3 + c] += strip[(y * columns + u) * 3 + c] * share;
        }
      }
    }
    seen.set(view, data);
    return data;
  }

  /**
   * The views in sight and their shares. `position` runs from 0, seen from the
   * left, to 1, seen from the right. A lens reverses its strip: from the left
   * you see the strip's right side.
   */
  function viewsAt(position) {
    const across = (1 - Math.min(1, Math.max(0, position)) + shift) * frames;
    const view = Math.floor(across);
    const off = across - view - 0.5; // From the middle of this view's strip.
    const other = Math.max(0, (Math.abs(off) + SPOT / 2 - 0.5) / SPOT);
    return other > 1e-9
      ? [{ view, share: 1 - other }, { view: view + (off < 0 ? -1 : 1), share: other }]
      : [{ view, share: 1 }];
  }

  /** Draw at the size it will be shown, so the host does not resize it. */
  function draw(position, size = { width, height }) {
    const views = viewsAt(position).map(({ view, share }) => ({ image: viewImage(view), share }));
    const across = blend(size.width, lenses, x => (x * columns / size.width) / pitch);
    const down = blend(size.height, height, y => y * height / size.height);
    const data = new Uint8Array(size.width * size.height * 3);
    const row = new Float32Array(lenses * 3);
    for (let y = 0; y < size.height; y++) {
      row.fill(0);
      for (const { image, share } of views) for (const { at, weight } of down[y]) {
        for (let i = 0, j = at * lenses * 3; i < row.length; i++, j++) row[i] += image[j] * share * weight;
      }
      for (let x = 0, to = y * size.width * 3; x < size.width; x++, to += 3) {
        let r = 0, g = 0, b = 0;
        for (const { at, weight } of across[x]) {
          r += row[at * 3] * weight; g += row[at * 3 + 1] * weight; b += row[at * 3 + 2] * weight;
        }
        data[to] = Math.round(r); data[to + 1] = Math.round(g); data[to + 2] = Math.round(b);
      }
    }
    return { width: size.width, height: size.height, data };
  }

  /** How much of the sheet shows each frame from here. Adds up to 1. */
  function shares(position) {
    const totals = new Array(frames).fill(0);
    for (const { view, share } of viewsAt(position)) {
      for (let lens = 0; lens < lenses; lens++) {
        for (const column of columnsUnder(lens, view)) totals[lookup[column.u]] += share * column.share / lenses;
      }
    }
    return totals;
  }

  return { width, height, draw, shares };
}

module.exports = { createLensView };
