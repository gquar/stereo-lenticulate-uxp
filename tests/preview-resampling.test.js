"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildPairFrame } = require("../src/preview/draw.js");

function entry(w, h, points) {
  const edges = new Uint8Array(w * h);
  for (const [x, y] of points) edges[y * w + x] = 255;
  return { w, h, edges };
}
function painted(frame, x, y) {
  return frame.data[(y * frame.width + x) * 3] !== 255;
}

// Independent forward-footprint oracle: transform the full unit square of
// each occupied source pixel, then test which destination centres it covers.
// This checks geometry rather than comparing two consumers of one classifier.
function assertFootprints(mask, t, width = mask.w, height = mask.h) {
  const frame = buildPairFrame(null, mask, t, width, height);
  const expected = new Uint8Array(width * height);
  for (let ey = 0; ey < mask.h; ey++) for (let ex = 0; ex < mask.w; ex++) {
    if (!mask.edges[ey * mask.w + ex]) continue;
    const left = ((ex - 0.5 - mask.w / 2) * t.sx + t.tx + mask.w / 2) * width / mask.w;
    const right = ((ex + 0.5 - mask.w / 2) * t.sx + t.tx + mask.w / 2) * width / mask.w;
    const top = ((ey - 0.5 - mask.h / 2) * t.sy + t.ty + mask.h / 2) * height / mask.h;
    const bottom = ((ey + 0.5 - mask.h / 2) * t.sy + t.ty + mask.h / 2) * height / mask.h;
    for (let y = Math.max(0, Math.ceil(top)); y < Math.min(height, Math.ceil(bottom)); y++) {
      for (let x = Math.max(0, Math.ceil(left)); x < Math.min(width, Math.ceil(right)); x++) {
        expected[y * width + x] = 1;
      }
    }
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    assert.equal(painted(frame, x, y), !!expected[y * width + x], `pixel ${x},${y}, ${JSON.stringify(t)}`);
  }
  return frame;
}

test("continuous lines, diagonal and closed outline follow whole pixel footprints", () => {
  const points = [];
  for (let n = 7; n <= 17; n++) {
    points.push([n, 7], [n, 17], [7, n], [17, n], [n, n]);
  }
  const mask = entry(25, 25, points);
  for (const [sx, sy, tx, ty] of [
    [1, 1, 0, 0], [1.01, 1.01, 0, 0], [1.5, 1.75, 0.25, -0.25],
    [2, 2, 0, 0], [4, 4, 0, 0], [1.25, 2, -8, 3],
    [0.5, 0.75, 1, -2], [1, 1, 100, -100],
  ]) assertFootprints(mask, { sx, sy, tx, ty });
  assertFootprints(mask, { sx: 1.25, sy: 1.5, tx: 0, ty: 0 }, 50, 40);
});

test("a small enlargement does not double the thickness of a centred line", () => {
  const mask = entry(24, 24, Array.from({ length: 16 }, (_, i) => [12, i + 4]));
  const frame = buildPairFrame(null, mask, { sx: 1.01, sy: 1.01 }, 24, 24);
  assert.equal(Array.from({ length: 24 }, (_, x) => painted(frame, x, 12)).filter(Boolean).length, 1);
});

test("4x enlargement keeps a continuous line continuous and a deliberate gap open", () => {
  const mask = entry(40, 24, [[17, 12], [18, 12], [19, 12], [21, 12], [22, 12]]);
  const frame = buildPairFrame(null, mask, { sx: 4, sy: 1 }, 40, 24);
  for (let x = 6; x < 18; x++) assert.ok(painted(frame, x, 12), `continuous span ${x}`);
  for (let x = 18; x < 22; x++) assert.ok(!painted(frame, x, 12), `intentional gap ${x}`);
  for (let x = 22; x < 30; x++) assert.ok(painted(frame, x, 12));
});

test("identity preserves every mask pixel; invalid scales retain safe defaults", () => {
  const mask = entry(7, 5, [[0, 0], [6, 4], [3, 2], [2, 2]]);
  const frame = buildPairFrame(null, mask, { tx: NaN, ty: Infinity, sx: 0, sy: -1 }, 7, 5);
  for (let i = 0; i < mask.edges.length; i++) assert.equal(frame.data[i * 3] !== 255, !!mask.edges[i]);
  const clipped = buildPairFrame(null, mask, { tx: 2 ** 40 }, 7, 5);
  assert.equal(clipped.stats.pixelsDrawn, 0);
});

test("enlargement preserves separate objects and the background between them", () => {
  const points = [];
  for (let y = 2; y < 8; y++) points.push([6, y], [9, y]);
  const mask = entry(16, 10, points);
  const frame = buildPairFrame(null, mask, { sx: 2, sy: 1 }, 16, 10);
  for (let y = 2; y < 8; y++) {
    for (const x of [3, 4, 9, 10]) assert.ok(painted(frame, x, y));
    for (let x = 5; x < 9; x++) assert.ok(!painted(frame, x, y));
  }
});

test("transformed overlap has exact colors and leaves the reference unchanged", () => {
  const bottom = entry(12, 10, [[3, 5], [5, 5], [8, 5]]);
  const top = entry(12, 10, [[5, 5], [6, 5]]);
  const before = buildPairFrame(bottom, null, null, 12, 10);
  const frame = buildPairFrame(bottom, top, { sx: 2, sy: 1, tx: 1, ty: 0 }, 12, 10);
  const colorAt = x => Array.from(frame.data.slice((5 * 12 + x) * 3, (5 * 12 + x + 1) * 3));
  assert.deepEqual(colorAt(3), [0, 100, 200]);
  assert.deepEqual(colorAt(4), [210, 50, 0]);
  assert.deepEqual(colorAt(5), [40, 40, 40]);
  assert.deepEqual(colorAt(6), [210, 50, 0]);
  assert.deepEqual(colorAt(7), [210, 50, 0]);
  assert.deepEqual(colorAt(8), [0, 100, 200]);
  assert.equal(frame.stats.overlap, 1);
  assert.deepEqual(buildPairFrame(bottom, null, null, 12, 10).data, before.data);
});

test("integer nudges clip at the source boundary and reset returns exact identity", () => {
  const mask = entry(12, 10, [[0, 0], [3, 2], [11, 9]]);
  const initial = buildPairFrame(null, mask, null, 12, 10);
  const moved = buildPairFrame(null, mask, { sx: 1, sy: 1, tx: 2, ty: -1 }, 12, 10);
  assert.equal(moved.stats.topOnly, 1);
  assert.ok(painted(moved, 5, 1));
  assert.deepEqual(buildPairFrame(null, mask, null, 12, 10).data, initial.data);
});
