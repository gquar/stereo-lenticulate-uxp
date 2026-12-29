"use strict";

const { requireInteger } = require("./numbers.js");

// A frame is { data, width, height, components, left, top }: 8-bit chunky RGB or
// RGBA pixels whose top-left corner sits at left,top in the document. Photoshop
// trims empty margins, so anything outside the frame's pixels is transparent.
// Rectangles are half-open { left, top, width, height } in document pixels.

const SEVERAL = 255;

function checkFrame(frame) {
  const { data, width, height, components, left, top } = frame;
  if (components !== 3 && components !== 4) throw new RangeError("Frames must be RGB or RGBA.");
  if (![width, height, left, top].every(Number.isInteger) || width < 1 || height < 1) {
    throw new RangeError("Frame bounds must be whole pixels.");
  }
  if (!(data instanceof Uint8Array) || data.length !== width * height * components) {
    throw new RangeError("Frame data does not match its dimensions.");
  }
}

function isOpaque(frame, x, y) {
  const column = x - frame.left;
  const row = y - frame.top;
  if (column < 0 || row < 0 || column >= frame.width || row >= frame.height) return false;
  return frame.components === 3 || frame.data[(row * frame.width + column) * 4 + 3] === 255;
}

/**
 * Track opacity across frames in one byte per pixel, so frames can be read one
 * at a time. 0: opaque in all. k: only frame k (1-based) is not. 255: several.
 */
function createCoverage(width, height) {
  requireInteger(width, "Document width", 1, 300000);
  requireInteger(height, "Document height", 1, 300000);
  // gaps[k - 1] marks frame k's transparent pixels, one bit each, or is null.
  return { width, height, frames: 0, blocker: new Uint8Array(width * height), gaps: [] };
}

function addCoverage(coverage, frame) {
  checkFrame(frame);
  if (coverage.frames >= SEVERAL - 1) throw new RangeError("Too many frames.");
  const number = ++coverage.frames;
  const { width, height, blocker } = coverage;
  let bits = null;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (isOpaque(frame, x, y)) continue;
      blocker[i] = blocker[i] ? SEVERAL : number;
      if (!bits) bits = new Uint8Array(Math.ceil(blocker.length / 8));
      bits[i >> 3] |= 1 << (i & 7);
    }
  }
  coverage.gaps.push(bits);
  return number;
}

/** Frames (1-based) with transparent pixels inside the crop, and how many. */
function framesWithGaps(coverage, crop) {
  const result = [];
  coverage.gaps.forEach((bits, k) => {
    if (!bits) return;
    let count = 0;
    for (let y = crop.top; y < crop.top + crop.height; y++) {
      for (let i = y * coverage.width + crop.left, end = i + crop.width; i < end; i++) {
        count += (bits[i >> 3] >> (i & 7)) & 1;
      }
    }
    if (count) result.push({ frame: k + 1, count });
  });
  return result;
}

/** The crop whose long side is `long`, at the nearest whole-pixel aspect ratio. */
function cropSize(long, aspect) {
  const { width, height } = aspect;
  const major = Math.max(width, height);
  const short = Math.max(1, Math.floor((2 * long * Math.min(width, height) + major) / (2 * major)));
  return width >= height ? { width: long, height: short } : { width: short, height: long };
}

function largestLongSide(aspect, width, height) {
  let low = 0;
  let high = Math.max(width, height);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const size = cropSize(middle, aspect);
    if (size.width <= width && size.height <= height) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** Visit the top-left corner of every opaque placement, in reading order. */
function visitPlacements(coverage, size, ignoredFrame, visit) {
  const { width, height, blocker } = coverage;
  const depth = new Uint32Array(width); // Opaque pixels ending at this row.
  for (let y = 0, i = 0; y < height; y++) {
    let run = 0;
    for (let x = 0; x < width; x++, i++) {
      const open = blocker[i] === 0 || blocker[i] === ignoredFrame;
      depth[x] = open ? depth[x] + 1 : 0;
      run = depth[x] >= size.height ? run + 1 : 0;
      if (run >= size.width && visit(x - size.width + 1, y - size.height + 1)) return true;
    }
  }
  return false;
}

/**
 * Largest rectangle of the requested aspect that is opaque in every frame, or
 * null. Equal sizes prefer the canvas centre, then the topmost, then leftmost.
 * `ignoredFrame` answers "what if this frame were left out?".
 */
function suggestCrop(coverage, aspect, ignoredFrame = 0) {
  requireInteger(aspect.width, "Output width", 1, 300000);
  requireInteger(aspect.height, "Output height", 1, 300000);
  // Each size in the family contains the one before it, so bisection is exact.
  let low = 0;
  let high = largestLongSide(aspect, coverage.width, coverage.height);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (visitPlacements(coverage, cropSize(middle, aspect), ignoredFrame, () => true)) low = middle;
    else high = middle - 1;
  }
  if (!low) return null;

  const size = cropSize(low, aspect);
  let best = null;
  let bestDistance = Infinity;
  visitPlacements(coverage, size, ignoredFrame, (left, top) => {
    const dx = 2 * left + size.width - coverage.width;
    const dy = 2 * top + size.height - coverage.height;
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = { left, top, ...size };
    }
    return false;
  });
  return best;
}

