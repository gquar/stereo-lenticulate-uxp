"use strict";

const { frameLookup } = require("./axis.js");
const { checkFrame, checkCrop, transparentPixels } = require("./crop.js");
const { resampleInto } = require("./resample.js");
const { requireInteger } = require("./numbers.js");
const { MAX_SIDE, MAX_PIXELS } = require("./size.js");

/**
 * Build the interlaced RGB raster one frame at a time, so only one source needs
 * to be in memory. Frame 0 is first in the sequence; reverse by adding the
 * frames in the opposite order. Vertical lenses run top to bottom, so the frame
 * changes across x. Each frame is resized first; stripes are never resampled.
 */
function createInterlacer({ doc, crop, width, height, frames, lpi, ppi, phase, lenses = "vertical" }) {
  requireInteger(width, "Output width", 1, MAX_SIDE);
  requireInteger(height, "Output height", 1, MAX_SIDE);
  if (width * height > MAX_PIXELS) throw new RangeError("The output is too large.");
  if (lenses !== "vertical" && lenses !== "horizontal") {
    throw new RangeError("Lens direction must be vertical or horizontal.");
  }
  checkCrop(crop, doc.width, doc.height);
  const box = { left: crop.left, top: crop.top, width: crop.width, height: crop.height };
  const vertical = lenses === "vertical";
  const lookup = frameLookup({ length: vertical ? width : height, lpi, ppi, frames, phase });
  const selected = Array.from({ length: frames }, () => []);
  lookup.forEach((frame, u) => selected[frame].push(u));
  const every = Array.from({ length: vertical ? height : width }, (_, i) => i);

  const output = new Uint8Array(width * height * 3);
  const added = new Set();

  return {
    lookup,
    addFrame(index, frame) {
      requireInteger(index, "Frame index", 0, frames - 1);
      if (added.has(index)) throw new Error(`Frame ${index + 1} was already added.`);
      checkFrame(frame);
      const { count } = transparentPixels(frame, box);
      if (count) {
        throw new Error(`Frame ${index + 1} has ${count} transparent pixel(s) inside the crop.`);
      }
      const columns = vertical ? selected[index] : every;
      const rows = vertical ? every : selected[index];
      if (columns.length && rows.length) {
        resampleInto(output, { width, height }, frame, box, columns, rows);
      }
      added.add(index);
    },
    finish() {
      if (added.size !== frames) throw new Error(`Only ${added.size} of ${frames} frames were added.`);
      return { data: output, width, height, components: 3 };
    },
  };
}

module.exports = { createInterlacer };
