// src/preview/draw.js
// Builds opaque RGB frames from two edge maps (bottom + top pair).
// Canvas renderers remain available for diagnostics and comparisons.
//
// Rendering uses ctx.fillRect() rather than ctx.putImageData(), because
// putImageData has known reliability issues in some UXP environments.
//
// Color scheme (white background):
//   Background          →  white       #ffffff
//   Bottom layer edges  →  blue        rgb(  0, 100, 200)  (reference / fixed)
//   Top    layer edges  →  red         rgb(210,  50,   0)  (moving / to align)
//   Overlap (both)      →  near-black  rgb( 40,  40,  40)  (good alignment indicator)
//
// Transform coordinate space:
//   tx, ty  in edge-map pixels (~512 px longest side).
//   sx, sy  scale factors (1.0 = no change), applied around the image centre.

"use strict";

// Per-frame draw logging is off by default: console output during slider
// drags is measurable overhead. Flip to true when debugging the renderer.
const DEBUG_DRAW_LOGS = false;

// Throttle for per-frame [DRAW] logging (see drawPair).
let _lastDrawLogTime = 0;

// Blank-frame diagnostics: counted always, logged at most once per second.
let _blankFrameCount = 0;
let _lastBlankLogTime = 0;

// Reusable classification buffer (avoids a new Uint8Array allocation per frame).
let _scratch = { cw: 0, ch: 0, buf: null };

// Cached classification of the static bottom/reference layer. The bottom
// layer never moves during slider drags, so its class map is computed once
// per (entry, canvas size) and memcpy'd into the scratch buffer each frame.
let _bottomCache = { entry: null, cw: 0, ch: 0, cls: null };

/**
 * Draw one pair onto the canvas.
 *
 * canvas        – <canvas> element (.width/.height must already be set by caller)
 * bottomEntry   – { w, h, edges: Uint8Array } or null
 * topEntry      – { w, h, edges: Uint8Array } or null
 * topTransform  – { tx, ty, sx, sy } in edge-map coords, or null/undefined
 */
function drawPair(canvas, bottomEntry, topEntry, topTransform) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) { console.error("[DRAW] getContext('2d') returned null"); return; }

  const cw = canvas.width;
  const ch = canvas.height;

  // Keep this diagnostic canvas opaque. Cleared sibling canvases failed to
  // reveal the stationary reference in the tested Photoshop host.
  if (typeof ctx.setTransform === "function") {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  if (!bottomEntry && !topEntry) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, cw, ch);
    // Placeholder — no data loaded yet. The opaque white fill above is the
    // placeholder itself; canvas text is optional because ctx.fillText is
    // unsupported in some UXP builds (messages belong in #statusText instead).
    if (typeof ctx.fillText === "function") {
      ctx.fillStyle = "#aaa";
      ctx.font = "13px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("Load layers to see preview", cw / 2, ch / 2);
    }
    console.log("[DRAW] No entries — opaque placeholder drawn.");
    return { status: "placeholder", runsDrawn: 1, pixelsDrawn: cw * ch };
  }

  const pixelClass = _preparePairClassification(
    bottomEntry, topEntry, topTransform, cw, ch
  );

  // Diagnostic: count pixels per class. Debug-only AND throttled — the
  // counting loop and console.log are pure overhead during slider drags.
  if (DEBUG_DRAW_LOGS) {
    const now = Date.now();
    if (now - _lastDrawLogTime > 1000) {
      _lastDrawLogTime = now;
      let blueCt = 0, redCt = 0, darkCt = 0;
      for (let i = 0; i < pixelClass.length; i++) {
        if      (pixelClass[i] === 1) blueCt++;
        else if (pixelClass[i] === 2) redCt++;
        else if (pixelClass[i] === 3) darkCt++;
      }
      console.log(
        `[DRAW] canvas=${cw}×${ch}  blue(bottom)=${blueCt}  red(top)=${redCt}  overlap=${darkCt}`
      );
    }
  }

  // Classification is done — only NOW touch the visible canvas, so the gap
  // between the background fill and the edge paint is as small as possible
  // (a long gap is a white-flash window if UXP presents mid-frame).
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, cw, ch);

  // Draw all classes in a single scan using horizontal-run fillRects.
  const drawStats = _drawClassRuns(ctx, pixelClass, cw, ch);

  // Targeted blank-frame diagnostic: entries exist but nothing was painted
  // (e.g. every point clipped off-canvas). Throttled, never per-frame.
  if (drawStats.runsDrawn === 0) {
    _blankFrameCount++;
    const now = Date.now();
    if (now - _lastBlankLogTime > 1000) {
      _lastBlankLogTime = now;
      console.warn(
        `[DRAW] No edge runs: entries present but 0 runs drawn ` +
        `(count=${_blankFrameCount}, transform=${JSON.stringify(topTransform)})`
      );
    }
  }
  return { status: drawStats.runsDrawn ? "drawn" : "no-painted-runs", ...drawStats };
}

