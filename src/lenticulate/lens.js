"use strict";

const { frameLookup } = require("./axis.js");

/**
 * Simulate the finished print under its lens sheet. An ideal sheet at the
 * measured pitch lies on the print with a lens starting at the left edge. From
 * one viewing angle every lens magnifies the same small part of its strip, so
 * the whole lens takes that colour. The spot it sees is one print pixel wide.
 *
 * It works on the finished raster, so wrong order and too few pixels per view
 * show up. Printer blur, lens quality and misalignment are not simulated.
 */
function createLensView(raster, { lpi, ppi, phase, frames }, maxSide = 640) {
  const scale = Math.min(1, maxSide / Math.max(raster.width, raster.height));
  const width = Math.max(1, Math.round(raster.width * scale));
  const height = Math.max(1, Math.round(raster.height * scale));
  const columns = raster.width;
  const pitch = Number(ppi) / Number(lpi); // Print pixels per lens.
  const lenses = Math.max(1, Math.ceil(columns / pitch));
  const lookup = frameLookup({ length: columns, lpi, ppi, frames, phase });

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

  /** The two print columns under the spot of one lens, and the second's share. */
  function spot(lens, across) {
    const u = Math.min(columns - 1, Math.max(0, (lens + across) * pitch - 0.5));
    const left = Math.floor(u);
    return { left, right: Math.min(columns - 1, left + 1), share: u - left };
  }

  /**
   * `position` runs from 0, seen from the left, to 1, seen from the right.
   * A lens reverses its strip: from the left you see the strip's right side.
   */
  const acrossStrip = position => 1 - Math.min(1, Math.max(0, position));

  function draw(position) {
    const across = acrossStrip(position);
    const data = new Uint8Array(width * height * 3);
    for (let x = 0; x < width; x++) {
      // Every lens centred in this preview pixel, or the one that covers it.
      let first = Math.ceil(x * columns / width / pitch - 0.5);
      let last = Math.ceil((x + 1) * columns / width / pitch - 0.5) - 1;
      if (last < first) first = last = Math.floor((x + 0.5) * columns / width / pitch);
      first = Math.min(lenses - 1, first);
      last = Math.min(lenses - 1, last);
      const spots = [];
      for (let lens = first; lens <= last; lens++) spots.push(spot(lens, across));
      for (let y = 0; y < height; y++) for (let c = 0; c < 3; c++) {
        const row = y * columns;
        let sum = 0;
        for (const { left, right, share } of spots) {
          sum += strip[(row + left) * 3 + c] * (1 - share) + strip[(row + right) * 3 + c] * share;
        }
        data[(y * width + x) * 3 + c] = Math.round(sum / spots.length);
      }
    }
    return { width, height, data };
  }

  /** How much of the sheet shows each frame from here. Adds up to 1. */
  function shares(position) {
    const across = acrossStrip(position);
    const seen = new Array(frames).fill(0);
    for (let lens = 0; lens < lenses; lens++) {
      const { left, right, share } = spot(lens, across);
      seen[lookup[left]] += (1 - share) / lenses;
      seen[lookup[right]] += share / lenses;
    }
    return seen;
  }

  return { width, height, draw, shares };
}

module.exports = { createLensView };
