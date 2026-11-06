"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildPairFrame, drawPair } = require("../src/preview/draw.js");

const COLORS = {
  "#ffffff": [255, 255, 255],
  "rgb(0,100,200)": [0, 100, 200],
  "rgb(210,50,0)": [210, 50, 0],
  "rgb(40,40,40)": [40, 40, 40],
};

function edgeEntry(width, height, coordinates) {
  const edges = new Uint8Array(width * height);
  for (const [x, y] of coordinates) {
    if (x >= 0 && y >= 0 && x < width && y < height) edges[y * width + x] = 255;
  }
  return { w: width, h: height, edges };
}

function makeCanvas(width, height) {
  const data = new Uint8Array(width * height * 3);
  const ctx = {
    fillStyle: "#000000",
    setTransform() {},
    fillRect(x, y, w, h) {
      const color = COLORS[this.fillStyle];
      assert.ok(color, `unexpected fill color ${this.fillStyle}`);
      for (let py = y; py < y + h; py++) {
        for (let px = x; px < x + w; px++) {
          data.set(color, (py * width + px) * 3);
        }
      }
    },
  };
  return {
    width,
    height,
    data,
    getContext(type) { return type === "2d" ? ctx : null; },
  };
}

function assertMatchesDrawPair(bottom, top, transform, width, height) {
  const canvas = makeCanvas(width, height);
  drawPair(canvas, bottom, top, transform);
  const frame = buildPairFrame(bottom, top, transform, width, height);
  assert.equal(frame.width, width);
  assert.equal(frame.height, height);
  assert.deepEqual(frame.data, canvas.data);
  assert.equal(frame.data.length, width * height * 3);
  return frame;
}

test("RGB frame matches drawPair for translation, scaling, clipping, and overlap", () => {
  const bottom = edgeEntry(8, 6, [
    [0, 0], [1, 1], [2, 2], [3, 3], [4, 4], [5, 2], [6, 1], [7, 5],
  ]);
  const top = edgeEntry(8, 6, [
    [0, 0], [1, 1], [2, 1], [3, 2], [4, 3], [5, 4], [6, 5], [7, 0],
  ]);
  const transforms = [
    { tx: 0, ty: 0, sx: 1, sy: 1 },
    { tx: 2, ty: -1, sx: 1, sy: 1 },
    { tx: -20, ty: 0, sx: 1, sy: 1 }, // fully clipped moving edges
    { tx: -1, ty: 1, sx: 1.75, sy: 1.5 },
  ];

  for (const transform of transforms) {
    assertMatchesDrawPair(bottom, top, transform, 8, 6);
  }
});

test("RGB frame matches drawPair when either or both entries are missing", () => {
  const entry = edgeEntry(4, 3, [[0, 0], [1, 1], [3, 2]]);
  assertMatchesDrawPair(null, null, null, 4, 3);
  assertMatchesDrawPair(entry, null, null, 4, 3);
  assertMatchesDrawPair(null, entry, { tx: 1, ty: 0, sx: 1, sy: 1 }, 4, 3);

  const defaultFrame = buildPairFrame(null, null, null);
  assert.equal(defaultFrame.width, 300);
  assert.equal(defaultFrame.height, 200);
  assert.deepEqual(Array.from(defaultFrame.data.slice(0, 3)), [255, 255, 255]);
});

test("RGB frames own independent output buffers across subsequent builds", () => {
  const bottom = edgeEntry(3, 2, [[1, 0]]);
  const first = buildPairFrame(bottom, null, null, 3, 2);
  const saved = new Uint8Array(first.data);
  const second = buildPairFrame(null, edgeEntry(3, 2, [[2, 1]]), null, 3, 2);

  assert.notStrictEqual(first.data, second.data);
  assert.deepEqual(first.data, saved);
  assert.deepEqual(Array.from(first.data.slice(3, 6)), [0, 100, 200]);
});
