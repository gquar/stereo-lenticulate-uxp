// main.js  — Orchestration only.
// All domain logic lives in src/ modules.

"use strict";

const { entrypoints } = require("uxp");
const ps  = require("photoshop");
const app = ps.app;

// Feature modules
const layersModule = require("./src/layers.js");
const uiModule     = require("./src/ui.js");
const edgesModule  = require("./src/features/edges.js");
const edgeCache    = require("./src/features/cache.js");
const drawModule   = require("./src/preview/draw.js");
const applyModule  = require("./src/apply.js");

// ---------------------------------------------------------------------------
// Panel lifecycle (entrypoints)
// ---------------------------------------------------------------------------

let domReady = false;

const showAlert = () => { alert("This is an alert message"); };

entrypoints.setup({
  commands: { showAlert },
  panels: {
    vanilla: {
      show() {
        // If DOM is already ready, react to document switches.
        if (domReady) {
          _checkDocumentChanged();
        }
      },
    },
  },
});

// ---------------------------------------------------------------------------
// Module-level session state
// ---------------------------------------------------------------------------

// Pair navigation
let currentPairIndex = 0;

// Layer / pair data
let availableLayers  = []; // filtered layers from the checklist's doc
let loadedLayers     = []; // confirmed set, bottom-to-top stack order
let pairs            = []; // consecutive { bottom, top } objects

// Per-layer transforms: { [layerId]: { tx, ty, sx, sy } }
// tx/ty are in edge-map pixel units; sx/sy are scale factors.
let transformsByLayer = {};

// Scale-link toggle (uniform scaling by default)
let scaleLinked = true;

// "Show Only This Pair" toggle state
let pairIsolated = false;

// Document tracking
let checklistDocId  = null; // doc whose layers are currently shown in the checklist
let loadedDocId     = null; // doc whose layers were loaded (null = nothing loaded)
let loadedDocName   = "";   // display name for warnings

// ---------------------------------------------------------------------------
// Status / label helpers  (safe to call before and after DOMContentLoaded)
// ---------------------------------------------------------------------------

function setStatus(msg) {
  const el = document.getElementById("statusText");
  if (el) el.textContent = msg;
  console.log("[STATUS]", msg);
}

/** Refresh the header's doc name/dimensions readout (inert display only). */
function _updateDocInfo() {
  const el = document.getElementById("docInfo");
  if (!el) return;
  try {
    const doc = app.activeDocument;
    if (!doc) { el.textContent = "No document loaded."; return; }
    const dims = getActiveDocDimensions();
    el.textContent = dims
      ? `${doc.name} · ${dims.width}×${dims.height}`
      : doc.name;
  } catch (e) {
    el.textContent = "No document loaded.";
  }
}

function updatePairLabel() {
  const el = document.getElementById("pairLabel");
  if (!el) return;
  if (pairs.length > 0) {
    uiModule.updatePairLabel(currentPairIndex, pairs);
  } else {
    el.textContent = "Pair: — (no layers loaded)";
  }
}

function getTransform(layerId) {
  return transformsByLayer[layerId] || { tx: 0, ty: 0, sx: 1, sy: 1 };
}

function _setTransform(layerId, t) {
  // Reject invalid transforms outright: a NaN/zero/negative value would make
  // every edge pixel clip out and blank the preview mid-drag.
  if (!Number.isFinite(t.tx) || !Number.isFinite(t.ty) ||
      !Number.isFinite(t.sx) || t.sx <= 0 ||
      !Number.isFinite(t.sy) || t.sy <= 0) {
    console.warn("[TRANSFORM] rejected invalid transform:", JSON.stringify(t));
    return;
  }
  transformsByLayer[layerId] = t;
}

/** True if val is a usable scale factor (finite and > 0). Logs rejections. */
function _isValidScale(val) {
  if (Number.isFinite(val) && val > 0) return true;
  console.warn("[TRANSFORM] rejected invalid scale input:", val);
  return false;
}

// ---------------------------------------------------------------------------
// Document-awareness
// ---------------------------------------------------------------------------

/**
 * Called whenever the panel becomes visible (show callback) or on DOMContentLoaded.
 * If no layers are loaded and the active document changed, refresh the checklist.
 * If layers ARE loaded and the doc changed, show a warning without touching state.
 */
function _checkDocumentChanged() {
  try {
    const doc = app.activeDocument;
    if (!doc) return;
    const activeId = doc.id;

    if (loadedDocId !== null && activeId !== loadedDocId) {
      // Layers loaded from a different doc — warn the user.
      setStatus(
        `Active doc changed. Plugin is locked to "${loadedDocName}". ` +
        `Click "Refresh List" to switch documents.`
      );
    } else if (loadedDocId === null && activeId !== checklistDocId) {
      // Nothing loaded yet — auto-refresh the checklist for the new doc.
      refreshLayerList();
    }
  } catch (e) {
    // No active document, ignore.
  }
}

// ---------------------------------------------------------------------------
// Layer checklist
// ---------------------------------------------------------------------------

