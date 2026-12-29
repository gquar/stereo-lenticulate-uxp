"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { frameLookup, samplingDensity } = require("../src/lenticulate/axis.js");
const { outputSize, resizePercent } = require("../src/lenticulate/size.js");

const lookup = (length, ppi, lpi, frames, phase) =>
  Array.from(frameLookup({ length, ppi, lpi, frames, phase }));

// Independent reference. Instead of asking which frame a pixel falls in, walk
// the lenses and fill the pixels whose centres lie in each frame's interval.
// lpi and ppi are integers over 1000; phase is an integer over 1000.
function filled(length, ppi1000, lpi1000, frames, phase1000) {
  const result = new Array(length).fill(-1);
  const N = BigInt(frames), D = BigInt(ppi1000), P = BigInt(lpi1000), F = BigInt(phase1000);
  const ceil = (a, b) => { const q = a / b; return a % b > 0n ? q + 1n : q; };
  // Boundary j/N is reached at u = (j/N - F/1000) * D/P - 1/2.
  const first = j => ceil((j * 1000n - F * N) * 2n * D - 1000n * N * P, 2n * 1000n * N * P);
  const lenses = BigInt(Math.ceil(length * lpi1000 / ppi1000) + Math.abs(phase1000) + 2);
  for (let j = -lenses * N; j < lenses * N; j++) {
    const frame = Number(((j % N) + N) % N);
    for (let u = first(j); u < first(j + 1n); u++) {
      if (u >= 0n && u < BigInt(length)) result[Number(u)] = frame;
    }
  }
  return result;
}

test("small hand-calculated lens patterns match exactly", () => {
  assert.deepEqual(lookup(8, 8, 2, 2, 0), [0, 0, 1, 1, 0, 0, 1, 1]);
  assert.deepEqual(lookup(8, 8, 2, 2, "0.25"), [0, 1, 1, 0, 0, 1, 1, 0]);
  assert.deepEqual(lookup(10, 10, 3, 2, 0), [0, 0, 1, 0, 0, 1, 1, 0, 1, 1]);
  assert.deepEqual(lookup(4, 4, 1, 8, 0), [1, 3, 5, 7]);
  assert.deepEqual(lookup(9, 3, 2, 3, 0), [1, 0, 2, 1, 0, 2, 1, 0, 2]);
  assert.deepEqual(lookup(8, 8, 2, 2, "-0.25"), [1, 0, 0, 1, 1, 0, 0, 1]);
});

test("the 49.71 LPI print matches across all 2880 columns", () => {
  const measured = lookup(2880, "720", "49.71", 4, "0");
  assert.deepEqual(measured, filled(2880, 720000, 49710, 4, 0));
  assert.deepEqual([0, 1, 2, 3].map(k => measured.filter(v => v === k).length), [723, 721, 719, 717]);
  const nudged = lookup(2880, "720", "49.705", 4, "0");
  assert.equal(nudged.filter((v, u) => v !== measured[u]).length, 113);
});

// SHA-256 of the same lookups from a separate Python Fraction implementation.
test("full-width lookups match exact Python references", () => {
  for (const [lpi, frames, phase, expected] of [
    ["49.71", 4, "0", "98f5e0c4ac3580d847df6c39369c3e23c8eef6cb895a82221942688d7802c7be"],
    ["49.705", 4, "0", "bc262cb7eed6f7c4fe0289db805ad810bd73950eadbca98ec9631118b8c5ccd9"],
    ["99.4", 2, "0", "66bdad39f870f8dc9898ee4d43c3899c04da9598910420d58673ba475c7e1c1b"],
    ["99.4", 3, "0", "be9b198a0520c3cd835edd2ac7b142731e503bc5474effce4f0c992ff1a9f9fc"],
    ["99.4", 4, "0", "316726db19cb485781fbc6c1e9c2694fe4983660594ba60fefac82541a6c74c9"],
    ["99.4", 8, "0", "8e47dc3dd98b4cb5e6f93bd7e5126f43a52ec86e1e2c5ddde8cc8ca591f91b60"],
    ["49.71", 4, "-0.137", "01344a36bd220fd10fc561a57edb420d4e7d08d510b360c6caf24be18852b45a"],
  ]) {
    const table = frameLookup({ length: 2880, ppi: "720", lpi, frames, phase });
    assert.equal(createHash("sha256").update(table).digest("hex"), expected, `${lpi} LPI, ${frames} frames`);
  }
});

