"use strict";

const { parsePositive, requireInteger } = require("../lenticulate/numbers.js");
const { frameLookup, samplingDensity } = require("../lenticulate/axis.js");
const { outputSize } = require("../lenticulate/size.js");
const { ROWS, textWidth, eachDot } = require("./font.js");

// Printed on every target. Raise it whenever the same settings draw different pixels.
const GENERATOR = 1;
const MAX_BANDS = 41;

// Fixed distances in inches. A label dot is one lens wide at 50 LPI, so the
// labels stay readable under the sheet.
const MARGIN = 0.08;
const LABEL_GAP = 0.1;
const BAND_GAP = 0.05;
const FOOTER = 0.32;
const DOT = 0.02;
const MIN_PATTERN = 1;

/** Exact LPI of every band, lowest first, such as ["49.95", "50.00", "50.05"]. */
function bandValues({ center, step, bands }) {
  const count = Number(bands);
  requireInteger(count, "Bands", 3, MAX_BANDS);
  if (count % 2 === 0) throw new RangeError("Use an odd number of bands, so the center LPI has its own.");
  const c = parsePositive(center, "Center LPI");
  const s = parsePositive(step, "Step");
  const d = c.d > s.d ? c.d : s.d; // Both are powers of ten.
  const decimals = String(d).length - 1;
  const middle = c.n * (d / c.d);
  const by = s.n * (d / s.d);
  const half = (count - 1) / 2;
  if (middle - by * BigInt(half) <= 0n) throw new RangeError("The lowest band would be zero or less. Use a smaller step or fewer bands.");
  return Array.from({ length: count }, (_, i) => {
    const digits = String(middle + by * BigInt(i - half)).padStart(decimals + 1, "0");
    return decimals ? `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}` : digits;
  });
}

/** Where everything goes, in whole pixels. */
function layoutTarget(settings) {
  const values = bandValues(settings);
  const { unit, ppi } = settings;
  const size = outputSize(settings);
  const { width, height } = size;
  const px = inches => Math.round(inches * Number(ppi));
  const dot = Math.max(1, px(DOT));
  const margin = px(MARGIN);

  const left = margin + dot * Math.max(...values.map(textWidth)) + px(LABEL_GAP);
  const patternWidth = width - margin - left;
  if (patternWidth < px(MIN_PATTERN)) throw new RangeError("The target is too narrow. Each band needs at least 1 in of stripes beside its label.");

  const area = height - margin - px(FOOTER);
  const slot = area / values.length;
  const bandHeight = Math.floor(slot) - px(BAND_GAP);
  if (bandHeight < (ROWS + 2) * dot) throw new RangeError("The bands are too short for their labels. Use fewer bands or a taller print.");
  const bands = values.map((lpi, i) => ({
    lpi, left, width: patternWidth, top: margin + Math.floor(i * slot), height: bandHeight,
  }));

  // The longest whole number of inches, or tens of millimetres, that fits. If it
  // measures wrong on paper, the print was scaled and every LPI is off with it.
  const [perInch, by] = unit === "mm" ? [25.4, 10] : [1, 1];
  const inchesFree = (width - 2 * margin) / Number(ppi);
  const scale = Math.floor(inchesFree * perInch / by) * by;
  const top = height - px(FOOTER) + px(BAND_GAP);
  const ruler = { left: margin, top, width: px(scale / perInch), dot, length: scale, unit };

  let note = "";
  for (const part of [`${scale} ${unit === "mm" ? "MM" : "IN"}`, `${String(ppi).trim()} PPI`, `STEP ${String(settings.step).trim()}`, `V${GENERATOR}`]) {
    const next = note ? `${note}  ${part}` : part;
    if (textWidth(next) * dot <= width - 2 * margin) note = next;
  }
  return { ...size, dot, margin, bands, ruler, note };
}

/**
 * Draw the target as RGB pixels. Every band is black and white stripes, one of
 * each per lens, starting together at the left. Stripes use the same lookup as
 * interlacing, so the LPI read here means the same thing there.
 * `preview` replaces the stripe density and footer text for on-screen use.
 */
function drawTarget(settings, preview = {}) {
  const layout = layoutTarget(settings);
  const { width, height, dot, margin, bands, ruler } = layout;
  const { stripePpi = settings.ppi, note = layout.note } = preview;
  const data = new Uint8Array(width * height * 3).fill(255);
  const black = (left, top, w, h) => {
    for (let y = top; y < Math.min(height, top + h); y++) data.fill(0, (y * width + left) * 3, (y * width + Math.min(width, left + w)) * 3);
  };
  const write = (text, left, top) => eachDot(text, (x, y) => black(left + x * dot, top + y * dot, dot, dot));

  for (const band of bands) {
    if (samplingDensity({ lpi: band.lpi, ppi: stripePpi, frames: 2 }).tooFewSamples) {
      throw new RangeError("The resolution is too low to draw these stripes.");
    }
    const lookup = frameLookup({ length: band.width, lpi: band.lpi, ppi: stripePpi, frames: 2 });
    const first = (band.top * width + band.left) * 3;
    for (let u = 0; u < band.width; u++) if (lookup[u] === 0) data.fill(0, first + u * 3, first + u * 3 + 3);
    for (let y = 1; y < band.height; y++) data.copyWithin(first + y * width * 3, first, first + band.width * 3);
    write(band.lpi, margin, band.top + Math.floor((band.height - ROWS * dot) / 2));
  }
  const tick = 3 * dot;
  black(ruler.left, ruler.top + dot, ruler.width, dot);
  black(ruler.left, ruler.top, dot, tick);
  black(ruler.left + ruler.width - dot, ruler.top, dot, tick);
  write(note, margin, ruler.top + tick + dot);
  return { width, height, data, layout };
}

/** A small stand-in with stripes five times wider, because real ones blur together. */
function drawPreview(settings) {
  const { width, height } = outputSize({ ...settings, ppi: "100" });
  const ppi = Math.max(width, height) > 1200 ? 75 : 150;
  const { note } = layoutTarget(settings); // Also refuses what could not be printed.
  return drawTarget({ ...settings, ppi: String(ppi) }, { stripePpi: String(ppi * 5), note });
}

module.exports = { GENERATOR, bandValues, layoutTarget, drawTarget, drawPreview };