/** (Re-)populate the checklist from the currently active document. */
function refreshLayerList() {
  const containerEl = document.getElementById("layerChecklist");
  if (!containerEl) return;

  try {
    const doc = app.activeDocument;
    checklistDocId = doc ? doc.id : null;
  } catch (e) {
    checklistDocId = null;
  }

  availableLayers = layersModule.fetchPermittedLayers();
  uiModule.renderLayerChecklist(availableLayers, containerEl);
  _updateDocInfo();

  if (availableLayers.length > 0) {
    setStatus(
      `Found ${availableLayers.length} layer(s). Uncheck any to exclude, then "Load Selected Layers".`
    );
  } else {
    setStatus("No compatible layers found. Open a PSD with visible pixel or smart-object layers.");
  }
  console.log("[MAIN] refreshLayerList done. checklistDocId =", checklistDocId);
}

/**
 * Called when the user clicks "Load Selected Layers".
 * Reads checked items, builds pairs, precomputes all edge maps, then renders pair 0.
 */
async function onLoadSelectedLayers() {
  const containerEl = document.getElementById("layerChecklist");
  const checked = uiModule.getCheckedLayerInfos(containerEl);

  if (checked.length < 2) {
    setStatus("Please check at least 2 layers to create a pair.");
    return;
  }

  // Reverse DOM order (top-to-bottom) → bottom-to-top stack order.
  loadedLayers = checked.slice().reverse();
  pairs        = layersModule.buildPairs(loadedLayers);
  currentPairIndex = 0;
  transformsByLayer = {};
  edgeCache.clear();

  // Lock the plugin to this document.
  try {
    const doc = app.activeDocument;
    loadedDocId   = doc ? doc.id   : null;
    loadedDocName = doc ? doc.name : "";
  } catch (e) {
    loadedDocId = null; loadedDocName = "";
  }

  uiModule.setLoadedInfo(loadedLayers.length);
  updatePairLabel();
  _updateDocInfo();

  // Console summary
  console.log("[MAIN] Loaded layers (index 0 = bottommost):");
  loadedLayers.forEach((l, i) =>
    console.log(`  [${i}] id=${l.id}  name="${l.name}"`)
  );
  console.log("[MAIN] Pairs:");
  pairs.forEach((p, i) =>
    console.log(`  Pair ${i + 1}: "${p.bottom.name}" → "${p.top.name}"`)
  );

  // Precompute all edge maps, then render.
  await _precomputeAllEdges();
  await renderCurrentPair();
}

// ---------------------------------------------------------------------------
// Feature computation
// ---------------------------------------------------------------------------

/**
 * Precompute edge maps for every loaded layer inside a single executeAsModal.
 * Uses visibility isolation (hide other loaded layers → get composite) rather
 * than the layerID parameter, which can return flat/black data in some PS/UXP
 * environments.
 */
async function _precomputeAllEdges() {
  setStatus(`Computing edge maps for ${loadedLayers.length} layer(s)…`);

  // Capture doc dims before entering modal (getActiveDocDimensions reads app.activeDocument).
  const docDims = getActiveDocDimensions();

  try {
    await ps.core.executeAsModal(async () => {
      const doc = app.activeDocument;
      // Resolve PS layer objects once so _fetchLayerEdges can manage visibility.
      const psLayers = loadedLayers.map(l => ({
        id:      l.id,
        psLayer: applyModule.findLayerById(doc.layers, l.id),
      }));

      for (let i = 0; i < loadedLayers.length; i++) {
        const layer = loadedLayers[i];
        setStatus(`Edge map ${i + 1}/${loadedLayers.length}: "${layer.name}"…`);
        if (edgeCache.has(layer.id)) continue;
        try {
          const entry = await _fetchLayerEdges(layer.id, docDims, psLayers);
          edgeCache.set(layer.id, entry.w, entry.h, entry.edges);
          // [REAL] Cache result — verify round-trip immediately.
          const verify = edgeCache.get(layer.id);
          console.log(
            `[REAL] cache set layerId=${layer.id} "${layer.name}": ` +
            `retrievable=${!!verify}` +
            (verify ? ` dims=${verify.w}×${verify.h} len=${verify.edges.length}` : "")
          );
        } catch (err) {
          console.error(`[MAIN] Edge compute failed for "${layer.name}" (id=${layer.id}):`, err);
          setStatus(`Error on "${layer.name}" — see console. Continuing…`);
        }
      }
    }, { commandName: "Stereo Layer Align — Compute Edge Maps" });
  } catch (modalErr) {
    console.error("[MAIN] executeAsModal failed:", modalErr);
    setStatus("Could not enter modal — is another operation running?");
    return;
  }

  // Report edge counts in the status bar so we can see if detection worked
  // without needing the developer console.
  let anyEmpty = false;
  const summary = loadedLayers.map(l => {
    const e = edgeCache.get(l.id);
    if (!e) { anyEmpty = true; return `"${l.name}":MISS`; }
    const ct = e.edges.filter(v => v).length;
    if (ct === 0) anyEmpty = true;
    return `"${l.name}":${ct}px`;
  }).join("  ");
  if (anyEmpty) {
    console.warn("[REAL] One or more edge maps are empty or missing:", summary);
    setStatus("Real edge map is empty for one or more layers; check console diagnostics.");
  } else {
    setStatus(`${pairs.length} pair(s) ready. Edges → ${summary}`);
  }
}