/** Frames whose removal alone would allow a larger crop, best first. */
function limitingFrames(coverage, aspect) {
  const area = crop => crop ? crop.width * crop.height : 0;
  const current = area(suggestCrop(coverage, aspect));
  const result = [];
  for (let frame = 1; frame <= coverage.frames; frame++) {
    const crop = suggestCrop(coverage, aspect, frame);
    if (area(crop) > current) result.push({ frame, crop });
  }
  return result.sort((a, b) => area(b.crop) - area(a.crop) || a.frame - b.frame);
}

/** An opaque box of exactly this size, as close as possible to `near`, or null. */
function exactCrop(coverage, { width, height }, near) {
  const x = 2 * near.left + near.width - width;
  const y = 2 * near.top + near.height - height;
  let best = null;
  let bestDistance = Infinity;
  visitPlacements(coverage, { width, height }, 0, (left, top) => {
    const distance = (2 * left - x) ** 2 + (2 * top - y) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = { left, top, width, height };
    }
    return false;
  });
  return best;
}

/** Largest box of a new aspect that fits inside a hand-placed one, centred. */
function refitCrop(crop, aspect) {
  const size = cropSize(Math.max(1, largestLongSide(aspect, crop.width, crop.height)), aspect);
  return {
    left: crop.left + Math.floor((crop.width - size.width) / 2),
    top: crop.top + Math.floor((crop.height - size.height) / 2),
    ...size,
  };
}

function checkCrop(crop, width, height) {
  const { left, top } = crop;
  if (![left, top, crop.width, crop.height].every(Number.isInteger) ||
      crop.width < 1 || crop.height < 1 || left < 0 || top < 0 ||
      left + crop.width > width || top + crop.height > height) {
    throw new RangeError("The crop must be whole pixels inside the document.");
  }
}

/** Count pixels in the crop that are not fully opaque in this frame. */
function transparentPixels(frame, crop) {
  checkFrame(frame);
  let count = 0;
  let first = null;
  for (let y = crop.top; y < crop.top + crop.height; y++) {
    for (let x = crop.left; x < crop.left + crop.width; x++) {
      if (isOpaque(frame, x, y)) continue;
      if (!count++) first = { x, y };
    }
  }
  return { count, first };
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** Drag the box, stopping at the document edges. */
function moveCrop(crop, dx, dy, doc) {
  return {
    ...crop,
    left: clamp(Math.round(crop.left + dx), 0, doc.width - crop.width),
    top: clamp(Math.round(crop.top + dy), 0, doc.height - crop.height),
  };
}

/**
 * Drag one corner ("nw", "ne", "sw", "se") to x,y. The opposite corner stays
 * fixed and the aspect ratio is kept, within the document.
 */
function resizeCrop(crop, corner, x, y, aspect, doc) {
  const west = corner.includes("w");
  const north = corner.includes("n");
  const anchorX = west ? crop.left + crop.width : crop.left;
  const anchorY = north ? crop.top + crop.height : crop.top;
  const width = west ? anchorX - x : x - anchorX;
  const height = north ? anchorY - y : y - anchorY;
  const major = Math.max(aspect.width, aspect.height);
  const wanted = Math.round(Math.max(width * major / aspect.width, height * major / aspect.height));
  const limit = largestLongSide(
    aspect, west ? anchorX : doc.width - anchorX, north ? anchorY : doc.height - anchorY
  );
  const size = cropSize(clamp(wanted, 1, Math.max(1, limit)), aspect);
  return {
    left: west ? anchorX - size.width : anchorX,
    top: north ? anchorY - size.height : anchorY,
    ...size,
  };
}

module.exports = {
  createCoverage, addCoverage, cropSize, suggestCrop, limitingFrames,
  framesWithGaps, exactCrop, refitCrop, checkFrame, checkCrop, transparentPixels, moveCrop, resizeCrop,
};
