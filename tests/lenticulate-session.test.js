"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSession } = require("../src/lenticulate/session.js");
const { createCoverage, addCoverage, framesWithGaps, exactCrop, transparentPixels } = require("../src/lenticulate/crop.js");
const { buildPreview, drawCrop } = require("../src/lenticulate/preview.js");

function frame(width, height, opaque, color = () => [10, 20, 30]) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    data.set([...color(x, y), opaque(x, y) ? 255 : 0], (y * width + x) * 4);
  }
  return { data, width, height, components: 4, left: 0, top: 0 };
}

function loaded(width, height, ppi, frames) {
  const session = createSession();
  const coverage = createCoverage(width, height);
  frames.forEach(f => addCoverage(coverage, f));
  const document = { id: 1, name: "art", width, height, ppi };
  session.load({ document, coverage, historyId: 1, frames: frames.map((_, i) => ({ id: i + 10, name: `F${i}` })) }, []);
  return session;
}
const all = () => true;
const box = ({ left, top, width, height }) => [left, top, width, height];

test("settings start at the source size with a blank pitch", () => {
  const session = loaded(1000, 1501, 299.9994, [frame(1000, 1501, all), frame(1000, 1501, all)]);
  assert.equal(session.state.print.lpi, "");
  const { output, resize, blockers } = session.review();
  assert.deepEqual([output.width, output.height, resize.unchanged], [1000, 1501, true]);
  assert.deepEqual(blockers, ["Enter the measured LPI of your lens sheet."]);
  session.state.print.lpi = "49.71000";
  assert.deepEqual(session.review().blockers, []);
  assert.equal(session.job().print.lpi, "49.71000");
});

test("a hand-placed crop survives setting changes until the suggestion is restored", () => {
  const session = loaded(60, 60, 10, [frame(60, 60, all), frame(60, 60, all)]);
  const set = (width, height) => { Object.assign(session.state.print, { width, height }); session.settle(); };
  assert.deepEqual(box(session.state.crop), [0, 0, 60, 60]);
  session.setCrop({ left: 10, top: 20, width: 30, height: 30 });
  set("2", "4");
  assert.deepEqual(box(session.state.crop), [17, 20, 15, 30]);
  set("4", "4"); // Back to square: the original box returns, not a shrunken one.
  assert.deepEqual(box(session.state.crop), [10, 20, 30, 30]);
  set("", "4"); // Half-typed values leave the crop alone.
  assert.deepEqual(box(session.state.crop), [10, 20, 30, 30]);
  assert.ok(session.review().blockers.length > 0);
  set("2", "4");
  session.restoreCrop();
  assert.deepEqual(box(session.state.crop), [15, 0, 30, 60]);
});

test("Use 100% finds an opaque box of the print's exact size near the current crop", () => {
  const session = loaded(40, 40, 10, [frame(40, 40, x => x >= 3), frame(40, 40, all)]);
  Object.assign(session.state.print, { width: "3.5", height: "3.5" });
  session.settle();
  assert.equal(session.state.crop.width, 37);
  assert.equal(session.useExact(), null);
  assert.deepEqual([session.state.crop.width, session.review().resize.unchanged], [35, true]);
  session.state.print.width = session.state.print.height = "3.9";
  assert.match(session.useExact(), /must be enlarged/);
});

test("reversing keeps warnings on the right frame", () => {
  const session = loaded(20, 20, 10, [frame(20, 20, x => x > 4), frame(20, 20, all), frame(20, 20, all)]);
  session.state.print.lpi = "2";
  session.setCrop({ left: 0, top: 0, width: 20, height: 20 });
  assert.match(session.review().blockers[0], /frame 1\./);
  session.reverse();
  assert.deepEqual(session.review().gaps, [{ label: 1, count: 100 }]);
  assert.deepEqual(session.job().layerIds, [12, 11, 10]);
});

test("no shared area names the frames that would fix it", () => {
  const session = loaded(20, 20, 10, [frame(20, 20, x => x < 10), frame(20, 20, x => x >= 10), frame(20, 20, all)]);
  assert.equal(session.state.crop, null);
  assert.ok(session.review().blockers.some(b => /Leaving out frame 1 or 2 would fix it/.test(b)));
});