/** Compute and cache edges for one layer if not already cached (must be called inside executeAsModal). */
async function _ensureEdgeCached(layerId) {
  if (edgeCache.has(layerId)) return;
  const doc = app.activeDocument;
  const psLayers = loadedLayers.map(l => ({
    id:      l.id,
    psLayer: applyModule.findLayerById(doc.layers, l.id),
  }));
  const entry = await _fetchLayerEdges(layerId, getActiveDocDimensions(), psLayers);
  edgeCache.set(layerId, entry.w, entry.h, entry.edges);
}

/**
 * Fetch pixel data for one layer using visibility isolation, then compute its
 * Sobel edge map.  Must be called from within a ps.core.executeAsModal callback.
 *
 * Strategy: hide all OTHER loaded layers so the document composite equals just
 * this layer, then call imaging.getPixels() without layerID.  This avoids the
 * known UXP/PS issue where getPixels({ layerID }) returns flat/black data for
 * Smart Objects and Camera Raw layers in some PS versions.  Visibility is always
 * restored (try/finally), so the user's document state is unchanged afterward.
 *
 * @param {number} layerId              - Photoshop layer ID
 * @param {?{width,height}} docDims     - document dimensions (captured before modal)
 * @param {?Array<{id,psLayer}>} psLayers - resolved PS layer objects for all loaded layers
 * Returns { w, h, edges: Uint8Array }.
 */
async function _fetchLayerEdges(layerId, docDims, psLayers) {
  const imaging = ps.imaging;
  if (!imaging) {
    console.error("[MAIN] ps.imaging is undefined — check UXP PS API version.");
    throw new Error("ps.imaging is undefined");
  }

  const targetSize = docDims
    ? _computeTargetSize(docDims.width, docDims.height, 512)
    : { width: 512, height: 512 };

  // [REAL] 1. Layer identity
  const layerInfo = loadedLayers.find(l => l.id === layerId) || {};
  console.log(
    `[REAL] Layer: id=${layerId} name="${layerInfo.name || "?"}" kind=${layerInfo.kind || "?"}`
  );
  console.log(
    `[REAL] getPixels (isolation): layerId=${layerId}, target=${targetSize.width}×${targetSize.height}`
  );

  // Save visibility of all loaded layers, then show ONLY the target.
  const savedVisibility = (psLayers || []).map(({ id, psLayer }) => ({
    psLayer,
    wasVisible: psLayer ? psLayer.visible : true,
  }));
  for (let i = 0; i < (psLayers || []).length; i++) {
    const { id, psLayer } = psLayers[i];
    if (psLayer) psLayer.visible = (id === layerId);
  }

  let result;
  try {
    result = await imaging.getPixels({
      targetSize:    targetSize,
      colorSpace:    "RGB",
      componentSize: 8,
      applyAlpha:    false,
    });
  } catch (err) {
    console.error(`[REAL] getPixels FAILED for layerId=${layerId}:`, err);
    throw err;
  } finally {
    // Always restore original visibility state.
    for (const { psLayer, wasVisible } of savedVisibility) {
      if (psLayer) psLayer.visible = wasVisible;
    }
  }

  const imageData = result.imageData;
  const w = imageData.width;
  const h = imageData.height;

  // [REAL] 2. Pixel extraction result
  console.log(`[REAL] getPixels OK: layerId=${layerId} returned ${w}×${h}`);

  // getData() may return ArrayBuffer or Uint8Array depending on UXP/PS version.
  const rawBuffer = await imageData.getData();
  const rawData   = (rawBuffer instanceof Uint8Array) ? rawBuffer : new Uint8Array(rawBuffer);
  imageData.dispose();
  console.log(
    `[REAL] rawData length=${rawData.length} ` +
    `(expected ${w * h * 3} for RGB / ${w * h * 4} for RGBA); imageData disposed=true`
  );

  const numChannels = Math.round(rawData.length / (w * h));
  if (!rawData.length || numChannels < 1) {
    throw new Error(`getPixels returned empty data: ${w}×${h} bytes=${rawData.length}`);
  }

  // [REAL] 3. Pixel data summary (full-buffer scan — cheap at ≤512×512×4).
  let minV = 255, maxV = 0, sum = 0, nonzero = 0;
  for (let i = 0; i < rawData.length; i++) {
    const v = rawData[i];
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    if (v !== 0) nonzero++;
    sum += v;
  }
  const avgV = Math.round(sum / rawData.length);
  const pixelInfo =
    `${w}×${h} ch=${numChannels} min=${minV} max=${maxV} avg=${avgV} ` +
    `nonzero=${nonzero}/${rawData.length}`;
  console.log(`[REAL] Pixel summary layerId=${layerId}: ${pixelInfo}`);
  console.log(`[REAL] First 16 bytes:`, Array.from(rawData.slice(0, 16)).join(","));
  if (minV === maxV) {
    console.warn(`[REAL] Pixel buffer is FLAT (all values=${minV}) — edges will be empty.`);
  }
  setStatus(`Pixels: ${pixelInfo}`);

  // [REAL] 4. Edge computation result
  const TOP_PERCENT = 0.05;
  const edges  = edgesModule.computeEdges(rawData, w, h, TOP_PERCENT);
  const edgeCt = edges.filter(v => v).length;
  const edgePct = (100 * edgeCt / edges.length).toFixed(2);
  console.log(
    `[REAL] Edge map layerId=${layerId}: ${w}×${h} len=${edges.length} ` +
    `edges=${edgeCt} (${edgePct}%) topPercent=${TOP_PERCENT} zero=${edgeCt === 0}`
  );
  return { w, h, edges };
}

