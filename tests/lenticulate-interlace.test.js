"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createInterlacer } = require("../src/lenticulate/interlace.js");
const { resampleInto } = require("../src/lenticulate/resample.js");

function makeFrame(width, height, pixel, { left = 0, top = 0, components = 4 } = {}) {
  const data = new Uint8Array(width * height * components);
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = pixel(x + left, y + top);
    for (let c = 0; c < components; c++) data[i++] = value[c] ?? 255;
  }
  return { data, width, height, components, left, top };
}

function run(options, frames) {
  const job = createInterlacer({ phase: "0", frames: frames.length, ...options });
  frames.forEach((frame, i) => job.addFrame(i, frame));
  return { ...job.finish(), lookup: job.lookup };
}
const at = (image, x, y) => Array.from(image.data.slice((y * image.width + x) * 3, (y * image.width + x) * 3 + 3));
const range = n => Array.from({ length: n }, (_, i) => i);

// Independent reference: one direct 2D weighted sum per pixel over the plane.
function directResize(frame, crop, width, height, x, y) {
  const cubic = d => {
    const t = Math.abs(d);
    return t < 1 ? 1.5 * t ** 3 - 2.5 * t ** 2 + 1 : t < 2 ? -0.5 * t ** 3 + 2.5 * t ** 2 - 4 * t + 2 : 0;
  };
  const sx = crop.width / width, sy = crop.height / height;
  const cx = (x + 0.5) * sx - 0.5, cy = (y + 0.5) * sy - 0.5;
  const wx = Math.max(1, sx), wy = Math.max(1, sy);
  const sum = [0, 0, 0];
  let total = 0;
  for (let j = Math.floor(cy - 2 * wy) - 1; j <= cy + 2 * wy + 1; j++) {
    for (let i = Math.floor(cx - 2 * wx) - 1; i <= cx + 2 * wx + 1; i++) {
      const weight = cubic((i - cx) / wx) * cubic((j - cy) / wy);
      const px = crop.left + Math.min(crop.width - 1, Math.max(0, i)) - frame.left;
      const py = crop.top + Math.min(crop.height - 1, Math.max(0, j)) - frame.top;
      for (let c = 0; c < 3; c++) sum[c] += weight * frame.data[(py * frame.width + px) * frame.components + c];
      total += weight;
    }
  }
  return sum.map(v => Math.min(255, Math.max(0, v / total)));
}

const coded = k => (x, y) => [k * 60 + 10, (x * 7 + y * 3) % 256, (x * 5 + y * 11 + k) % 256];

test("at 100% every output pixel is copied from the chosen frame at the same place", () => {
  const doc = { width: 40, height: 30 };
  const crop = { left: 5, top: 4, width: 30, height: 20 };
  // Different trimmed bounds and channel counts must not move anything.
  const frames = [
    makeFrame(40, 30, coded(0)),
    makeFrame(33, 24, coded(1), { left: 4, top: 2 }),
    makeFrame(30, 20, coded(2), { left: 5, top: 4, components: 3 }),
  ];
  const before = frames.map(f => Buffer.from(f.data));
  for (const lenses of ["vertical", "horizontal"]) {
    const out = run({ doc, crop, width: 30, height: 20, ppi: "10", lpi: "3", lenses }, frames);
    for (let y = 0; y < 20; y++) for (let x = 0; x < 30; x++) {
      const u = lenses === "vertical" ? x : y;
      // Same rule by integers: floor(3 * frac((2u + 1) * 3 / 20)).
      const k = Math.floor(3 * (((2 * u + 1) * 3) % 20) / 20);
      assert.deepEqual(at(out, x, y), coded(k)(x + 5, y + 4), `${lenses} ${x},${y}`);
    }
  }
  frames.forEach((f, i) => assert.ok(before[i].equals(f.data), "source unchanged"));
});

test("reversing the frame list mirrors the selection and repeats exactly", () => {
  const options = { doc: { width: 24, height: 4 }, crop: { left: 0, top: 0, width: 24, height: 4 }, width: 24, height: 4, ppi: "8", lpi: "1.7" };
  const frames = range(4).map(k => makeFrame(24, 4, () => [k, 0, 0]));
  const forward = run(options, frames);
  const reversed = run(options, frames.slice().reverse());
  for (let x = 0; x < 24; x++) assert.equal(at(reversed, x, 2)[0], 3 - at(forward, x, 2)[0]);
  assert.deepEqual(run(options, frames).data, forward.data);
});

test("resizing matches a direct 2D calculation, up, down and unevenly", () => {
  const noise = (x, y) => [(x * x * 31 + y * 17) % 256, (x * 91 + y * y * 13) % 256, x > 12 ? 255 : 0];
  const frame = makeFrame(26, 24, noise, { left: 2, top: 1 });
  const crop = { left: 4, top: 3, width: 20, height: 18 };
  for (const [width, height] of [[20, 18], [27, 24], [13, 11], [5, 4], [31, 9]]) {
    const data = new Uint8Array(width * height * 3);
    resampleInto(data, { width, height }, frame, crop, range(width), range(height));
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const want = directResize(frame, crop, width, height, x, y);
      at({ data, width }, x, y).forEach((v, c) =>
        assert.ok(Math.abs(v - want[c]) <= 0.5 + 1e-6, `${width}x${height} ${x},${y},${c}: ${v} vs ${want[c]}`));
    }
  }
});

