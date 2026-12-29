"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createLensView } = require("../src/lenticulate/lens.js");
const { resizeImage } = require("../src/lenticulate/preview.js");
const { createInterlacer } = require("../src/lenticulate/interlace.js");

const COLORS = [[250, 10, 20], [30, 240, 40], [50, 60, 230], [200, 200, 0]];

/** Interlace flat frames with the real print code. */
function print({ frames, width = 600, height = 40, lpi = "30", ppi = "600", phase = "0", order }) {
  const doc = { width, height };
  const job = createInterlacer({ doc, crop: { left: 0, top: 0, width, height }, width, height, frames, lpi, ppi, phase });
  for (let k = 0; k < frames; k++) {
    const data = new Uint8Array(width * height * 3);
    for (let i = 0; i < data.length; i++) data[i] = COLORS[(order || [0, 1, 2, 3])[k]][i % 3];
    job.addFrame(k, { data, width, height, components: 3, left: 0, top: 0 });
  }
  return { raster: job.finish(), lens: { lpi, ppi, phase, frames } };
}
const view = settings => { const { raster, lens } = print(settings); return createLensView(raster, lens); };
const flat = ({ data }) => {
  for (let i = 3; i < data.length; i++) assert.equal(data[i], data[i % 3], `byte ${i}`);
  return [...data.slice(0, 3)];
};

test("each viewing angle shows one whole frame, last frame first from the left", () => {
  for (const frames of [2, 3, 4]) {
    const lens = view({ frames });
    for (let k = 0; k < frames; k++) {
      const position = (k + 0.5) / frames;
      assert.deepEqual(flat(lens.draw(position)), COLORS[frames - 1 - k], `${frames} frames, view ${k}`);
      assert.ok(Math.abs(lens.shares(position)[frames - 1 - k] - 1) < 1e-9);
    }
  }
});

test("reversing the frames reverses the views, and half a lens of phase swaps two", () => {
  assert.deepEqual(flat(view({ frames: 2, order: [1, 0] }).draw(0.25)), COLORS[0]);
  assert.deepEqual(flat(view({ frames: 2 }).draw(0.25)), COLORS[1]);
  assert.deepEqual(flat(view({ frames: 2, phase: "0.5" }).draw(0.25)), COLORS[0]);
});

test("views stay clean at a fractional pitch across a full-width print", () => {
  const lens = view({ frames: 4, width: 2880, height: 8, lpi: "49.71", ppi: "720" });
  for (let k = 0; k < 4; k++) assert.deepEqual(flat(lens.draw((k + 0.5) / 4)), COLORS[3 - k]);
});

test("too few pixels per view shows as mixing, and a boundary shows both frames", () => {
  const poor = view({ frames: 4, width: 700, lpi: "99.4", ppi: "300" }); // 0.75 px per view
  for (let k = 0; k < 4; k++) assert.ok(Math.max(...poor.shares((k + 0.5) / 4)) < 0.8);
  const middle = view({ frames: 2 }).shares(0.5);
  assert.ok(Math.abs(middle[0] - 0.5) < 0.01 && Math.abs(middle[1] - 0.5) < 0.01);
});

test("matches a direct calculation on irregular pixels", () => {
  // Twelve whole lenses drawn one pixel each, so nothing is smoothed between them.
  const [lpi, ppi, frames, height] = ["20", "210", 3, 5];
  const pitch = 10.5;
  const width = 12 * pitch;
  const data = Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 73 + (i >> 3) * 41) % 256);
  for (const phase of ["0", "0.2"]) {
    const lens = createLensView({ data, width, height }, { lpi, ppi, phase, frames });
    for (const position of [0.05, 0.3, 0.5, 0.62, 0.9]) {
      const got = lens.draw(position, { width: 12, height });
      for (let n = 1; n < 11; n++) for (let y = 0; y < height; y++) for (let c = 0; c < 3; c++) {
        // Walk the half-view spot, and at each point average the middle half of the view it lands in.
        let sum = 0;
        for (let s = 0; s < 200; s++) {
          const point = (1 - position + Number(phase)) * frames + ((s + 0.5) / 200 - 0.5) / 2;
          const middle = (n + (Math.floor(point) + 0.5) / frames - Number(phase)) * pitch;
          for (let k = 0; k < 50; k++) {
            const u = Math.floor(middle + ((k + 0.5) / 50 - 0.5) * pitch / frames / 2);
            sum += data[(y * width + u) * 3 + c] / 50;
          }
        }
        assert.ok(Math.abs(sum / 200 - got.data[(y * 12 + n) * 3 + c]) <= 4, `${phase} ${position} ${n},${y},${c}`);
      }
    }
  }
});

test("a transition fades evenly across the sheet instead of breaking into strips", () => {
  for (const ppi of ["720", "1000"]) {
    const lens = view({ frames: 4, width: 4 * Number(ppi), height: 6, lpi: "49.71", ppi });
    let last = -1;
    for (const position of [0.18, 0.22, 0.25, 0.28, 0.32]) {
      const { data } = lens.draw(position, { width: 376, height: 4 });
      const red = Array.from({ length: 376 }, (_, x) => data[x * 3]); // 200 in Frame 4, 50 in Frame 3
      assert.ok(Math.max(...red) - Math.min(...red) <= 1, `${ppi} at ${position}`);
      const mixed = lens.shares(position)[2];
      assert.ok(mixed > last, "Frame 3 fades in steadily");
      last = mixed;
    }
  }
});

test("a drawing has the size asked for and keeps vertical detail", () => {
  const [width, height] = [600, 800];
  const data = new Uint8Array(width * height * 3).fill(20);
  data.fill(220, width * 400 * 3); // Dark above, light below.
  const lens = createLensView({ data, width, height }, { lpi: "30", ppi: "600", phase: "0", frames: 3 });
  const image = lens.draw(0.5, { width: 150, height: 200 });
  assert.deepEqual([image.width, image.height, image.data.length], [150, 200, 90000]);
  const at = y => image.data[y * 150 * 3];
  assert.deepEqual([at(98), at(101)], [20, 220]);
});

test("resizing keeps flat colour and averages detail", () => {
  const flatImage = { width: 40, height: 30, data: new Uint8Array(3600).fill(77) };
  assert.ok(resizeImage(flatImage, { width: 33, height: 52 }).data.every(value => value === 77));
  const lines = { width: 64, height: 2, data: Uint8Array.from({ length: 384 }, (_, i) => (Math.floor(i / 3) % 2 ? 200 : 100)) };
  const small = resizeImage(lines, { width: 16, height: 2 });
  assert.ok(small.data.every((value, i) => [0, 15].includes(Math.floor(i / 3) % 16) || Math.abs(value - 150) <= 7));
  assert.equal(resizeImage(lines, { width: 64, height: 2 }), lines);
});

test("shares always add up to one, including both ends of the tilt", () => {
  const lens = view({ frames: 3, lpi: "33.33" });
  for (let i = 0; i <= 20; i++) {
    const total = lens.shares(i / 20).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(total - 1) < 1e-9);
  }
});