/** Compute target size with longest-side = maxLongSide, preserving aspect ratio. */
function _computeTargetSize(docW, docH, maxLongSide) {
  if (docW >= docH) {
    return {
      width:  maxLongSide,
      height: Math.max(1, Math.round(docH * maxLongSide / docW)),
    };
  } else {
    return {
      width:  Math.max(1, Math.round(docW * maxLongSide / docH)),
      height: maxLongSide,
    };
  }
}

// ---------------------------------------------------------------------------
// Preview rendering
// ---------------------------------------------------------------------------

/**
 * Set the canvas CSS display size to fit the preview card while preserving
 * the edge map's aspect ratio. Intrinsic size (canvas.width/height) is set by
 * the caller and always equals the edge-map dimensions; CSS only scales the
 * displayed box.
 */
function _updateCanvasDisplaySize(canvas, mapW, mapH) {
  if (!canvas || !canvas.style || !mapW || !mapH) return;

  // Fit within #previewPane on BOTH axes (it's a fixed flex cell now, not a
  // flow container, so height is just as constrained as width).
  let availW = mapW;
  let availH = mapH;
  const parent = canvas.parentElement;
  if (parent && parent.clientWidth > 0 && parent.clientHeight > 0) {
    availW = parent.clientWidth - 4;
    availH = parent.clientHeight - 4;
  }

  const scale = Math.min(1, availW / mapW, availH / mapH);
  const displayW = Math.max(1, Math.round(mapW * scale));
  const displayH = Math.max(1, Math.round(mapH * scale));
  canvas.style.width  = `${displayW}px`;
  canvas.style.height = `${displayH}px`;

  console.log(
    `[REAL] canvas sizing: intrinsic=${canvas.width}×${canvas.height} ` +
    `map=${mapW}×${mapH} display=${displayW}×${displayH}px (avail=${availW}×${availH}px)`
  );
}

// ---------------------------------------------------------------------------
// Redraw scheduling — coalesce rapid slider/nudge events into one redraw.
// ---------------------------------------------------------------------------

let _redrawPending   = false;
let _redrawCoalesced = 0;
let _lastRedrawLog   = 0;

// Drag-preview state (Option B: freeze canvas during drag, one full redraw
// on release/idle). The visible canvas is NEVER repainted while the user is
// actively dragging — the previous good frame stays on screen, so no white
// blank flashes are possible mid-drag.
let _isInteracting = false;
let _dragIdleTimer = null;
const DRAG_IDLE_MS = 150;

/**
 * Called on every slider/nudge input during interaction. Updates nothing on
 * the canvas; just (re)arms an idle timer. The full-quality redraw runs once,
 * with the latest transform, after DRAG_IDLE_MS of no input or on release.
 */
function deferPreviewRedraw() {
  if (!_isInteracting) {
    _isInteracting = true;
    console.log("[REDRAW] interaction started — canvas frozen, full redraw deferred");
  }
  if (_dragIdleTimer) clearTimeout(_dragIdleTimer);
  _dragIdleTimer = setTimeout(() => _finalizePreviewRedraw("idle"), DRAG_IDLE_MS);
}

/** Run the single full-quality redraw with the latest stored transform. */
function _finalizePreviewRedraw(source) {
  if (_dragIdleTimer) { clearTimeout(_dragIdleTimer); _dragIdleTimer = null; }
  if (!_isInteracting) return; // already finalized (e.g. idle fired before release)
  _isInteracting = false;
  console.log(`[REDRAW] final redraw (${source})`);
  schedulePreviewRedraw(); // coalesced, cache-only, reads latest transform
}

/**
 * Request a cache-only redraw of the current pair. Multiple calls within one
 * frame collapse into a single _redrawCurrent(). No PS API calls involved.
 */
function schedulePreviewRedraw() {
  if (_redrawPending) { _redrawCoalesced++; return; }
  _redrawPending = true;

  const flush = () => {
    _redrawPending = false;
    // Throttled: at most one coalescing summary per second during drags.
    const now = Date.now();
    if (_redrawCoalesced > 0 && now - _lastRedrawLog > 1000) {
      _lastRedrawLog = now;
      console.log(`[REDRAW] coalescing active (${_redrawCoalesced} event(s) skipped this frame)`);
    }
    _redrawCoalesced = 0;
    _redrawCurrent();
  };

  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(flush);
  } else {
    setTimeout(flush, 16);
  }
}