test("flat colour stays exact and fine checks shrink to grey without moiré", () => {
  const doc = { width: 90, height: 90 };
  const crop = { left: 0, top: 0, ...doc };
  const flat = makeFrame(90, 90, () => [255, 1, 128]);
  const out = run({ doc, crop, width: 71, height: 37, ppi: "20", lpi: "3" }, [flat, flat]);
  for (let i = 0; i < out.data.length; i += 3) assert.deepEqual(Array.from(out.data.slice(i, i + 3)), [255, 1, 128]);

  const checks = makeFrame(90, 90, (x, y) => Array(3).fill((x + y) % 2 ? 255 : 0));
  const grey = run({ doc, crop, width: 30, height: 30, ppi: "20", lpi: "3" }, [checks, checks]);
  for (let y = 4; y < 26; y++) for (let x = 4; x < 26; x++) {
    assert.ok(Math.abs(at(grey, x, y)[0] - 127.5) < 3, `${x},${y}: ${at(grey, x, y)[0]}`);
  }
});

test("interlacing picks exactly the pixels of each fully resized frame", () => {
  const doc = { width: 50, height: 44 };
  const crop = { left: 3, top: 2, width: 40, height: 36 };
  const frames = range(3).map(k => makeFrame(50, 44, coded(k)));
  for (const [width, height] of [[30, 27], [60, 54]]) for (const lenses of ["vertical", "horizontal"]) {
    const out = run({ doc, crop, width, height, ppi: "12", lpi: "1.37", phase: "-0.3", lenses }, frames);
    const full = frames.map(frame => {
      const data = new Uint8Array(width * height * 3);
      resampleInto(data, { width, height }, frame, crop, range(width), range(height));
      return { data, width };
    });
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const k = out.lookup[lenses === "vertical" ? x : y];
      assert.deepEqual(at(out, x, y), at(full[k], x, y));
    }
  }
});

// Real print dimensions at 96% and 120%. Red carries the frame number and
// green a position ramp shared by every view.
for (const [sourceWidth, sourceHeight] of [[3000, 4500], [2400, 3600]]) {
  test(`${sourceWidth} × ${sourceHeight} crop fills a 4 × 6 in, 720 PPI print`, () => {
    const left = 12, top = 7;
    const doc = { width: sourceWidth + 20, height: sourceHeight + 10 };
    const crop = { left, top, width: sourceWidth, height: sourceHeight };
    const ramp = (value, size) => value * 255 / size;
    const frames = range(2).map(k => makeFrame(doc.width, doc.height, (x, y) =>
      [k * 200, Math.round(ramp(x - left + 0.5, sourceWidth)), Math.round(ramp(y - top + 0.5, sourceHeight))]));
    const out = run({ doc, crop, width: 2880, height: 4320, ppi: "720", lpi: "49.71" }, frames);
    for (let y = 8; y < 4312; y += 173) for (let x = 8; x < 2872; x++) {
      const [r, g, b] = at(out, x, y);
      assert.equal(r, out.lookup[x] * 200);
      assert.ok(Math.abs(g - ramp(x + 0.5, 2880)) <= 1.1 && Math.abs(b - ramp(y + 0.5, 4320)) <= 1.1, `${x},${y}`);
    }
  });
}

test("unsafe jobs are refused rather than producing a partial print", () => {
  const good = { doc: { width: 8, height: 8 }, crop: { left: 0, top: 0, width: 8, height: 8 }, width: 8, height: 8, ppi: "8", lpi: "2", frames: 2 };
  const solid = makeFrame(8, 8, () => [1, 2, 3]);
  for (const bad of [
    { crop: { left: 1, top: 0, width: 8, height: 8 } }, { crop: { left: 0, top: 0, width: 7.5, height: 8 } },
    { width: 0 }, { width: 40000 }, { width: 30000, height: 30000 }, { lenses: "diagonal" }, { frames: 1 }, { lpi: "0" },
  ]) assert.throws(() => createInterlacer({ ...good, ...bad }), RangeError, JSON.stringify(bad));

  const job = createInterlacer(good);
  job.addFrame(0, solid);
  assert.throws(() => job.finish(), /1 of 2/);
  assert.throws(() => job.addFrame(0, solid), /already added/);
  assert.throws(() => job.addFrame(2, solid), RangeError);
  assert.throws(() => job.addFrame(1, { ...solid, data: solid.data.slice(1) }), /does not match/);
  assert.throws(() => job.addFrame(1, makeFrame(7, 8, () => [1, 2, 3])), /8 transparent/);
  const soft = makeFrame(8, 8, (x, y) => [1, 2, 3, x === 4 && y === 4 ? 254 : 255]);
  assert.throws(() => job.addFrame(1, soft), /Frame 2 has 1 transparent/);
});
