"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { toImageBlobFrame } = require("../src/preview/image-blob-frame.js");

test("converts a non-square RGB view to independent opaque alpha-first pixels", () => {
  const pixels = [
    [255, 255, 255], [0, 100, 200], [210, 50, 0],
    [40, 40, 40], [0, 100, 200], [255, 255, 255],
  ];
  const backing = new Uint8Array(pixels.length * 3 + 6).fill(17);
  const input = backing.subarray(3, 3 + pixels.length * 3);
  pixels.flat().forEach((value, index) => { input[index] = value; });
  const before = new Uint8Array(backing);

  const converted = toImageBlobFrame({ width: 3, height: 2, data: input });

  assert.equal(converted.width, 3);
  assert.equal(converted.height, 2);
  assert.equal(converted.data.length, 3 * 2 * 4);
  assert.deepEqual(Array.from(converted.data), [
    255, 255, 255, 255,
    255, 0, 100, 200,
    255, 210, 50, 0,
    255, 40, 40, 40,
    255, 0, 100, 200,
    255, 255, 255, 255,
  ]);
  assert.deepEqual(backing, before);
  converted.data[0] = 0;
  assert.equal(input[0], 255);
});

test("rejects RGB frames whose storage length does not match dimensions", () => {
  assert.throws(
    () => toImageBlobFrame({ width: 2, height: 1, data: new Uint8Array(3) }),
    /matching dimensions/
  );
});