/**
 * Synchronous redraw using whatever is already in the cache.
 * No async, no PS API calls.
 */
function _redrawCurrent() {
  const canvas = document.getElementById("previewCanvas");
  if (!canvas) return;

  if (pairs.length === 0 || !pairs[currentPairIndex]) {
    drawModule.drawPair(canvas, null, null, null);
    return;
  }

  const pair         = pairs[currentPairIndex];
  const bottomEntry  = edgeCache.get(pair.bottom.id);
  const topEntry     = edgeCache.get(pair.top.id);
  const topTransform = getTransform(pair.top.id);
  drawModule.drawPair(canvas, bottomEntry, topEntry, topTransform);
}

/** Fetch edges (if not cached) then redraw. */
async function renderCurrentPair() {
  const canvas = document.getElementById("previewCanvas");
  if (!canvas) return;

  if (pairs.length === 0) {
    drawModule.drawPair(canvas, null, null, null);
    return;
  }

  const pair = pairs[currentPairIndex];
  if (!pair) return;

  // Ensure edges are cached (normally done by _precomputeAllEdges).
  // If a layer was somehow missed, fetch it now inside a modal.
  if (!edgeCache.has(pair.bottom.id) || !edgeCache.has(pair.top.id)) {
    const docDims = getActiveDocDimensions();
    try {
      await ps.core.executeAsModal(async () => {
        if (!edgeCache.has(pair.bottom.id)) await _ensureEdgeCached(pair.bottom.id);
        if (!edgeCache.has(pair.top.id))    await _ensureEdgeCached(pair.top.id);
      }, { commandName: "Stereo Layer Align — Fetch Edge Maps" });
    } catch (err) {
      setStatus(`Error fetching edges for pair ${currentPairIndex + 1} — see console.`);
      return;
    }
  }

  const bottomEntry  = edgeCache.get(pair.bottom.id);
  const topEntry     = edgeCache.get(pair.top.id);
  const topTransform = getTransform(pair.top.id);

  // Set canvas intrinsic size to match the edge map.
  // Setting canvas.width/height clears the pixel buffer (standard HTML5 behaviour).
  // CSS max-width:100% handles display scaling; no JS CSS resize is needed.
  const refEntry = bottomEntry || topEntry;
  if (refEntry) {
    if (canvas.width !== refEntry.w || canvas.height !== refEntry.h) {
      canvas.width  = refEntry.w;
      canvas.height = refEntry.h;
    }
    _updateCanvasDisplaySize(canvas, refEntry.w, refEntry.h);
    const dimsEl = document.getElementById("canvasDims");
    if (dimsEl) dimsEl.textContent = `Preview: ${refEntry.w}×${refEntry.h}`;
  }

  // [REAL] drawPair input diagnostics
  const bCt = bottomEntry ? bottomEntry.edges.filter(v => v).length : null;
  const tCt = topEntry    ? topEntry.edges.filter(v => v).length    : null;
  console.log(
    `[REAL] drawPair input: pair=${currentPairIndex + 1}/${pairs.length} ` +
    `bottom(id=${pair.bottom.id} "${pair.bottom.name}") ` +
    `top(id=${pair.top.id} "${pair.top.name}")`
  );
  console.log(
    `[REAL]   bottomEntry=${bottomEntry ? `${bottomEntry.w}×${bottomEntry.h} edges=${bCt}` : "MISS"} ` +
    `topEntry=${topEntry ? `${topEntry.w}×${topEntry.h} edges=${tCt}` : "MISS"} ` +
    `transform=${JSON.stringify(topTransform)}`
  );
  if ((bottomEntry && bCt === 0) || (topEntry && tCt === 0)) {
    setStatus("Real edge map is empty for one or more layers; check console diagnostics.");
  }

  try {
    drawModule.drawPair(canvas, bottomEntry, topEntry, topTransform);
    console.log("[REAL] drawPair completed.");
  } catch (err) {
    console.error("[REAL] drawPair threw:", err);
    setStatus("drawPair failed — see console.");
  }
}

// ---------------------------------------------------------------------------
// Document / canvas size helpers
// ---------------------------------------------------------------------------

function logActiveDocInfo() {
  try {
    const doc = app.activeDocument;
    if (!doc) { console.log("[DOC] No active document."); return; }
    const w = _docDimValue(doc.width);
    const h = _docDimValue(doc.height);
    console.log("[DOC] width:",      doc.width,      "->", w);
    console.log("[DOC] height:",     doc.height,     "->", h);
    console.log("[DOC] resolution:", doc.resolution);
  } catch (err) {
    console.warn("[DOC] Failed to read active document:", err);
  }
}

function getActiveDocDimensions() {
  try {
    const doc = app.activeDocument;
    if (!doc) return null;
    const width  = Number(_docDimValue(doc.width));
    const height = Number(_docDimValue(doc.height));
    if (!Number.isFinite(width)  || width  <= 0) return null;
    if (!Number.isFinite(height) || height <= 0) return null;
    return { width, height };
  } catch (e) {
    return null;
  }
}

/** Normalise a Photoshop dimension value (may be plain number or UnitValue). */
function _docDimValue(val) {
  return (typeof val === "object" && val !== null && "value" in val) ? val.value : val;
}