/**
 * Build a complete opaque RGB frame using the same classification path as
 * drawPair. The returned data always owns its storage and is safe to retain
 * across subsequent draws.
 */
function buildPairFrame(bottomEntry, topEntry, transform, width, height) {
  const fallback = bottomEntry || topEntry;
  const cw = _frameDimension(width, fallback && fallback.w, 300);
  const ch = _frameDimension(height, fallback && fallback.h, 200);
  const pixelClass = _preparePairClassification(
    bottomEntry, topEntry, transform, cw, ch
  );
  const data = new Uint8Array(cw * ch * 3);
  const counts = { bottomOnly: 0, topOnly: 0, overlap: 0 };
  let runsDrawn = 0;
  let pixelsDrawn = 0;
  let previousClass = 0;

  for (let i = 0; i < pixelClass.length; i++) {
    if (i % cw === 0) previousClass = 0;
    const cls = pixelClass[i];
    if (cls !== previousClass && cls !== 0) runsDrawn++;
    if (cls === 0) {
      previousClass = 0;
      data[i * 3] = 255;
      data[i * 3 + 1] = 255;
      data[i * 3 + 2] = 255;
      continue;
    }

    const offset = i * 3;
    if (cls === 1) {
      counts.bottomOnly++;
      data[offset] = 0;
      data[offset + 1] = 100;
      data[offset + 2] = 200;
    } else if (cls === 2) {
      counts.topOnly++;
      data[offset] = 210;
      data[offset + 1] = 50;
      data[offset + 2] = 0;
    } else {
      counts.overlap++;
      data[offset] = 40;
      data[offset + 1] = 40;
      data[offset + 2] = 40;
    }
    pixelsDrawn++;
    previousClass = cls;
  }

  return {
    width: cw,
    height: ch,
    data,
    stats: {
      status: pixelsDrawn ? "drawn" : (!bottomEntry && !topEntry ? "placeholder" : "no-painted-runs"),
      ...counts,
      runsDrawn,
      pixelsDrawn,
    },
  };
}

function _frameDimension(requested, entryDimension, fallback) {
  const value = requested == null ? (entryDimension || fallback) : requested;
  return Number.isFinite(value) && value > 0 ? Math.max(1, Math.floor(value)) : fallback;
}

/** Shared classification path for canvas drawing and pure RGB frame output. */
function _preparePairClassification(bottomEntry, topEntry, transform, cw, ch) {
  // 0 = background, 1 = bottom, 2 = top, 3 = overlap. Reuse the
  // classification scratch buffer while keeping the cached bottom map intact.
  if (_scratch.cw !== cw || _scratch.ch !== ch || !_scratch.buf) {
    _scratch = { cw, ch, buf: new Uint8Array(cw * ch) };
  }
  const pixelClass = _scratch.buf;
  if (bottomEntry) pixelClass.set(_getBottomClassMap(bottomEntry, cw, ch));
  else pixelClass.fill(0);
  if (topEntry) _classifyEdges(pixelClass, cw, ch, topEntry, 2, transform);
  return pixelClass;
}