test("units convert, and thin sampling and enlargement warn", () => {
  const session = loaded(40, 60, 10, Array(8).fill(frame(40, 60, all)));
  session.setUnit("mm");
  assert.deepEqual([session.state.print.width, session.state.print.height], ["101.6", "152.4"]);
  assert.deepEqual([session.review().output.width, session.review().output.height], [40, 60]);
  Object.assign(session.state.print, { ppi: "20", lpi: "3" });
  const { warnings, blockers } = session.review();
  assert.deepEqual(blockers, []);
  assert.equal(warnings.length, 2);
});

test("fields show their unit, and accept one that is typed", () => {
  const session = loaded(40, 60, 10, [frame(40, 60, all), frame(40, 60, all)]);
  const { state, fieldText, readField } = session;
  assert.deepEqual(["width", "ppi", "lpi", "phase"].map(fieldText), ["4 in", "10 PPI", "", "0"]);
  for (const [typed, width] of [["5", "5"], [" 5.250 in ", "5.250"], ['3"', "3"], ["4 inches", "4"], ["101.6mm", "4"], ["wide", "wide"], ["", ""]]) {
    readField("width", typed);
    assert.equal(state.print.width, width, typed);
  }
  assert.equal(fieldText("width"), "");
  readField("ppi", "720 ppi");
  readField("lpi", "49.71000");
  assert.deepEqual([state.print.ppi, state.print.lpi], ["720", "49.71000"]);
  session.setUnit("mm");
  assert.equal(fieldText("height"), "152.4 mm");
  session.setUnit("in");
  readField("width", "100 mm");
  assert.equal(fieldText("width"), "3.937 in");
  session.setUnit("mm");
  assert.equal(fieldText("width"), "100 mm");
  readField("height", "6 in");
  assert.equal(state.print.height, "152.4");
});

test("gap counts and exact placement match direct searches", () => {
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let round = 0; round < 40; round++) {
    const masks = [0.05, 0.1].map(p => Array.from({ length: 13 * 11 }, () => random() >= p));
    const frames = masks.map(m => frame(13, 11, (x, y) => m[y * 13 + x]));
    const coverage = createCoverage(13, 11);
    frames.forEach(f => addCoverage(coverage, f));
    const crop = { left: 2, top: 1, width: 9, height: 8 };
    const want = frames.map((f, i) => ({ frame: i + 1, count: transparentPixels(f, crop).count })).filter(g => g.count);
    assert.deepEqual(framesWithGaps(coverage, crop), want);
    const near = { left: 6, top: 5, width: 3, height: 4 };
    let best = null;
    for (let top = 0; top <= 7; top++) for (let left = 0; left <= 10; left++) {
      const place = { left, top, width: 3, height: 4 };
      if (frames.some(f => transparentPixels(f, place).count)) continue;
      const d = (left - 6) ** 2 + (top - 5) ** 2;
      if (!best || d < best.d) best = { d, place };
    }
    assert.deepEqual(exactCrop(coverage, { width: 3, height: 4 }, near), best && best.place);
  }
});

test("the preview dims what is cut off and marks single clear pixels", () => {
  const source = frame(1280, 640, (x, y) => !(x === 700 && y === 300), () => [200, 100, 50]);
  const doc = { width: 1280, height: 640 };
  const preview = buildPreview(source, doc);
  assert.deepEqual([preview.width, preview.height], [640, 320]);
  assert.equal(preview.gap.reduce((a, b) => a + b), 1);
  const at = (image, x, y) => Array.from(image.data.slice((y * 640 + x) * 3, (y * 640 + x) * 3 + 3));
  const drawn = drawCrop(preview, { left: 200, top: 100, width: 800, height: 400 }, doc);
  assert.deepEqual(at(drawn, 20, 20), [60, 30, 15]);
  assert.deepEqual(at(drawn, 200, 200), [200, 100, 50]);
  assert.deepEqual(at(drawn, 300, 50), [255, 255, 255]);
  assert.equal(at(drawn, 350, 150)[0], 255);
  assert.deepEqual(at(preview, 20, 20), [200, 100, 50], "the stored preview is not changed");
});
