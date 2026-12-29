"use strict";

// Catmull-Rom: passes through the original samples, so 100% copies exactly.
function catmullRom(distance) {
  const x = Math.abs(distance);
  if (x < 1) return (1.5 * x - 2.5) * x * x + 1;
  if (x < 2) return ((-0.5 * x + 2.5) * x - 4) * x + 2;
  return 0;
}

/**
 * Source samples and weights for each output pixel. Pixel centres map to pixel
 * centres. When shrinking, the kernel widens to cover every source pixel it
 * replaces, which limits moiré. Samples past the crop repeat its edge pixel.
 */
function axisWeights(sourceLength, outputLength) {
  const scale = sourceLength / outputLength;
  const stretch = Math.max(1, scale);
  const axis = new Array(outputLength);
  for (let u = 0; u < outputLength; u++) {
    const centre = (u + 0.5) * scale - 0.5;
    const first = Math.ceil(centre - 2 * stretch);
    const last = Math.floor(centre + 2 * stretch);
    const start = Math.min(sourceLength - 1, Math.max(0, first));
    const end = Math.min(sourceLength - 1, Math.max(0, last));
    const weights = new Float64Array(end - start + 1);
    let total = 0;
    for (let i = first; i <= last; i++) {
      const weight = catmullRom((i - centre) / stretch);
      weights[Math.min(end, Math.max(start, i)) - start] += weight;
      total += weight;
    }
    for (let i = 0; i < weights.length; i++) weights[i] /= total;
    axis[u] = { start, weights };
  }
  return axis;
}

/**
 * Resize a frame's crop and write only the selected pixels into the RGB output.
 * `columns` and `rows` list the output coordinates to write, so interlacing
 * uses exactly the pixels a full resize would produce, without storing it.
 */
function resampleInto(output, outputSize, frame, crop, columns, rows) {
  const { data, components } = frame;
  const xAxis = axisWeights(crop.width, outputSize.width);
  const yAxis = axisWeights(crop.height, outputSize.height);
  const span = columns.length * 3;
  const cached = new Map(); // Horizontally resized source rows still in use.
  const spare = [];

  function sourceRow(row) {
    let line = cached.get(row);
    if (line) return line;
    line = spare.pop() || new Float64Array(span);
    const origin = ((row + crop.top - frame.top) * frame.width + crop.left - frame.left) * components;
    for (let c = 0, to = 0; c < columns.length; c++) {
      const { start, weights } = xAxis[columns[c]];
      let r = 0, g = 0, b = 0;
      for (let i = 0, from = origin + start * components; i < weights.length; i++, from += components) {
        const weight = weights[i];
        r += data[from] * weight;
        g += data[from + 1] * weight;
        b += data[from + 2] * weight;
      }
      line[to++] = r; line[to++] = g; line[to++] = b;
    }
    cached.set(row, line);
    return line;
  }

  const sum = new Float64Array(span);
  for (const y of rows) {
    const { start, weights } = yAxis[y];
    for (const [row, line] of cached) {
      if (row < start) { cached.delete(row); spare.push(line); }
    }
    sum.fill(0);
    for (let i = 0; i < weights.length; i++) {
      const weight = weights[i];
      if (weight === 0) continue;
      const line = sourceRow(start + i);
      for (let j = 0; j < span; j++) sum[j] += line[j] * weight;
    }
    const target = y * outputSize.width * 3;
    for (let c = 0, from = 0; c < columns.length; c++) {
      const to = target + columns[c] * 3;
      for (let k = 0; k < 3; k++) {
        const value = Math.floor(sum[from++] + 0.5);
        output[to + k] = value < 0 ? 0 : value > 255 ? 255 : value;
      }
    }
  }
}

module.exports = { axisWeights, resampleInto };