/** Draw the stationary reference onto an opaque base canvas. */
function drawReference(canvas, bottomEntry) {
  if (!canvas) return { status: "canvas-missing" };
  const ctx = canvas.getContext("2d");
  if (!ctx) return { status: "context-missing" };
  const cw = canvas.width;
  const ch = canvas.height;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, cw, ch);
  if (!bottomEntry) return { status: "placeholder", pixelsDrawn: cw * ch };

  const baseClass = _getBottomClassMap(bottomEntry, cw, ch);
  const stats = _drawClassRuns(ctx, baseClass, cw, ch, [1]);
  return { status: "drawn", ...stats };
}

/** Experimental overlay renderer. Cleared regions failed sibling compositing
 * in the tested Photoshop host; production uses complete RGB image frames. */
function drawMoving(canvas, bottomEntry, topEntry, topTransform) {
  if (!canvas) return { status: "canvas-missing" };
  const ctx = canvas.getContext("2d");
  if (!ctx) return { status: "context-missing" };
  if (typeof ctx.clearRect !== "function") {
    return { status: "clear-rect-unavailable" };
  }
  const cw = canvas.width;
  const ch = canvas.height;
  ctx.clearRect(0, 0, cw, ch);
  if (!topEntry) return { status: "cleared", runsDrawn: 0, pixelsDrawn: 0 };

  if (_scratch.cw !== cw || _scratch.ch !== ch || !_scratch.buf) {
    _scratch = { cw, ch, buf: new Uint8Array(cw * ch) };
  }
  const pixelClass = _scratch.buf;
  if (bottomEntry) pixelClass.set(_getBottomClassMap(bottomEntry, cw, ch));
  else pixelClass.fill(0);
  _classifyEdges(pixelClass, cw, ch, topEntry, 2, topTransform);
  const stats = _drawClassRuns(ctx, pixelClass, cw, ch, [2, 3]);
  return { status: "drawn", ...stats };
}

function drawEmptyPreview(referenceCanvas, movingCanvas) {
  drawReference(referenceCanvas, null);
  // The front surface must be opaque even at startup/reset. A transparent
  // front canvas obscures the white sibling in the tested Photoshop host.
  drawReference(movingCanvas, null);
}

/** Host-only benchmark of fillRect runs versus ImageData for the moving overlay. */
function benchmarkMovingLayer(canvas, bottomEntry, topEntry, transform, iterations) {
  if (!canvas || !bottomEntry || !topEntry) return { status: "missing-input" };
  const ctx = canvas.getContext("2d");
  if (!ctx) return { status: "context-missing" };
  if (typeof ctx.clearRect !== "function") return { status: "clear-rect-unavailable" };

  const cw = canvas.width;
  const ch = canvas.height;
  const pixelClass = new Uint8Array(cw * ch);
  pixelClass.set(_getBottomClassMap(bottomEntry, cw, ch));
  _classifyEdges(pixelClass, cw, ch, topEntry, 2, transform);
  const count = Math.max(1, iterations || 5);
  const imageDataAvailable =
    typeof ctx.createImageData === "function" && typeof ctx.putImageData === "function";
  let imageData = null;
  let data = null;
  if (imageDataAvailable) {
    imageData = ctx.createImageData(cw, ch);
    data = imageData.data;
  }

  const paintRuns = () => {
    ctx.clearRect(0, 0, cw, ch);
    _drawClassRuns(ctx, pixelClass, cw, ch, [2, 3]);
  };
  const paintPixels = () => {
    data.fill(0);
    for (let p = 0; p < pixelClass.length; p++) {
      const cls = pixelClass[p];
      if (cls !== 2 && cls !== 3) continue;
      const offset = p * 4;
      data[offset] = cls === 2 ? 210 : 40;
      data[offset + 1] = cls === 2 ? 50 : 40;
      data[offset + 2] = 0;
      data[offset + 3] = 255;
    }
    ctx.putImageData(imageData, 0, 0);
  };

  if (imageDataAvailable) {
    paintRuns();
    paintPixels();
  }

  const fillRectTimes = [];
  for (let i = 0; i < count; i++) {
    let start = _now();
    paintRuns();
    fillRectTimes.push(_now() - start);
  }

  const fillRectAverageMs = _average(fillRectTimes);
  if (!imageDataAvailable) {
    return {
      status: "image-data-unavailable",
      fillRectAverageMs,
      createImageData: typeof ctx.createImageData,
      putImageData: typeof ctx.putImageData,
    };
  }

  const imageDataTimes = [];
  for (let i = 0; i < count; i++) {
    const start = _now();
    paintPixels();
    imageDataTimes.push(_now() - start);
  }
  return {
    status: "benchmarked",
    iterations: count,
    pixels: cw * ch,
    fillRectAverageMs,
    putImageDataAverageMs: _average(imageDataTimes),
  };
}

