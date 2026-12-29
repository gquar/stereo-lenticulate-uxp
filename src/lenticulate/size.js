"use strict";

const { parsePositive } = require("./numbers.js");

// Units per inch as exact fractions: 25.4 mm = 1 in.
const UNITS = { in: { n: 1n, d: 1n }, mm: { n: 254n, d: 10n } };
const MAX_SIDE = 30000; // Photoshop's PSD limit.
const MAX_PIXELS = 200e6; // Keeps one output buffer to 600 MB at most.

function toPixels(value, unit, ppi, name) {
  if (!Object.hasOwn(UNITS, unit)) throw new RangeError("Size unit must be in or mm.");
  const size = parsePositive(value, name);
  const r = parsePositive(ppi, "Resolution");
  const n = size.n * r.n * UNITS[unit].d;
  const d = size.d * r.d * UNITS[unit].n;
  return Number((2n * n + d) / (2n * d)); // Nearest pixel, ties upward.
}

/** Convert a physical print size to whole pixels and report what it became. */
function outputSize({ width, height, unit, ppi }) {
  const w = toPixels(width, unit, ppi, "Print width");
  const h = toPixels(height, unit, ppi, "Print height");
  if (w < 1 || h < 1) throw new RangeError("The print size is smaller than one pixel.");
  if (w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_PIXELS) {
    throw new RangeError(`An output of ${w} × ${h} pixels is too large.`);
  }
  const perUnit = Number(ppi) * Number(UNITS[unit].d) / Number(UNITS[unit].n);
  return { width: w, height: h, actualWidth: w / perUnit, actualHeight: h / perUnit, unit };
}

/** Resize relative to the crop. 100 means the pixels are copied unchanged. */
function resizePercent(crop, output) {
  const x = 100 * output.width / crop.width;
  const y = 100 * output.height / crop.height;
  return { x, y, upscaling: x > 100 || y > 100, unchanged: x === 100 && y === 100 };
}

module.exports = { MAX_SIDE, MAX_PIXELS, outputSize, resizePercent };
