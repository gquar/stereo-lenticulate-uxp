// src/features/edges.js
// Computes a Sobel-gradient edge map from raw RGB pixel data.
//
// Pipeline:
//   rawData (Uint8Array, RGB or RGBA)
//     → grayscale (Float32Array)
//     → Sobel gradient magnitude (Float32Array)
//     → threshold (keep top topPercent) → Uint8Array (0 or 255)

"use strict";

/**
 * Compute a Sobel edge map.
 *
 * rawData     - Uint8Array from Photoshop imaging.getPixels (RGB or RGBA)
 * width       - pixel width of rawData
 * height      - pixel height of rawData
 * topPercent  - fraction of strongest-magnitude pixels to mark as edges
 *               (default 0.05 = top 5%)
 *
 * Returns: Uint8Array of length width*height, where 255 = edge, 0 = non-edge.
 */
function computeEdges(rawData, width, height, topPercent) {
  topPercent = (topPercent === undefined) ? 0.05 : topPercent;

  // Determine channel count: should be 3 (RGB) or 4 (RGBA).
  const numChannels = Math.round(rawData.length / (width * height));
  if (numChannels < 3) {
    console.warn("[EDGES] Unexpected channel count:", numChannels, "— defaulting to 3.");
  }

  // ------------------------------------------------------------------
  // Step 1: RGB → grayscale (luminance weights)
  // ------------------------------------------------------------------
  const gray = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const base = i * numChannels;
    gray[i] =
      0.299 * rawData[base    ] +
      0.587 * rawData[base + 1] +
      0.114 * rawData[base + 2];
  }

  // ------------------------------------------------------------------
  // Step 2: Sobel gradient magnitude
  // Border pixels are left at 0 (no edge on the 1-pixel border).
  // ------------------------------------------------------------------
  const mag = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const tl = gray[(y - 1) * width + (x - 1)];
      const tc = gray[(y - 1) * width +  x     ];
      const tr = gray[(y - 1) * width + (x + 1)];
      const ml = gray[ y      * width + (x - 1)];
      const mr = gray[ y      * width + (x + 1)];
      const bl = gray[(y + 1) * width + (x - 1)];
      const bc = gray[(y + 1) * width +  x     ];
      const br = gray[(y + 1) * width + (x + 1)];

      // Horizontal kernel: right minus left, weighted centre
      const gx = -tl - 2 * ml - bl + tr + 2 * mr + br;
      // Vertical kernel: bottom minus top, weighted centre
      const gy =  tl + 2 * tc + tr - bl - 2 * bc - br;

      mag[y * width + x] = Math.sqrt(gx * gx + gy * gy);
    }
  }

  // ------------------------------------------------------------------
  // Step 3: Threshold — keep the top topPercent of pixels by magnitude.
  // We sort a copy of mag to find the threshold value efficiently.
  // ------------------------------------------------------------------
  const sorted = mag.slice().sort();
  const threshIdx = Math.max(0, Math.floor(sorted.length * (1 - topPercent)));
  const rawThreshold = sorted[threshIdx];

  // If the whole image is nearly flat (all magnitudes < 1) there are no real
  // edges — return empty map rather than marking everything.
  const MIN_THRESHOLD = 1.0;
  const threshold = Math.max(rawThreshold, MIN_THRESHOLD);

  // ------------------------------------------------------------------
  // Step 4: Build binary edge map (255 = edge)
  // ------------------------------------------------------------------
  const edges = new Uint8Array(width * height);
  let edgeCount = 0;
  for (let i = 0; i < mag.length; i++) {
    if (mag[i] >= threshold) {
      edges[i] = 255;
      edgeCount++;
    }
  }

  console.log(
    `[EDGES] ${width}x${height}, channels=${numChannels}, ` +
    `threshold=${threshold.toFixed(1)}, ` +
    `edges=${edgeCount} (${(100 * edgeCount / mag.length).toFixed(1)}%)`
  );

  return edges;
}

module.exports = { computeEdges };