// ---------------------------------------------------------------------------
// Panel sizing + manual layout debug helper.
// ---------------------------------------------------------------------------

/**
 * UXP-safe sizing fallback: CSS percentage/fixed sizing may not resolve #app
 * to a nonzero size in this host. Explicitly size #app from document.body's
 * measured rect instead of relying on the CSS cascade alone.
 */
function _sizeAppToPanel() {
  const appEl = document.getElementById("app");
  if (!appEl) return;
  const bodyRect = document.body.getBoundingClientRect();
  const width  = Math.max(720, Math.round(bodyRect.width  || 0));
  const height = Math.max(520, Math.round(bodyRect.height || 0));
  appEl.style.width  = `${width}px`;
  appEl.style.height = `${height}px`;
}

const _LAYOUT_DEBUG_IDS = [
  "app", "main", "appHeader", "previewPane", "previewCanvas",
  "controls", "layerChecklist", "appFooter", "statusText", "canvasDims",
];

function logLayoutBox(id) {
  const el = document.getElementById(id);
  if (!el) {
    console.warn(`[LAYOUT] #${id} missing`);
    return;
  }
  const r = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  console.log(`[LAYOUT] #${id}`, {
    x: r.x,
    y: r.y,
    width: r.width,
    height: r.height,
    display: s.display,
    visibility: s.visibility,
    opacity: s.opacity,
    position: s.position,
    overflow: s.overflow,
    color: s.color,
    backgroundColor: s.backgroundColor,
    zIndex: s.zIndex,
    pointerEvents: s.pointerEvents,
  });
}

/** Walk #app's parent chain up to <html>, logging tag/id/class + rect + computed size at each level. */
function _logParentChain() {
  let el = document.getElementById("app");
  if (!el) { console.warn("[LAYOUT] #app missing — cannot walk parent chain."); return; }

  console.log("[LAYOUT] ---- #app parent chain ----");
  el = el.parentElement;
  let depth = 1;
  while (el) {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    console.log(`[LAYOUT] parent^${depth}:`, {
      tag: el.tagName,
      id: el.id || null,
      className: el.className || null,
      width: r.width,
      height: r.height,
      display: s.display,
      cssHeight: s.height,
    });
    if (el.tagName === "HTML") break;
    el = el.parentElement;
    depth++;
  }
}

window.__debugLayout = function () {
  console.log("[LAYOUT] ---- begin layout dump ----");
  _LAYOUT_DEBUG_IDS.forEach(logLayoutBox);
  _logParentChain();

  // Direct children of #app: tag/id/class, text snippet, rect.
  const appEl = document.getElementById("app");
  if (appEl) {
    Array.from(appEl.children).forEach((c, i) => {
      const r = c.getBoundingClientRect();
      console.log(`[LAYOUT] #app child[${i}]:`, {
        tag: c.tagName,
        id: c.id || null,
        className: (typeof c.className === "string" && c.className) || null,
        text: (c.textContent || "").trim().slice(0, 40),
        x: r.x, y: r.y, width: r.width, height: r.height,
      });
    });
  }

  // Footer action buttons: verify they live under #appFooter.
  ["btnResetAll", "btnApply"].forEach((id) => {
    let el = document.getElementById(id);
    if (!el) { console.warn(`[LAYOUT] #${id} missing`); return; }
    const chain = [];
    for (let p = el.parentElement; p && p.tagName !== "HTML"; p = p.parentElement) {
      chain.push(`${p.tagName}#${p.id || "-"}`);
    }
    console.log(`[LAYOUT] #${id} parent chain:`, chain.join(" > "));
  });

  console.log("[LAYOUT] document.body rect:", document.body.getBoundingClientRect());
  console.log("[LAYOUT] document.documentElement rect:", document.documentElement.getBoundingClientRect());
  console.log("[LAYOUT] ---- end layout dump ----");
};

// Debug-only helper (Phase 3D). Not called during normal startup.
// Run manually from the UDT console: _runFakeEdgePreviewDiagnostic("manual")
function _runFakeEdgePreviewDiagnostic(source) {
  console.log(`[FAKE_EDGE] running fake edge preview diagnostic from ${source}`);
  const canvas = document.getElementById("previewCanvas");
  const ok = drawModule.runFakeEdgePreviewDiagnostic(canvas);
  const dimsEl = document.getElementById("canvasDims");
  if (dimsEl) {
    dimsEl.textContent = ok && canvas
      ? `Fake edges: ${canvas.width}×${canvas.height}`
      : "Fake edges: failed";
  }
  setStatus(ok
    ? `Fake edge preview diagnostic complete (${source}).`
    : `Fake edge preview diagnostic failed (${source}).`);
}

// ---------------------------------------------------------------------------
// DOM-ready wiring
// ---------------------------------------------------------------------------

