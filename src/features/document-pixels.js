"use strict";

// Photoshop may trim transparent margins and return bounds in pyramid-level
// coordinates. Restore that region to the shared preview grid before Sobel.
// The padding matches Photoshop’s white matte for RGB extraction.
function documentPixels(data, width, height, bounds, level, doc, target) {
  const levelScale = 2 ** level;
  const left = bounds.left * levelScale;
  const top = bounds.top * levelScale;
  const right = Math.min(doc.width, bounds.right * levelScale);
  const bottom = Math.min(doc.height, bounds.bottom * levelScale);
  if (width === target.width && height === target.height &&
      left === 0 && top === 0 && right === doc.width && bottom === doc.height) {
    return data;
  }

  const channels = 3;
  const pixels = new Uint8Array(target.width * target.height * channels).fill(255);
  const xIndices = new Int32Array(target.width);
  for (let x = 0; x < target.width; x++) {
    const docX = (x + 0.5) * doc.width / target.width;
    xIndices[x] = Math.floor((docX - left) * width / (right - left));
  }
  for (let y = 0; y < target.height; y++) {
    const docY = (y + 0.5) * doc.height / target.height;
    const sourceY = Math.floor((docY - top) * height / (bottom - top));
    if (sourceY < 0 || sourceY >= height) continue;
    for (let x = 0; x < target.width; x++) {
      const sourceX = xIndices[x];
      if (sourceX < 0 || sourceX >= width) continue;
      const from = (sourceY * width + sourceX) * channels;
      const to = (y * target.width + x) * channels;
      for (let c = 0; c < channels; c++) pixels[to + c] = data[from + c];
    }
  }
  return pixels;
}

module.exports = { documentPixels };
