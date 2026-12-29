"use strict";

// Small on-screen versions of the source frames. Print pixels never come from
// here. Shading is drawn into the image because layered transparency was
// unreliable in the Photoshop panel.
const HANDLE = 4;

/** Average a frame down to a preview, with a checkerboard where it is clear. */
function buildPreview(frame, doc, maxSide = 640) {
  const scale = Math.min(1, maxSide / Math.max(doc.width, doc.height));
  const width = Math.max(1, Math.round(doc.width * scale));
  const height = Math.max(1, Math.round(doc.height * scale));
  const data = new Uint8Array(width * height * 3);
  const gap = new Uint8Array(width * height); // Any source pixel not opaque.
  const { components: n } = frame;
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * doc.height / height);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * doc.height / height));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * doc.width / width);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * doc.width / width));
      let r = 0, g = 0, b = 0, alpha = 0;
      for (let sy = y0 - frame.top; sy < y1 - frame.top; sy++) {
        if (sy < 0 || sy >= frame.height) continue;
        for (let sx = x0 - frame.left; sx < x1 - frame.left; sx++) {
          if (sx < 0 || sx >= frame.width) continue;
          const i = (sy * frame.width + sx) * n;
          const a = n === 4 ? frame.data[i + 3] : 255;
          r += frame.data[i] * a; g += frame.data[i + 1] * a; b += frame.data[i + 2] * a;
          alpha += a;
        }
      }
      const full = (y1 - y0) * (x1 - x0) * 255;
      const back = (((x >> 3) + (y >> 3)) & 1 ? 150 : 105) * (full - alpha);
      const to = y * width + x;
      data[to * 3] = Math.round((r + back) / full);
      data[to * 3 + 1] = Math.round((g + back) / full);
      data[to * 3 + 2] = Math.round((b + back) / full);
      gap[to] = alpha < full ? 1 : 0;
    }
  }
  return { width, height, data, gap };
}

/** The crop's edges in preview pixels. */
function cropOnPreview(preview, crop, doc) {
  return {
    left: Math.round(crop.left * preview.width / doc.width),
    top: Math.round(crop.top * preview.height / doc.height),
    right: Math.round((crop.left + crop.width) * preview.width / doc.width),
    bottom: Math.round((crop.top + crop.height) * preview.height / doc.height),
  };
}

/** Dim what is cut off, tint clear pixels inside the crop, and draw the box. */
function drawCrop(preview, crop, doc) {
  const { width, height, gap } = preview;
  const data = preview.data.slice();
  if (!crop) return { width, height, data };
  const box = cropOnPreview(preview, crop, doc);
  for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
    const i = p * 3;
    if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) {
      for (let c = 0; c < 3; c++) data[i + c] = data[i + c] * 0.3;
    } else if (gap[p]) {
      data[i] = 255; data[i + 1] *= 0.35; data[i + 2] = 180;
    }
  }
  const fill = (left, top, right, bottom, value) => {
    for (let y = Math.max(0, top); y < Math.min(height, bottom); y++) {
      data.fill(value, (y * width + Math.max(0, left)) * 3, (y * width + Math.min(width, right)) * 3);
    }
  };
  const { left, top, right, bottom } = box;
  fill(left, top, right, top + 1, 255);
  fill(left, bottom - 1, right, bottom, 255);
  fill(left, top, left + 1, bottom, 255);
  fill(right - 1, top, right, bottom, 255);
  for (const x of [left, right]) for (const y of [top, bottom]) {
    fill(x - HANDLE - 1, y - HANDLE - 1, x + HANDLE + 1, y + HANDLE + 1, 20);
    fill(x - HANDLE, y - HANDLE, x + HANDLE, y + HANDLE, 255);
  }
  return { width, height, data };
}

/**
 * Weights for resampling a line of `count` samples to `length` pixels: a tent
 * that interpolates when enlarging and averages when reducing. `place` turns a
 * pixel edge into sample units.
 */
function blend(length, count, place) {
  return Array.from({ length }, (_, i) => {
    const centre = place(i + 0.5) - 0.5;
    const reach = Math.max(1, place(i + 1) - place(i));
    const parts = new Map();
    let total = 0;
    for (let k = Math.ceil(centre - reach); k <= centre + reach; k++) {
      const weight = 1 - Math.abs(k - centre) / reach;
      if (weight <= 0) continue;
      const at = Math.min(count - 1, Math.max(0, k));
      parts.set(at, (parts.get(at) || 0) + weight);
      total += weight;
    }
    return [...parts].map(([at, weight]) => ({ at, weight: weight / total }));
  });
}

/** Resize a small RGB image to the exact size it will be shown at. */
function resizeImage(image, size) {
  if (image.width === size.width && image.height === size.height) return image;
  const across = blend(size.width, image.width, x => x * image.width / size.width);
  const down = blend(size.height, image.height, y => y * image.height / size.height);
  const data = new Uint8Array(size.width * size.height * 3);
  const row = new Float32Array(image.width * 3);
  for (let y = 0, to = 0; y < size.height; y++) {
    row.fill(0);
    for (const { at, weight } of down[y]) {
      for (let i = 0, j = at * image.width * 3; i < row.length; i++, j++) row[i] += image.data[j] * weight;
    }
    for (let x = 0; x < size.width; x++) for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (const { at, weight } of across[x]) sum += row[at * 3 + c] * weight;
      data[to++] = Math.round(sum);
    }
  }
  return { ...size, data };
}

module.exports = { buildPreview, cropOnPreview, drawCrop, blend, resizeImage };
