"use strict";

const { parseDecimal, parsePositive, requireInteger } = require("./numbers.js");

const MAX_FRAMES = 64;

/**
 * Choose the source frame for every pixel along the axis that crosses the
 * lenses. For pixel u: c = (u + 0.5) * lpi / ppi + phase, and the frame is
 * floor(frames * (c - floor(c))). A centre exactly on a boundary belongs to
 * the interval that starts there. u is global: never restart it per chunk.
 */
function frameLookup({ length, lpi, ppi, frames, phase = "0" }) {
  requireInteger(length, "Output length", 1, 300000);
  requireInteger(frames, "Frame count", 2, MAX_FRAMES);
  const p = parsePositive(lpi, "Measured LPI");
  const r = parsePositive(ppi, "Resolution");
  const f = parseDecimal(phase, "Phase");

  // One lens is `lens` units long and each pixel advances `step` units.
  const lens = 2n * r.n * p.d * f.d;
  const step = 2n * p.n * r.d * f.d;
  const start = step / 2n + 2n * f.n * r.n * p.d;
  let position = ((start % lens) + lens) % lens;
  const count = BigInt(frames);
  const lookup = new Uint8Array(length);
  for (let u = 0; u < length; u++) {
    lookup[u] = Number(count * position / lens);
    position = (position + step) % lens;
  }
  return lookup;
}

/** Average samples per lens and view. Fewer than one per view cannot separate. */
function samplingDensity({ lpi, ppi, frames }) {
  requireInteger(frames, "Frame count", 2, MAX_FRAMES);
  const p = parsePositive(lpi, "Measured LPI");
  const r = parsePositive(ppi, "Resolution");
  const pixelsPerLens = Number(ppi) / Number(lpi);
  return {
    pixelsPerLens,
    pixelsPerView: pixelsPerLens / frames,
    tooFewSamples: r.n * p.d < p.n * r.d * BigInt(frames),
  };
}

module.exports = { MAX_FRAMES, frameLookup, samplingDensity };