function _now() {
  return (typeof performance !== "undefined" && typeof performance.now === "function")
    ? performance.now()
    : Date.now();
}

function _average(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * Return the cached class map (bottom edges marked as class 1) for the static
 * reference layer, rebuilding only when the entry or canvas size changes.
 */
function _getBottomClassMap(bottomEntry, cw, ch) {
  if (_bottomCache.entry === bottomEntry &&
      _bottomCache.cw === cw && _bottomCache.ch === ch) {
    return _bottomCache.cls;
  }
  const cls = new Uint8Array(cw * ch);
  _classifyEdges(cls, cw, ch, bottomEntry, 1, null);
  _bottomCache = { entry: bottomEntry, cw, ch, cls };
  console.log(`[DRAW] rebuilt static bottom-layer class map (${cw}×${ch})`);
  return cls;
}

function drawPreviewSmokeTest(canvas) {
  console.log("[SMOKE] previewCanvas found:", !!canvas);
  if (!canvas) return false;

  const ctx = canvas.getContext("2d");
  console.log("[SMOKE] 2D context created:", !!ctx);
  if (!ctx) return false;

  const cw = canvas.width;
  const ch = canvas.height;
  console.log(`[SMOKE] previewCanvas size: ${cw}x${ch}`);
  if (canvas.style) {
    canvas.style.width = `${cw}px`;
    canvas.style.height = `${ch}px`;
  }
  if (canvas.getBoundingClientRect) {
    const rect = canvas.getBoundingClientRect();
    console.log(`[SMOKE] previewCanvas layout: ${rect.width}x${rect.height}`);
  }
  if (cw <= 0 || ch <= 0) {
    console.error("[SMOKE] previewCanvas has zero width or height.");
    return false;
  }

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, cw, ch);

  ctx.fillStyle = "rgb(0, 100, 200)";
  ctx.fillRect(12, 12, 72, 44);
  ctx.fillStyle = "rgb(210, 50, 0)";
  ctx.fillRect(92, 12, 72, 44);
  ctx.fillStyle = "rgb(40, 40, 40)";
  ctx.fillRect(172, 12, 72, 44);

  if (
    typeof ctx.beginPath === "function" &&
    typeof ctx.moveTo === "function" &&
    typeof ctx.lineTo === "function" &&
    typeof ctx.stroke === "function"
  ) {
    ctx.strokeStyle = "rgb(0, 0, 0)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(12, ch - 16);
    ctx.lineTo(cw - 12, 72);
    ctx.stroke();
  }

  if (typeof ctx.fillText === "function") {
    ctx.fillStyle = "#111111";
    ctx.font = "18px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("Canvas OK", cw / 2, ch / 2);
  }

  console.log("[SMOKE] preview canvas smoke test draw complete.");
  return true;
}

