"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createLensView } = require("../src/lenticulate/lens.js");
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
  const [width, height, lpi, ppi] = [331, 6, "17.3", "211"];
  const data = Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 73 + (i >> 3) * 41) % 256);
  const lens = createLensView({ data, width, height }, { lpi, ppi, phase: "0", frames: 3 });
  const pitch = 211 / 17.3;
  for (const position of [0, 0.13, 0.5, 0.77, 1]) {
    const got = lens.draw(position);
    assert.deepEqual([got.width, got.height], [width, height]);
    for (let x = 0; x < width; x++) {
      // Lenses are wider than a preview pixel here, so exactly one covers it.
      const n = Math.min(Math.ceil(width / pitch) - 1, Math.floor((x + 0.5) / pitch));
      const at = (n + 1 - position) * pitch;
      for (let y = 0; y < height; y++) for (let c = 0; c < 3; c++) {
        // Integrate a one-pixel-wide window instead of interpolating.
        let sum = 0;
        for (let s = 0; s < 400; s++) {
          const u = Math.min(width - 1, Math.max(0, Math.floor(at - 0.5 + (s + 0.5) / 400)));
          sum += data[(y * width + u) * 3 + c];
        }
        assert.ok(Math.abs(sum / 400 - got.data[(y * width + x) * 3 + c]) <= 1.5, `${position} ${x},${y},${c}`);
      }
    }
  }
});

test("shares always add up to one, including both ends of the tilt", () => {
  const lens = view({ frames: 3, lpi: "33.33" });
  for (let i = 0; i <= 20; i++) {
    const total = lens.shares(i / 20).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(total - 1) < 1e-9);
  }
});
