// src/preview/draw.js
// Renders two edge maps (bottom + top pair) onto a canvas element.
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

  // Always start with an opaque white fill.
  // NEVER use clearRect — it sets alpha=0, making the canvas a transparent
  // "hole" that shows the Photoshop document behind the plugin window.
  if (typeof ctx.setTransform === "function") {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, cw, ch);

  if (!bottomEntry && !topEntry) {
    // Placeholder — no data loaded yet.
    ctx.fillStyle = "#aaa";
    ctx.font = "13px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("Load layers to see preview", cw / 2, ch / 2);
    console.log("[DRAW] No entries — placeholder drawn.");
    return;
  }

  // Build a pixel-classification map over the canvas dimensions.
  //   0 = background (unset)
  //   1 = bottom layer edge only  → blue
  //   2 = top layer edge only     → red
  //   3 = both layers (overlap)   → near-black
  const pixelClass = new Uint8Array(cw * ch); // zero-initialised

  if (bottomEntry) {
    _classifyEdges(pixelClass, cw, ch, bottomEntry, 1, null);
  }
  if (topEntry) {
    _classifyEdges(pixelClass, cw, ch, topEntry, 2, topTransform);
  }

  // Diagnostic: count pixels per class so we can verify in the console.
  let blueCt = 0, redCt = 0, darkCt = 0;
  for (let i = 0; i < pixelClass.length; i++) {
    if      (pixelClass[i] === 1) blueCt++;
    else if (pixelClass[i] === 2) redCt++;
    else if (pixelClass[i] === 3) darkCt++;
  }
  console.log(
    `[DRAW] canvas=${cw}×${ch}  blue(bottom)=${blueCt}  red(top)=${redCt}  overlap=${darkCt}`
  );

  // Draw each class using fillRect grouped into horizontal runs.
  _drawClass(ctx, pixelClass, 1, cw, ch, "rgb(0,100,200)");   // blue  — bottom
  _drawClass(ctx, pixelClass, 2, cw, ch, "rgb(210,50,0)");    // red   — top
  _drawClass(ctx, pixelClass, 3, cw, ch, "rgb(40,40,40)");    // dark  — overlap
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
 * Mark edge pixels from one layer into pixelClass[].
 *
 * pixelClass – Uint8Array, length cw*ch, 0 = unset
 * myClass    – 1 (bottom) or 2 (top)
 * transform  – { tx, ty, sx, sy } or null
 *
 * Overlap rule: if a pixel is already set to the OTHER class, it becomes 3.
 */
function _classifyEdges(pixelClass, cw, ch, entry, myClass, transform) {
  const { w, h, edges } = entry;

  // Scale: edge-map coords → canvas pixel coords (usually 1:1)
  const scaleX = cw / w;
  const scaleY = ch / h;

  const tx = (transform && transform.tx != null) ? transform.tx : 0;
  const ty = (transform && transform.ty != null) ? transform.ty : 0;
  const sx = (transform && transform.sx != null) ? transform.sx : 1;
  const sy = (transform && transform.sy != null) ? transform.sy : 1;
  const hasTransform = (tx !== 0 || ty !== 0 || sx !== 1 || sy !== 1);

  for (let ey = 0; ey < h; ey++) {
    for (let ex = 0; ex < w; ex++) {
      if (!edges[ey * w + ex]) continue; // not an edge pixel

      let px, py;
      if (hasTransform) {
        // Shift to centre, apply scale + translate, shift back.
        const cx = ex - w / 2;
        const cy = ey - h / 2;
        const srcX = cx * sx + tx + w / 2;
        const srcY = cy * sy + ty + h / 2;
        px = Math.round(srcX * scaleX);
        py = Math.round(srcY * scaleY);
      } else {
        px = Math.round(ex * scaleX);
        py = Math.round(ey * scaleY);
      }

      // Clip to canvas
      if (px < 0 || px >= cw || py < 0 || py >= ch) continue;

      const idx = py * cw + px;
      const existing = pixelClass[idx];

      if (existing === 0) {
        pixelClass[idx] = myClass;          // first writer
      } else if (existing !== myClass) {
        pixelClass[idx] = 3;               // two different layers → overlap
      }
      // existing === myClass → already set, leave it
    }
  }
}

/**
 * Paint all pixels of targetClass using horizontal-run-length fillRect calls.
 * Grouping consecutive pixels in each row into one wider rect reduces draw calls.
 */
function _drawClass(ctx, pixelClass, targetClass, cw, ch, style) {
  ctx.fillStyle = style;
  for (let y = 0; y < ch; y++) {
    let runStart = -1;
    for (let x = 0; x < cw; x++) {
      if (pixelClass[y * cw + x] === targetClass) {
        if (runStart === -1) runStart = x;
      } else {
        if (runStart !== -1) {
          ctx.fillRect(runStart, y, x - runStart, 1);
          runStart = -1;
        }
      }
    }
    if (runStart !== -1) {
      ctx.fillRect(runStart, y, cw - runStart, 1);
    }
  }
}

module.exports = { drawPair, drawPreviewSmokeTest, runFakeEdgePreviewDiagnostic };
