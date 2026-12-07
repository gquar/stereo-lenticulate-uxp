"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { pairMatrix, layerTransforms, transformPoint } = require("../src/transform.js");
const { buildPairFrame } = require("../src/preview/draw.js");
const { documentPixels } = require("../src/features/document-pixels.js");

function near(actual, expected) {
  assert.equal(actual.length, expected.length);
  actual.forEach((x, i) => assert.ok(Math.abs(x - expected[i]) < 1e-9, `${actual} != ${expected}`));
}

test("clockwise rotation follows scale about the preview centre, then translation", () => {
  const matrix = pairMatrix({ tx: 2, ty: -1, sx: 2, sy: 0.5, angle: 90 }, 12, 8);
  near(transformPoint(matrix, 6, 4), [8, 3]);
  near(transformPoint(matrix, 7, 6), [7, 5]);
  const inverseAngle = pairMatrix({ angle: -90 }, 12, 8);
  near(transformPoint(inverseAngle, 8, 4), [6, 2]);
});

test("three-layer composition keeps cross terms and converts unequal preview pixel ratios", () => {
  const pairs = [
    { top: { id: 2 } },
    { top: { id: 3 } },
  ];
  const [middle, top] = layerTransforms(pairs, {
    2: { tx: 2, ty: 1, sx: 2, sy: 1 },
    3: { tx: 1, ty: 2, angle: 45 },
  }, 12, 8, 120, 160);
  near(transformPoint(middle.matrix, 90, 100), [140, 120]);
  // Top preview point (7,5) rotates about (6,4), then translates to
  // (7,6+sqrt(2)); middle scales x about 6 and adds (2,1).
  near(transformPoint(top.matrix, 70, 100), [100, 140 + 20 * Math.SQRT2]);
  assert.notEqual(top.matrix.b, -top.matrix.c);
});

test("rotated preview moves only the top mask and identity restores the frame", () => {
  const width = 12, height = 8;
  const mask = points => {
    const edges = new Uint8Array(width * height);
    for (const [x, y] of points) edges[y * width + x] = 255;
    return { w: width, h: height, edges };
  };
  const bottom = mask([[6, 6], [2, 3]]);
  const top = mask([[8, 4]]);
  const rotated = buildPairFrame(bottom, top, { angle: 90 }, width, height);
  const pixel = (frame, x, y) => Array.from(frame.data.subarray((y * width + x) * 3, (y * width + x) * 3 + 3));
  assert.deepEqual(pixel(rotated, 6, 6), [40, 40, 40]);
  assert.deepEqual(pixel(rotated, 2, 3), [0, 100, 200]);
  assert.deepEqual(pixel(rotated, 8, 4), [255, 255, 255]);
  const restored = buildPairFrame(bottom, top, { angle: 0 }, width, height);
  assert.deepEqual(pixel(restored, 8, 4), [210, 50, 0]);
});

test("cropped Photoshop pixels retain their document offset at a pyramid level", () => {
  const crop = Uint8Array.of(255, 20, 10, 15, 90, 20);
  const pixels = documentPixels(crop, 2, 1, { left: 1, top: 1, right: 3, bottom: 2 }, 1,
    { width: 10, height: 6 }, { width: 5, height: 3 });
  assert.deepEqual(Array.from(pixels.slice(18, 24)), Array.from(crop));
  assert.equal(pixels.slice(0, 18).every(value => value === 255), true);
  assert.equal(pixels.slice(24).every(value => value === 255), true);
});
