"use strict";

/**
 * Adapt the pure interleaved RGB frame to the byte order empirically required
 * by ImageBlob in Photoshop 27.11 on macOS. The host rendered correct colors
 * only when each pixel was supplied as [A, R, G, B], despite metadata declaring
 * RGBA. This is a host-specific calibration, not documented ARGB support.
 */
function toImageBlobFrame(frame) {
  if (!frame || !Number.isInteger(frame.width) || !Number.isInteger(frame.height) ||
      frame.width < 1 || frame.height < 1 || !frame.data ||
      frame.data.length !== frame.width * frame.height * 3) {
    throw new TypeError("Expected a packed RGB frame with matching dimensions.");
  }

  const data = new Uint8Array(frame.width * frame.height * 4);
  for (let src = 0, dst = 0; src < frame.data.length; src += 3, dst += 4) {
    data[dst] = 255;
    data[dst + 1] = frame.data[src];
    data[dst + 2] = frame.data[src + 1];
    data[dst + 3] = frame.data[src + 2];
  }
  return { width: frame.width, height: frame.height, data };
}

module.exports = { toImageBlobFrame };