document.addEventListener("DOMContentLoaded", () => {
  domReady = true;

  // Must run before anything else touches layout/preview sizing — CSS alone
  // does not reliably size #app in this UXP host (see _sizeAppToPanel).
  _sizeAppToPanel();
  window.addEventListener("resize", _sizeAppToPanel);

  logActiveDocInfo();

  // ---- Pair navigation ----
  _wireButton("btnPrevPair", async () => {
    currentPairIndex = Math.max(0, currentPairIndex - 1);
    updatePairLabel();
    await renderCurrentPair();
  });

  _wireButton("btnNextPair", async () => {
    const maxIdx = pairs.length > 0 ? pairs.length - 1 : 0;
    currentPairIndex = Math.min(maxIdx, currentPairIndex + 1);
    updatePairLabel();
    await renderCurrentPair();
  });

  _wireButton("btnToggleTwoVisible", _togglePairIsolation);

  // ---- Lenticulate placeholder: collapse/expand only, no functionality ----
  // (collapsed-div pattern; UXP does not support <details>/<summary>)
  const lentSection = document.getElementById("lenticulateSection");
  if (lentSection) {
    const summary = lentSection.querySelector(".lentSummary");
    const body = lentSection.querySelector(".lenticulate-body");
    const chevron = lentSection.querySelector(".lentChevron");
    if (summary && body) {
      summary.addEventListener("click", () => {
        const collapsed = body.classList.toggle("collapsed");
        if (chevron) chevron.textContent = collapsed ? "▸" : "▾";
      });
    }
  }

  // ---- Nudge buttons ----
  // Step = 2 edge-map pixels (roughly 20–30 doc pixels for a ~5400-wide doc).
  const NUDGE = 2;
  _wireButton("btnUp",    () => _nudge(0, -NUDGE));
  _wireButton("btnDown",  () => _nudge(0, +NUDGE));
  _wireButton("btnLeft",  () => _nudge(-NUDGE, 0));
  _wireButton("btnRight", () => _nudge(+NUDGE, 0));

  // ---- Scale sliders ----
  _wireSlider("scaleX", (val) => {
    if (pairs.length === 0) return;
    if (!_isValidScale(val)) return;
    const layerId = pairs[currentPairIndex].top.id;
    const t = { ...getTransform(layerId), sx: val };
    if (scaleLinked) {
      t.sy = val;
      _setSlidersTo(val, val);
    } else {
      _setSliderValLabels(t.sx, t.sy);
    }
    _setTransform(layerId, t);
    deferPreviewRedraw();
  });

  _wireSlider("scaleY", (val) => {
    if (pairs.length === 0) return;
    if (!_isValidScale(val)) return;
    const layerId = pairs[currentPairIndex].top.id;
    const t = { ...getTransform(layerId), sy: val };
    if (scaleLinked) {
      t.sx = val;
      _setSlidersTo(val, val);
    } else {
      _setSliderValLabels(t.sx, t.sy);
    }
    _setTransform(layerId, t);
    deferPreviewRedraw();
  });

  // Slider release ("change" fires when the drag ends) → immediate final redraw.
  ["scaleX", "scaleY"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("change", () => _finalizePreviewRedraw("release"));
  });

  // ---- Scale link toggle ----
  _wireButton("btnScaleLink", () => {
    scaleLinked = !scaleLinked;
    const btn = document.getElementById("btnScaleLink");
    if (btn) btn.textContent = scaleLinked ? "\uD83D\uDD17 Linked" : "\u26D3 Unlinked";
    setStatus(`Scale: ${scaleLinked ? "uniform (linked)" : "free (unlinked)"}`);
  });

  // ---- Reset pair ----
  _wireButton("btnResetPair", () => {
    if (pairs.length === 0) { setStatus("No pair loaded."); return; }
    const layerId = pairs[currentPairIndex].top.id;
    _setTransform(layerId, { tx: 0, ty: 0, sx: 1, sy: 1 });
    _setSlidersTo(1.0, 1.0); // also refreshes scaleXVal/scaleYVal labels
    setStatus("Reset current pair transform.");
    renderCurrentPair();
  });

  // ---- Apply to document ----
  _wireButton("btnApply", _onApplyToDocument);

  // ---- Layer checklist buttons ----
  _wireButton("btnLoadLayers", onLoadSelectedLayers);

  _wireButton("btnRefreshLayers", () => {
    // Clear loaded state and re-read the active document.
    loadedLayers      = [];
    pairs             = [];
    loadedDocId       = null;
    loadedDocName     = "";
    currentPairIndex  = 0;
    transformsByLayer = {};
    pairIsolated      = false;
    edgeCache.clear();
    uiModule.setLoadedInfo(0);
    updatePairLabel();
    refreshLayerList();
    drawModule.drawPair(document.getElementById("previewCanvas"), null, null, null);
  });

  // ---- Initial render sequence ----
  updatePairLabel();
  refreshLayerList(); // reads active doc, sets final status message

  // Opaque placeholder until real layers are loaded.
  drawModule.drawPair(document.getElementById("previewCanvas"), null, null, null);
});

// ---------------------------------------------------------------------------
// Internal wiring helpers
// ---------------------------------------------------------------------------

function _wireButton(id, handler) {
  const el = document.getElementById(id);
  if (!el) { console.warn(`[UI] Missing button #${id}`); return; }
  el.addEventListener("click", handler);
}