function runFakeEdgePreviewDiagnostic(canvas) {
  console.log("[FAKE_EDGE] previewCanvas found:", !!canvas);
  if (!canvas) return false;

  const w = 300;
  const h = 200;
  canvas.width = w;
  canvas.height = h;
  if (canvas.style) {
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
  }

  const bottomEdges = new Uint8Array(w * h);
  const topEdges = new Uint8Array(w * h);

  _drawVerticalEdge(bottomEdges, w, h, 80);
  _drawDiagonalEdge(bottomEdges, w, h, false);
  _drawRectEdge(bottomEdges, w, h, 42, 38, 116, 82);

  _drawHorizontalEdge(topEdges, w, h, 100);
  _drawDiagonalEdge(topEdges, w, h, true);
  _drawRectEdge(topEdges, w, h, 72, 64, 146, 108);

  const bottomEntry = { w, h, edges: bottomEdges };
  const topEntry = { w, h, edges: topEdges };
  const transform = { tx: 0, ty: 0, sx: 1, sy: 1 };
  const bottomCount = _countEdges(bottomEdges);
  const topCount = _countEdges(topEdges);

  console.log(`[FAKE_EDGE] dimensions: ${w}x${h}`);
  console.log(`[FAKE_EDGE] bottom edge count: ${bottomCount}`);
  console.log(`[FAKE_EDGE] top edge count: ${topCount}`);

  try {
    drawPair(canvas, bottomEntry, topEntry, transform);
    console.log("[FAKE_EDGE] drawPair completed.");
    return true;
  } catch (err) {
    console.error("[FAKE_EDGE] drawPair failed:", err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function _setEdge(edges, w, h, x, y) {
  if (x < 0 || x >= w || y < 0 || y >= h) return;
  edges[y * w + x] = 255;
}

function _drawVerticalEdge(edges, w, h, x) {
  for (let y = 18; y < h - 18; y++) {
    _setEdge(edges, w, h, x, y);
  }
}

function _drawHorizontalEdge(edges, w, h, y) {
  for (let x = 18; x < w - 18; x++) {
    _setEdge(edges, w, h, x, y);
  }
}

function _drawDiagonalEdge(edges, w, h, reverse) {
  for (let y = 0; y < h; y++) {
    const x = Math.round((y / (h - 1)) * (w - 1));
    _setEdge(edges, w, h, reverse ? w - 1 - x : x, y);
  }
}

function _drawRectEdge(edges, w, h, x0, y0, x1, y1) {
  for (let x = x0; x <= x1; x++) {
    _setEdge(edges, w, h, x, y0);
    _setEdge(edges, w, h, x, y1);
  }
  for (let y = y0; y <= y1; y++) {
    _setEdge(edges, w, h, x0, y);
    _setEdge(edges, w, h, x1, y);
  }
}

function _countEdges(edges) {
  let count = 0;
  for (let i = 0; i < edges.length; i++) {
    if (edges[i]) count++;
  }
  return count;
}

/**
 * Return a cached flat list of edge-pixel indices for an entry.
 * Built once per entry (lazily, memoised on the entry object) so transform
 * redraws iterate only actual edge points instead of rescanning the full
 * w×h mask every frame.
 */
function _getEdgePoints(entry) {
  if (entry.points) return entry.points;
  const edges = entry.edges;
  let n = 0;
  for (let i = 0; i < edges.length; i++) if (edges[i]) n++;
  const points = new Int32Array(n);
  let j = 0;
  for (let i = 0; i < edges.length; i++) if (edges[i]) points[j++] = i;
  entry.points = points;
  console.log(`[DRAW] cached ${n} edge point(s) for ${entry.w}×${entry.h} map`);
  return points;
}

/**
 * Mark edge pixels from one layer into pixelClass[].
 *
 * pixelClass – Uint8Array, length cw*ch, 0 = unset
 * myClass    – 1 (bottom) or 2 (top)
 * transform  – { tx, ty, sx, sy } or null
 *
 * Iterates the entry's cached edge-point list (not the full mask). Forward
 * mapping leaves gaps when scaling up, so each transformed point is stamped
 * as a small stampW×stampH block sized from the scale factors (clamped to 3)
 * to keep lines visually continuous.
 *
 * Overlap rule: if a pixel is already set to the OTHER class, it becomes 3.
 */
function _classifyEdges(pixelClass, cw, ch, entry, myClass, transform) {
  const { w, h } = entry;
  const points = _getEdgePoints(entry);

  // Scale: edge-map coords → canvas pixel coords (usually 1:1)
  const scaleX = cw / w;
  const scaleY = ch / h;

  let tx = (transform && transform.tx != null) ? transform.tx : 0;
  let ty = (transform && transform.ty != null) ? transform.ty : 0;
  let sx = (transform && transform.sx != null) ? transform.sx : 1;
  let sy = (transform && transform.sy != null) ? transform.sy : 1;

  // Defensive: never let a bad transform blank the layer.
  if (!Number.isFinite(tx)) tx = 0;
  if (!Number.isFinite(ty)) ty = 0;
  if (!Number.isFinite(sx) || sx <= 0) sx = 1;
  if (!Number.isFinite(sy) || sy <= 0) sy = 1;

  const hasTransform = (tx !== 0 || ty !== 0 || sx !== 1 || sy !== 1);
  const halfW = w / 2;
  const halfH = h / 2;

  // Stamp size: when the effective scale exceeds 1, neighbouring source
  // pixels map >1px apart, so grow the drawn point to fill the gap.
  // Clamped to 3px so edges never become blobs.
  const stampW = Math.max(1, Math.min(3, Math.ceil(sx * scaleX)));
  const stampH = Math.max(1, Math.min(3, Math.ceil(sy * scaleY)));

  for (let p = 0; p < points.length; p++) {
    const idx0 = points[p];
    const ex = idx0 % w;
    const ey = (idx0 - ex) / w;

    let px, py;
    if (hasTransform) {
      // Shift to centre, apply scale + translate, shift back.
      const srcX = (ex - halfW) * sx + tx + halfW;
      const srcY = (ey - halfH) * sy + ty + halfH;
      px = Math.round(srcX * scaleX);
      py = Math.round(srcY * scaleY);
    } else {
      px = Math.round(ex * scaleX);
      py = Math.round(ey * scaleY);
    }

    // Stamp a stampW×stampH block at (px, py), clipped to the canvas.
    for (let dy = 0; dy < stampH; dy++) {
      const yy = py + dy;
      if (yy < 0 || yy >= ch) continue;
      const rowBase = yy * cw;
      for (let dx = 0; dx < stampW; dx++) {
        const xx = px + dx;
        if (xx < 0 || xx >= cw) continue;

        const idx = rowBase + xx;
        const existing = pixelClass[idx];
        if (existing === 0) {
          pixelClass[idx] = myClass;       // first writer
        } else if (existing !== myClass && existing !== 3) {
          pixelClass[idx] = 3;             // two different layers → overlap
        }
      }
    }
  }
}

const _CLASS_STYLES = {
  1: "rgb(0,100,200)", // blue  — bottom
  2: "rgb(210,50,0)",  // red   — top
  3: "rgb(40,40,40)",  // dark  — overlap
};

/**
 * Paint every non-zero class in ONE scan of the class map, emitting a
 * fillRect per horizontal run of same-class pixels. (The previous version
 * scanned the full map once per class — three scans per frame.)
 * fillRect + fillStyle are the only canvas APIs used: both proven in UXP.
 * Returns the number of runs (fillRect calls) issued.
 */
function _drawClassRuns(ctx, pixelClass, cw, ch, includedClasses) {
  let currentStyle = null;
  const counts = { bottomOnly: 0, topOnly: 0, overlap: 0 };
  let runsDrawn = 0;
  let pixelsDrawn = 0;
  for (let y = 0; y < ch; y++) {
    const rowBase = y * cw;
    let x = 0;
    while (x < cw) {
      const c = pixelClass[rowBase + x];
      if (c === 0 || (includedClasses && !includedClasses.includes(c))) { x++; continue; }
      let end = x + 1;
      while (end < cw && pixelClass[rowBase + end] === c) end++;
      if (c === 1) counts.bottomOnly += end - x;
      else if (c === 2) counts.topOnly += end - x;
      else if (c === 3) counts.overlap += end - x;
      const style = _CLASS_STYLES[c];
      if (style !== currentStyle) {
        ctx.fillStyle = style;
        currentStyle = style;
      }
      ctx.fillRect(x, y, end - x, 1);
      runsDrawn++;
      pixelsDrawn += end - x;
      x = end;
    }
  }
  return { ...counts, runsDrawn, pixelsDrawn };
}

module.exports = {
  drawPair,
  buildPairFrame,
  drawReference,
  drawMoving,
  drawEmptyPreview,
  benchmarkMovingLayer,
  drawPreviewSmokeTest,
  runFakeEdgePreviewDiagnostic,
};
