"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { bandValues, layoutTarget, drawTarget, drawPreview } = require("../src/pitch/target.js");
const { textWidth, eachDot } = require("../src/pitch/font.js");
const { defaults, targetSettings, toText, fromText } = require("../src/pitch/settings.js");

const wide = targetSettings(defaults());
const fine = { ...wide, center: "49.71", step: "0.05" };
const at = ({ data, width }, x, y) => data[(y * width + x) * 3];

test("band values are exact decimals around the center", () => {
  assert.deepEqual(bandValues(wide), ["49.00", "49.25", "49.50", "49.75", "50.00", "50.25", "50.50", "50.75", "51.00"]);
  assert.deepEqual(bandValues({ center: "49.705", step: ".1", bands: "3" }), ["49.605", "49.705", "49.805"]);
  assert.deepEqual(bandValues({ center: "0.3", step: "0.1", bands: "5" }), ["0.1", "0.2", "0.3", "0.4", "0.5"]);
  assert.deepEqual(bandValues({ center: "100", step: "1", bands: "3" }), ["99", "100", "101"]);
});

test("every stripe pixel matches whole-number arithmetic, for the full width", () => {
  for (const settings of [wide, fine, { ...wide, center: "99.4", step: "0.1" }]) {
    const target = drawTarget(settings);
    for (const band of target.layout.bands) {
      const [whole, part = ""] = band.lpi.split(".");
      const p = Number(whole + part);
      const lens = 2 * 720 * 10 ** part.length; // Twice a lens, in units of 1 / lens.
      for (const y of [band.top, band.top + band.height - 1]) for (let u = 0; u < band.width; u++) {
        const black = ((2 * u + 1) * p) % lens < lens / 2;
        if (at(target, band.left + u, y) !== (black ? 0 : 255)) assert.fail(`${band.lpi} LPI, pixel ${u}`);
      }
    }
  }
});

test("through a lens sheet, the matching band is even and the others drift", () => {
  // Look at one point under each lens and count light-to-dark changes across the band.
  const changes = (target, band, sheet, view) => {
    let count = 0;
    let last = null;
    for (let lens = 0; ; lens++) {
      const x = Math.floor((lens + view) * 720 / sheet);
      if (x >= band.width) return count;
      const value = at(target, band.left + x, band.top);
      if (last !== null && value !== last) count++;
      last = value;
    }
  };
  const target = drawTarget({ ...fine, center: "49.7", bands: "5" }); // 49.60 to 49.80
  const drift = target.layout.bands.map(band => changes(target, band, 49.7, 0.25));
  assert.equal(drift[2], 0);
  const coarse = drawTarget(wide);
  const far = coarse.layout.bands.map(band => changes(coarse, band, 50, 0.25));
  assert.equal(far[4], 0);
  assert.ok(far[0] >= 5 && far[8] >= 5, `1 LPI off drifts by about 3 lenses: ${far}`);
});

test("nothing overlaps, and the ruler is exactly the length it claims", () => {
  for (const [settings, length] of [[wide, 3], [{ ...wide, unit: "mm", width: "101.6", height: "152.4" }, 90], [{ ...wide, width: "8", bands: "21" }, 7]]) {
    const target = drawTarget(settings);
    const { width, height, bands, ruler, note, margin, dot } = target.layout;
    assert.equal(ruler.length, length);
    const perInch = settings.unit === "mm" ? 25.4 : 1;
    assert.equal(ruler.width, Math.round(length / perInch * 720));
    let first = -1, last = -1;
    for (let x = 0; x < width; x++) if (at(target, x, ruler.top + dot) === 0) { if (first < 0) first = x; last = x; }
    assert.deepEqual([first, last - first + 1], [ruler.left, ruler.width]);

    assert.match(note, /PPI {2}STEP 0\.25 {2}V1$/);
    bands.forEach((band, i) => {
      assert.ok(margin + textWidth(band.lpi) * dot < band.left, "label ends before the stripes");
      const next = i + 1 < bands.length ? bands[i + 1].top : ruler.top;
      assert.ok(band.top + band.height < next);
      for (let x = 0; x < width; x += 7) assert.equal(at(target, x, band.top + band.height), 255, "white between bands");
    });
    for (let y = 0; y < height; y++) assert.equal(at(target, 0, y) + at(target, width - 1, y), 510, "white side margins");
    assert.ok(ruler.top + 4 * dot + 7 * dot <= height, "footer text fits");
  }
});

test("labels show their digits", () => {
  const rows = Array.from({ length: 7 }, () => Array(textWidth("4.1")).fill(" "));
  eachDot("4.1", (x, y) => { rows[y][x] = "#"; });
  assert.deepEqual(rows.map(row => row.join("").trimEnd()), [
    "   #      #", "  ##     ##", " # #      #", "#  #      #", "#####     #", "   #      #", "   #  #  ###",
  ]);
});

test("the same settings always draw the same pixels", () => {
  assert.deepEqual(Buffer.compare(drawTarget(fine).data, drawTarget({ ...fine }).data), 0);
});

test("settings that cannot be printed or read are refused", () => {
  const cases = [
    [{ bands: "8" }, /odd number/], [{ bands: "1" }, /3 to 41/], [{ bands: "x" }, /3 to 41/], [{ center: "" }, /Center LPI/],
    [{ step: "0" }, /Step must be greater/], [{ center: "1", step: "0.5" }, /zero or less/], [{ width: "1.2" }, /too narrow/],
    [{ height: "2" }, /too short/], [{ ppi: "0" }, /Resolution/], [{ width: "100" }, /too large/],
  ];
  for (const [change, message] of cases) assert.throws(() => layoutTarget({ ...wide, ...change }), message, JSON.stringify(change));
  assert.throws(() => drawTarget({ ...wide, ppi: "90" }), /too low/);
});

test("the on-screen version keeps the real footer and layout but wider stripes", () => {
  const small = drawPreview(wide);
  assert.deepEqual([small.width, small.height], [600, 900]);
  const band = small.layout.bands[4];
  let edges = 0;
  for (let u = 1; u < band.width; u++) if (at(small, band.left + u, band.top) !== at(small, band.left + u - 1, band.top)) edges++;
  assert.ok(Math.abs(edges / 2 - band.width / 15) <= 1, "10 stripes per inch at 50 LPI");
  drawPreview({ ...wide, width: "17", height: "22" });
  assert.throws(() => drawPreview({ ...wide, height: "2" }), /too short/);
});

test("the settings file round-trips, and a damaged one gives the defaults", () => {
  const state = { ...defaults(), mode: "fine", fine: { center: "49.705", step: "0.050" }, unit: "mm", width: "101.60", height: "152.4", reading: "49.71" };
  assert.deepEqual(fromText(toText(state)), state);
  for (const text of ["", "null", "{", "[]", JSON.stringify({ ...state, version: 2 }), JSON.stringify({ version: 1, mode: "fine", fine: { center: "abc" } }),
    JSON.stringify({ version: 1, mode: "constructor" })]) assert.deepEqual(fromText(text), defaults(), text);
});
