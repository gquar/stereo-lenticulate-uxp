"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createCoverage, addCoverage, suggestCrop, limitingFrames, transparentPixels, moveCrop, resizeCrop, checkCrop,
} = require("../src/lenticulate/crop.js");

/** Untrimmed RGBA frame, opaque where the predicate holds. */
function frame(width, height, opaque, alpha = 0) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    data[(y * width + x) * 4 + 3] = opaque(x, y) ? 255 : alpha;
  }
  return { data, width, height, components: 4, left: 0, top: 0 };
}

function cover(width, height, frames) {
  const coverage = createCoverage(width, height);
  for (const f of frames) addCoverage(coverage, f);
  return coverage;
}

// Independent reference: try every rectangle and look at every pixel in it.
function exhaustive(width, height, open, aspect) {
  const wide = aspect.width >= aspect.height;
  const ratio = wide ? aspect.height / aspect.width : aspect.width / aspect.height;
  const candidates = [];
  for (let top = 0; top < height; top++) for (let left = 0; left < width; left++) {
    for (let w = 1; left + w <= width; w++) for (let h = 1; top + h <= height; h++) {
      const [long, short] = wide ? [w, h] : [h, w];
      if (short !== Math.max(1, Math.round(long * ratio))) continue;
      let clear = true;
      for (let y = top; clear && y < top + h; y++) for (let x = left; x < left + w; x++) {
        if (!open(x, y)) { clear = false; break; }
      }
      if (clear) candidates.push({ left, top, width: w, height: h });
    }
  }
  const off = c => (c.left + c.width / 2 - width / 2) ** 2 + (c.top + c.height / 2 - height / 2) ** 2;
  candidates.sort((a, b) => b.width * b.height - a.width * a.height || off(a) - off(b) || a.top - b.top || a.left - b.left);
  return candidates[0] || null;
}

test("the suggestion matches an exhaustive search on irregular masks", () => {
  let seed = 20261228;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const aspects = [{ width: 2, height: 3 }, { width: 3, height: 2 }, { width: 1, height: 1 }, { width: 5, height: 7 }];
  for (let round = 0; round < 120; round++) {
    const width = 5 + Math.floor(random() * 9);
    const height = 5 + Math.floor(random() * 9);
    const density = [0.02, 0.08, 0.25][round % 3];
    const masks = Array.from({ length: 3 }, () => Array.from({ length: width * height }, () => random() >= density));
    const coverage = cover(width, height, masks.map(m => frame(width, height, (x, y) => m[y * width + x])));
    const aspect = aspects[round % aspects.length];
    const open = (x, y) => masks.every(m => m[y * width + x]);
    assert.deepEqual(suggestCrop(coverage, aspect), exhaustive(width, height, open, aspect), `round ${round}`);
  }
});

test("offset borders, holes and ties give the expected box", () => {
  const aspect = { width: 2, height: 3 };
  const full = frame(8, 12, () => true);
  assert.deepEqual(suggestCrop(cover(8, 12, [full, full]), aspect), { left: 0, top: 0, width: 8, height: 12 });
  // Trimmed frames: only pixels inside their bounds count as present.
  const part = (left, top, width, height) => ({ ...frame(width, height, () => true), left, top });
  assert.deepEqual(
    suggestCrop(cover(8, 12, [part(0, 0, 6, 12), part(2, 3, 6, 9)]), aspect), { left: 2, top: 3, width: 4, height: 6 }
  );
  // One central hole leaves equal boxes on both sides. The tie goes left.
  const hole = frame(9, 6, x => x !== 4);
  assert.deepEqual(suggestCrop(cover(9, 6, [hole]), aspect), { left: 0, top: 0, width: 4, height: 6 });
});

test("one nearly opaque pixel is excluded and reported", () => {
  const soft = frame(6, 6, (x, y) => !(x === 5 && y === 0), 254);
  const crop = { left: 0, top: 0, width: 6, height: 6 };
  assert.deepEqual(transparentPixels(soft, crop), { count: 1, first: { x: 5, y: 0 } });
  assert.equal(transparentPixels(soft, { ...crop, width: 5 }).count, 0);
  assert.equal(suggestCrop(cover(6, 6, [soft]), { width: 1, height: 1 }).width, 5);
});

test("with no shared area, the frames that would fix it are named", () => {
  const all = frame(8, 8, () => true);
  const left = frame(8, 8, x => x < 4);
  const right = frame(8, 8, x => x >= 4);
  const square = { width: 1, height: 1 };
  const coverage = cover(8, 8, [left, all, right]);
  assert.equal(suggestCrop(coverage, square), null);
  assert.deepEqual(limitingFrames(coverage, square).map(f => [f.frame, f.crop.width]), [[1, 4], [3, 4]]);
  assert.deepEqual(limitingFrames(cover(8, 8, [all, all]), square), []);
  // Two frames empty in the same place: leaving out just one cannot help.
  assert.deepEqual(limitingFrames(cover(8, 8, [left, left, all]), square), []);
});

test("moving and resizing keep the shape and stay in the document", () => {
  const doc = { width: 100, height: 100 };
  const aspect = { width: 2, height: 3 };
  const crop = { left: 20, top: 20, width: 40, height: 60 };
  assert.deepEqual(moveCrop(crop, 500, -500, doc), { left: 60, top: 0, width: 40, height: 60 });
  assert.deepEqual(resizeCrop(crop, "se", 40, 50, aspect, doc), { left: 20, top: 20, width: 20, height: 30 });
  assert.deepEqual(resizeCrop(crop, "nw", 40, 50, aspect, doc), { left: 40, top: 50, width: 20, height: 30 });
  for (const corner of ["nw", "ne", "sw", "se"]) for (const [x, y] of [[-900, 900], [900, 900], [-900, -900], [41, 52]]) {
    const next = resizeCrop(crop, corner, x, y, aspect, doc);
    checkCrop(next, doc.width, doc.height);
    assert.ok(Math.abs(next.width - next.height * 2 / 3) <= 0.5);
    if (corner.includes("n")) assert.equal(next.top + next.height, 80); else assert.equal(next.top, 20);
    if (corner.includes("w")) assert.equal(next.left + next.width, 60); else assert.equal(next.left, 20);
  }
  assert.throws(() => checkCrop({ left: 61, top: 0, width: 40, height: 60 }, 100, 100), RangeError);
});