function _wireSlider(id, handler) {
  const el = document.getElementById(id);
  if (!el) { console.warn(`[UI] Missing slider #${id}`); return; }
  el.addEventListener("input", (e) => handler(parseFloat(e.target.value)));
}

function _nudge(dx, dy) {
  if (pairs.length === 0) { setStatus("Load layers first."); return; }
  const layerId = pairs[currentPairIndex].top.id;
  const t = getTransform(layerId);
  // Rapid nudge clicks coalesce the same way as slider drags: state updates
  // immediately, one full redraw after a short idle.
  _setTransform(layerId, { ...t, tx: t.tx + dx, ty: t.ty + dy });
  deferPreviewRedraw();
}

function _setSlidersTo(sx, sy) {
  const slX = document.getElementById("scaleX");
  const slY = document.getElementById("scaleY");
  // Only write when the value actually differs: programmatic .value writes to
  // Spectrum sliders trigger component re-render work on every drag event,
  // and writing to the slider currently being dragged fights the drag.
  if (slX && parseFloat(slX.value) !== sx) slX.value = sx;
  if (slY && parseFloat(slY.value) !== sy) slY.value = sy;
  _setSliderValLabels(sx, sy);
}

/** Update the inert fixed-width numeric readouts next to each scale slider. */
function _setSliderValLabels(sx, sy) {
  const valX = document.getElementById("scaleXVal");
  const valY = document.getElementById("scaleYVal");
  if (valX) valX.textContent = Number(sx).toFixed(2);
  if (valY) valY.textContent = Number(sy).toFixed(2);
}

// ---------------------------------------------------------------------------
// Apply to Document
// ---------------------------------------------------------------------------

async function _onApplyToDocument() {
  if (pairs.length === 0) {
    setStatus("Load layers before applying.");
    return;
  }

  // Find edge-map dimensions from the first cached layer (all share same doc aspect).
  let refEntry = null;
  for (const layer of loadedLayers) {
    refEntry = edgeCache.get(layer.id);
    if (refEntry) break;
  }
  if (!refEntry) {
    setStatus("No edge maps in cache — Load Selected Layers first.");
    return;
  }

  const docDims = getActiveDocDimensions();
  if (!docDims) {
    setStatus("Cannot read document dimensions.");
    return;
  }

  setStatus("Applying transforms…");
  try {
    const { applied, skipped } = await applyModule.applyToDocument(
      loadedLayers, pairs, transformsByLayer,
      refEntry.w, refEntry.h,
      docDims.width, docDims.height
    );
    setStatus(
      `Applied ${applied} layer transform(s). ` +
      (skipped > 0 ? `${skipped} skipped (identity).` : "") +
      " Reload layers to refresh edge maps."
    );
  } catch (err) {
    console.error("[MAIN] applyToDocument error:", err);
    setStatus("Apply failed — see console for details.");
  }
}

// ---------------------------------------------------------------------------
// Show Only This Pair (toggle layer visibility)
// ---------------------------------------------------------------------------

async function _togglePairIsolation() {
  if (pairs.length === 0) { setStatus("Load layers first."); return; }

  const pair = pairs[currentPairIndex];
  const btn  = document.getElementById("btnToggleTwoVisible");

  try {
    if (!pairIsolated) {
      // Hide every loaded layer except the current pair's two.
      await ps.core.executeAsModal(async () => {
        const doc = app.activeDocument;
        for (const layerInfo of loadedLayers) {
          const isPairLayer =
            layerInfo.id === pair.bottom.id || layerInfo.id === pair.top.id;
          const psLayer = applyModule.findLayerById(doc.layers, layerInfo.id);
          if (psLayer) psLayer.visible = isPairLayer;
        }
      }, { commandName: "Show Only This Pair" });

      pairIsolated = true;
      if (btn) btn.textContent = "Show All Layers";
      setStatus(`Showing only: "${pair.bottom.name}" + "${pair.top.name}"`);
    } else {
      // Restore all loaded layers to visible.
      await ps.core.executeAsModal(async () => {
        const doc = app.activeDocument;
        for (const layerInfo of loadedLayers) {
          const psLayer = applyModule.findLayerById(doc.layers, layerInfo.id);
          if (psLayer) psLayer.visible = true;
        }
      }, { commandName: "Restore Layer Visibility" });

      pairIsolated = false;
      if (btn) btn.textContent = "Show Only This Pair";
      setStatus(`Showing all ${loadedLayers.length} loaded layers.`);
    }
  } catch (err) {
    console.error("[MAIN] _togglePairIsolation error:", err);
    setStatus("Visibility toggle failed — see console.");
  }
}

// ---------------------------------------------------------------------------
// Legacy debug helper — kept for occasional direct console use.
// ---------------------------------------------------------------------------
function showLayerNames() {
  const allLayers = app.activeDocument.layers;
  const names     = allLayers.map(l => l.name).sort();
  const el        = document.getElementById("layers");
  if (!el) { console.warn("[UI] Missing #layers"); return; }
  el.innerHTML    = `<ul>${names.map(n => `<li>${n}</li>`).join("")}</ul>`;
}
