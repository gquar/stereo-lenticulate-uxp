"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { computeEdges } = require("../src/features/edges.js");

test("flat input produces an empty edge mask", () => {
  const pixels = new Uint8Array(8 * 6 * 3).fill(90);
  const edges = computeEdges(pixels, 8, 6);

  assert.equal(edges.length, 8 * 6);
  assert.equal(edges.some(Boolean), false);
});

test("a strong vertical boundary produces edge pixels", () => {
  const width = 8;
  const height = 8;
  const pixels = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 4; x < width; x++) {
      const i = (y * width + x) * 3;
      pixels[i] = pixels[i + 1] = pixels[i + 2] = 255;
    }
  }

  const edges = computeEdges(pixels, width, height);
  assert.equal(edges.length, width * height);
  assert.ok(edges.some(Boolean));
  assert.ok(edges.every(value => value === 0 || value === 255));
});
