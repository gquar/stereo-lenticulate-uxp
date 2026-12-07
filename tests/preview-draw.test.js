"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  drawPair,
  drawReference,
  drawMoving,
  drawEmptyPreview,
  benchmarkMovingLayer,
} = require("../src/preview/draw.js");

function makeCanvas(width, height) {
  const fills = [];
  const context = {
    fillStyle: "",
    fillRect(x, y, w, h) {
      fills.push({ color: this.fillStyle, x, y, w, h });
    },
    clearRect(x, y, w, h) {
      fills.push({ color: "clear", x, y, w, h });
    },
  };
  return {
    width,
    height,
    fills,
    getContext(type) {
      return type === "2d" ? context : null;
    },
  };
}

function edgeEntry(width, height, coordinates) {
  const edges = new Uint8Array(width * height);
  for (const [x, y] of coordinates) edges[y * width + x] = 255;
  return { w: width, h: height, edges };
}

test("drawPair paints opaque background and both edge classes", () => {
  const canvas = makeCanvas(5, 5);
  const bottom = edgeEntry(5, 5, [[1, 1]]);
  const top = edgeEntry(5, 5, [[3, 3]]);

  const stats = drawPair(canvas, bottom, top, { tx: 0, ty: 0, sx: 1, sy: 1 });

  assert.deepEqual(canvas.fills[0], { color: "#ffffff", x: 0, y: 0, w: 5, h: 5 });
  assert.ok(canvas.fills.some(fill => fill.color === "rgb(0,100,200)"));
  assert.ok(canvas.fills.some(fill => fill.color === "rgb(210,50,0)"));
  assert.deepEqual(
    { bottomOnly: stats.bottomOnly, topOnly: stats.topOnly, overlap: stats.overlap },
    { bottomOnly: 1, topOnly: 1, overlap: 0 }
  );
});

test("drawPair marks overlapping edges with the overlap color", () => {
  const canvas = makeCanvas(5, 5);
  const bottom = edgeEntry(5, 5, [[2, 2]]);
  const top = edgeEntry(5, 5, [[2, 2]]);

  const stats = drawPair(canvas, bottom, top, { tx: 0, ty: 0, sx: 1, sy: 1 });

  assert.ok(canvas.fills.some(fill => fill.color === "rgb(40,40,40)"));
  assert.deepEqual(
    { bottomOnly: stats.bottomOnly, topOnly: stats.topOnly, overlap: stats.overlap },
    { bottomOnly: 0, topOnly: 0, overlap: 1 }
  );
});

test("drawPair keeps the no-data placeholder opaque", () => {
  const canvas = makeCanvas(5, 5);

  drawPair(canvas, null, null, null);

  assert.deepEqual(canvas.fills[0], { color: "#ffffff", x: 0, y: 0, w: 5, h: 5 });
});

test("empty preview paints the front canvas opaque without clearing it", () => {
  const reference = makeCanvas(5, 5);
  const front = makeCanvas(5, 5);

  drawEmptyPreview(reference, front);

  assert.deepEqual(front.fills, [
    { color: "#ffffff", x: 0, y: 0, w: 5, h: 5 },
  ]);
});

test("moving-layer redraw clears only its overlay, not the reference canvas", () => {
  const reference = makeCanvas(5, 5);
  const overlay = makeCanvas(5, 5);
  const bottom = edgeEntry(5, 5, [[1, 1]]);
  const top = edgeEntry(5, 5, [[3, 3]]);
  const referenceStats = drawReference(reference, bottom);
  const referenceCommandsBefore = reference.fills.slice();

  const movingStats = drawMoving(overlay, bottom, top, { tx: 0, ty: 0, sx: 1, sy: 1 });

  assert.deepEqual(reference.fills, referenceCommandsBefore);
  assert.equal(overlay.fills[0].color, "clear");
  assert.ok(overlay.fills.some(fill => fill.color === "rgb(210,50,0)"));
  assert.equal(referenceStats.bottomOnly, 1);
  assert.equal(movingStats.topOnly, 1);
  assert.equal(movingStats.bottomOnly, 0); // reference classes are not painted on the overlay
});

test("renderer benchmark reports the fillRect baseline when ImageData APIs are missing", () => {
  const canvas = makeCanvas(5, 5);
  const bottom = edgeEntry(5, 5, [[1, 1]]);
  const top = edgeEntry(5, 5, [[3, 3]]);

  const result = benchmarkMovingLayer(
    canvas, bottom, top, { tx: 0, ty: 0, sx: 1, sy: 1 }, 1
  );

  assert.equal(result.status, "image-data-unavailable");
  assert.equal(result.createImageData, "undefined");
  assert.equal(result.putImageData, "undefined");
  assert.ok(Number.isFinite(result.fillRectAverageMs));
});