test("awkward pitches and phases match the interval reference", () => {
  for (const [ppi, lpi, frames, phase] of [
    [300000, 75000, 3, 0], [300000, 60123, 5, 333], [360000, 99400, 7, -1750],
    [720000, 100000, 6, 500], [7000, 3000, 4, 125], [2000, 5000, 3, 0],
  ]) {
    assert.deepEqual(
      lookup(700, String(ppi / 1000), String(lpi / 1000), frames, String(phase / 1000)),
      filled(700, ppi, lpi, frames, phase), JSON.stringify([ppi, lpi, frames, phase])
    );
  }
});

test("a whole-lens phase shift changes nothing", () => {
  const base = lookup(500, 720, "49.71", 4, "0.2");
  for (const phase of ["1.2", "-0.8", "7.2"]) assert.deepEqual(lookup(500, 720, "49.71", 4, phase), base);
});

test("too few samples per view is flagged only below one", () => {
  const eight = samplingDensity({ ppi: "720", lpi: "99.4", frames: 8 });
  assert.equal(eight.tooFewSamples, true);
  assert.ok(Math.abs(eight.pixelsPerView - 0.9054) < 1e-4);
  assert.equal(samplingDensity({ ppi: "720", lpi: "99.4", frames: 4 }).tooFewSamples, false);
  assert.equal(samplingDensity({ ppi: "720", lpi: "90", frames: 8 }).tooFewSamples, false);
});

test("unusable lens settings are rejected", () => {
  const good = { length: 10, ppi: "720", lpi: "49.71", frames: 4 };
  for (const bad of [
    { lpi: "" }, { lpi: "0" }, { lpi: "-50" }, { lpi: "49,71" }, { lpi: "1e2" }, { lpi: NaN },
    { lpi: Infinity }, { lpi: "." }, { ppi: 0 }, { ppi: null }, { phase: "left" }, { frames: 1 },
    { frames: 2.5 }, { frames: 65 }, { length: 0 },
  ]) assert.throws(() => frameLookup({ ...good, ...bad }), RangeError, JSON.stringify(bad));
});

test("print sizes convert exactly and round to the nearest pixel, ties upward", () => {
  const size = (width, height, unit, ppi) => {
    const s = outputSize({ width, height, unit, ppi });
    return [s.width, s.height];
  };
  assert.deepEqual(size("4", "6", "in", "720"), [2880, 4320]);
  assert.deepEqual(size("101.6", "152.4", "mm", "720"), [2880, 4320]);
  assert.deepEqual(size("0.35", "0.45", "in", "10"), [4, 5]);
  assert.deepEqual(size("0.349", "0.351", "in", "10"), [3, 4]);
  // 1.005 * 100 is 100.49999999999999 in floating point.
  assert.deepEqual(size("1.005", "1", "in", "100"), [101, 100]);
  const rounded = outputSize({ width: "100", height: "150", unit: "mm", ppi: "720" });
  assert.deepEqual([rounded.width, rounded.height], [2835, 4252]);
  assert.ok(Math.abs(rounded.actualWidth - 100.0125) < 1e-9);
  for (const bad of [{ width: "0" }, { unit: "cm" }, { width: "0.0001" }, { width: "60" }, { width: "40", height: "40" }]) {
    assert.throws(() => outputSize({ width: "4", height: "6", unit: "in", ppi: "720", ...bad }), RangeError);
  }
});

test("resize percentage makes enlargement explicit", () => {
  const output = { width: 2880, height: 4320 };
  assert.deepEqual(resizePercent({ width: 3000, height: 4500 }, output), { x: 96, y: 96, upscaling: false, unchanged: false });
  assert.deepEqual(resizePercent({ width: 2400, height: 3600 }, output), { x: 120, y: 120, upscaling: true, unchanged: false });
  assert.equal(resizePercent(output, output).unchanged, true);
});
