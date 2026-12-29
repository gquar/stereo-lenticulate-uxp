// Modified from the Adobe UXP Developer Tools Photoshop starter template.
// main.js  — Orchestration only.
// All domain logic lives in src/ modules.

"use strict";

const uxp = require("uxp");
const { entrypoints } = uxp;
const ps  = require("photoshop");
const app = ps.app;

// Feature modules
const layersModule = require("./src/layers.js");
const uiModule     = require("./src/ui.js");
const { wireNudgeButtons } = require("./src/nudge-buttons.js");
const edgesModule  = require("./src/features/edges.js");
const edgeCache    = require("./src/features/cache.js");
const drawModule   = require("./src/preview/draw.js");
const { createImagePresenter } = require("./src/preview/image-presenter.js");
const { toImageBlobFrame } = require("./src/preview/image-blob-frame.js");
const applyModule  = require("./src/apply.js");
const { IDENTITY } = require("./src/transform.js");
const { documentPixels } = require("./src/features/document-pixels.js");
const { createPhotoshopAdapter } = require("./src/lenticulate/photoshop.js");
const { createLenticulatePanel } = require("./src/lenticulate/panel.js");
const { createPitchPanel } = require("./src/pitch/panel.js");

// ---------------------------------------------------------------------------
// Panel lifecycle (entrypoints)
// ---------------------------------------------------------------------------

let domReady = false;

entrypoints.setup({
  panels: {
    vanilla: {
      show() {
        // If DOM is already ready, react to document switches.
        if (domReady) _showActiveView();
      },
      hide() {
        if (domReady) _hideActiveView();
      },
    },
  },
});

// ---------------------------------------------------------------------------
// Module-level session state
// ---------------------------------------------------------------------------

// Pair navigation
let currentPairIndex = 0;
let cancelNudgeRepeat = () => {};

// Layer / pair data
let availableLayers  = []; // filtered layers from the checklist's doc
let loadedLayers     = []; // confirmed set, bottom-to-top stack order
let pairs            = []; // consecutive { bottom, top } objects

// Pair transforms are stored on their moving layer. Translation is in preview pixels.
let transformsByLayer = {};
let applyingTransforms = false;
let transformsNeedReload = false;
// What Apply last wrote, so Lenticulate can tell applied changes from new ones.
let appliedTransforms = {};
let applyIncomplete = false;

// Scale-link toggle (uniform scaling by default)
let scaleLinked = true;

// Document tracking
let checklistDocId  = null; // doc whose layers are currently shown in the checklist
let loadedDocId     = null; // doc whose layers were loaded (null = nothing loaded)
let loadedDocName   = "";   // display name for warnings
let loadedDocSize   = null;

// ---------------------------------------------------------------------------
// Status / label helpers  (safe to call before and after DOMContentLoaded)
// ---------------------------------------------------------------------------

// The header is shared. Each view keeps its own text, so work that finishes in
// the background cannot overwrite what the visible view is saying.
let activeView = "align";
const viewText = { align: {}, lenticulate: {}, pitch: {} };

function _setViewText(view, id, value) {
  viewText[view][id] = value;
  if (view !== activeView) return;
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function setStatus(msg) {
  _setViewText("align", "statusText", msg);
  console.log("[STATUS]", msg);
}

/** Refresh the header's doc name/dimensions readout (inert display only). */
function _updateDocInfo() {
  let info = "No document loaded.";
  try {
    const doc = app.activeDocument;
    const dims = doc && getActiveDocDimensions();
    if (doc) info = dims ? `${doc.name} · ${dims.width}×${dims.height}` : doc.name;
  } catch (e) {
    // No active document.
  }
  _setViewText("align", "docInfo", info);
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
  return transformsByLayer[layerId] || IDENTITY;
}

function _setTransform(layerId, t) {
  // Reject invalid transforms outright: a NaN/zero/negative value would make
  // every edge pixel clip out and blank the preview mid-drag.
  if (!Number.isFinite(t.tx) || !Number.isFinite(t.ty) ||
      !Number.isFinite(t.sx) || t.sx <= 0 ||
      !Number.isFinite(t.sy) || t.sy <= 0 || !Number.isFinite(t.angle)) {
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
  if (applyingTransforms) return;
  const containerEl = document.getElementById("layerChecklist");
  const checked = uiModule.getCheckedLayerInfos(containerEl);

  if (checked.length < 2) {
    setStatus("Please check at least 2 layers to create a pair.");
    return;
  }
  _clearPreview();

  // Reverse DOM order (top-to-bottom) → bottom-to-top stack order.
  loadedLayers = checked.slice().reverse();
  const sessionLayers = loadedLayers;
  pairs        = layersModule.buildPairs(loadedLayers);
  currentPairIndex = 0;
  transformsByLayer = {};
  transformsNeedReload = false;
  appliedTransforms = {};
  applyIncomplete = false;
  edgeCache.clear();

  // Lock the plugin to this document.
  try {
    const doc = app.activeDocument;
    loadedDocId   = doc ? doc.id   : null;
    loadedDocName = doc ? doc.name : "";
    loadedDocSize = getActiveDocDimensions();
  } catch (e) {
    loadedDocId = null;
    loadedDocName = "";
    loadedDocSize = null;
  }

  _syncTransformControls(IDENTITY);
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
  if (sessionLayers !== loadedLayers || !_previewVisible) return;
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

  if (!docDims) throw new Error("Cannot determine the document's preview grid.");
  const targetSize = _computeTargetSize(docDims.width, docDims.height, 512);
  const canvasBounds = { left: 0, top: 0, right: docDims.width, bottom: docDims.height };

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
      sourceBounds:  canvasBounds,
      targetSize:    targetSize,
      colorSpace:    "RGB",
      componentSize: 8,
      applyAlpha:    true,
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
  let rawData;
  try {
    const rawBuffer = await imageData.getData();
    rawData = (rawBuffer instanceof Uint8Array) ? rawBuffer : new Uint8Array(rawBuffer);
  } finally {
    imageData.dispose();
  }
  console.log(
    `[REAL] rawData length=${rawData.length} ` +
    `(expected ${w * h * 3} for RGB); imageData disposed=true`
  );

  const numChannels = Math.round(rawData.length / (w * h));
  if (!rawData.length || rawData.length !== w * h * 3) {
    throw new Error(`getPixels returned unexpected pixel data: ${w}×${h} bytes=${rawData.length}`);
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
    console.warn(`[REAL] Sampled pixel values are flat (value=${minV}).`);
  }
  setStatus(`Pixels: ${pixelInfo}`);

  // [REAL] 4. Edge computation result
  const TOP_PERCENT = 0.05;
  const pixels = documentPixels(
    rawData, w, h, result.sourceBounds || canvasBounds, result.level || 0, docDims, targetSize
  );
  const edges = edgesModule.computeEdges(pixels, targetSize.width, targetSize.height, TOP_PERCENT);
  const edgeCt = edges.filter(Boolean).length;
  const edgePct = (100 * edgeCt / edges.length).toFixed(2);
  console.log(`[REAL] Computed ${edgeCt} edge pixels (${edgePct}%).`);
  return { w: targetSize.width, h: targetSize.height, edges };
}

/** Compute target size with longest-side = maxLongSide, preserving aspect ratio. */
function _computeTargetSize(docW, docH, maxLongSide) {
  maxLongSide = Math.min(maxLongSide, Math.max(docW, docH));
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
function _updateCanvasDisplaySize(canvas, mapW, mapH, stack) {
  if (!canvas || !canvas.style || !mapW || !mapH) return;

  // Fit within #previewPane on BOTH axes (it's a fixed flex cell now, not a
  // flow container, so height is just as constrained as width).
  let availW = mapW;
  let availH = mapH;
  const parent = stack ? stack.parentElement : canvas.parentElement;
  if (parent && parent.clientWidth > 0 && parent.clientHeight > 0) {
    availW = parent.clientWidth - 4;
    availH = parent.clientHeight - 4;
  }

  const scale = Math.min(1, availW / mapW, availH / mapH);
  const displayW = Math.max(1, Math.round(mapW * scale));
  const displayH = Math.max(1, Math.round(mapH * scale));
  const sizedElement = stack || canvas;
  const widthStyle = `${displayW}px`;
  const heightStyle = `${displayH}px`;
  if (sizedElement.style.width === widthStyle && sizedElement.style.height === heightStyle) return;
  sizedElement.style.width = widthStyle;
  sizedElement.style.height = heightStyle;

  console.log(
    `[REAL] canvas sizing: intrinsic=${canvas.width}×${canvas.height} ` +
    `map=${mapW}×${mapH} display=${displayW}×${displayH}px (avail=${availW}×${availH}px)`
  );
}

// ---------------------------------------------------------------------------
// Redraw scheduling — coalesce rapid slider/nudge events into one redraw.
// ---------------------------------------------------------------------------

let _previewPresenter = null;
let _previewVisible = true;
let _previewSessionKey = null;
let _pairRenderGeneration = 0;
let _lastPreviewLog = 0;
let _lastPreviewFrame = null;

const previewErrorStatus = "Preview image failed to load; previous frame retained.";

/** Turn a packed RGB frame into an image URL the panel can show. */
function _createFrameURL(frame, colorProfile) {
  if (typeof ImageBlob !== "function" || typeof URL.createObjectURL !== "function") {
    throw new Error("This Photoshop host does not support the image preview API.");
  }
  const blobFrame = toImageBlobFrame(frame);
  // Photoshop 27.11 accepts Uint8Array here, despite the reference's
  // ArrayBuffer signature. This exact input was probed in the host.
  // The macOS 27.11 visual probe rendered correctly with [A,R,G,B] bytes
  // while the declared ImageBlob format remained RGBA; this is empirical.
  const blob = new ImageBlob(blobFrame.data, {
    type: "image/uncompressed", width: blobFrame.width, height: blobFrame.height,
    colorSpace: "RGB", pixelFormat: "RGBA", components: 4,
    componentSize: 8, hasAlpha: true, colorProfile,
  });
  return URL.createObjectURL(blob);
}

const _presenterHost = {
  loadTimeoutMs: 5000,
  revokeURL: url => URL.revokeObjectURL(url),
  requestFrame: callback => typeof requestAnimationFrame === "function"
    ? requestAnimationFrame(callback) : setTimeout(callback, 16),
  cancelFrame: handle => typeof cancelAnimationFrame === "function"
    ? cancelAnimationFrame(handle) : clearTimeout(handle),
};

function _getPreviewPresenter() {
  if (_previewPresenter) return _previewPresenter;
  const images = ["previewImageA", "previewImageB"].map(id => document.getElementById(id));
  if (images.some(image => !image)) throw new Error("Preview image elements are missing.");
  _previewPresenter = createImagePresenter({
    images,
    ..._presenterHost,
    createURL: frame => _createFrameURL(frame, "sRGB IEC61966-2.1"),
    onFrame(info) {
      // Load + visibility switch is not a measurement of native presentation.
      _lastPreviewFrame = info;
      if (viewText.align.statusText === previewErrorStatus &&
          info.generation === _previewPresenter.getStats().latestGeneration) {
        setStatus("Preview updated.");
      }
      const now = Date.now();
      if (now - _lastPreviewLog >= 1000 || (info.meta && info.meta.trigger === "release")) {
        _lastPreviewLog = now;
        console.log(`[PREVIEW-IMAGE] ${JSON.stringify(info)}`);
      }
    },
    onError(error, info) {
      console.error("[PREVIEW-IMAGE] frame failed", error, info);
      if (info.generation === _previewPresenter?.getStats().latestGeneration) {
        setStatus(previewErrorStatus);
      }
    },
  });
  return _previewPresenter;
}

function _clearPreview() {
  cancelNudgeRepeat();
  _pairRenderGeneration++;
  _previewSessionKey = null;
  _lastPreviewFrame = null;
  if (_previewPresenter) _previewPresenter.reset();
}

function _disposePreview() {
  _clearPreview();
  if (_previewPresenter) _previewPresenter.dispose();
  _previewPresenter = null;
}

// Input state updates immediately. The presenter coalesces work to animation
// frames and keeps one load in flight plus only the latest pending transform.
function deferPreviewRedraw() {
  return schedulePreviewRedraw({ trigger: "input" });
}

function _finalizePreviewRedraw(source) {
  return schedulePreviewRedraw({ trigger: source });
}

function schedulePreviewRedraw(reason) {
  return _redrawCurrent(reason || { trigger: "unspecified" });
}

/** Queue a snapshot built entirely from cached edge data. No Photoshop calls. */
function _redrawCurrent(reason) {
  if (!_previewVisible) return { status: "panel-hidden" };
  const pair = pairs[currentPairIndex];
  if (!pair) {
    _clearPreview();
    return { status: "placeholder" };
  }
  const bottomEntry = edgeCache.get(pair.bottom.id);
  const topEntry = edgeCache.get(pair.top.id);
  if (!bottomEntry || !topEntry) return { status: "edge-cache-miss" };

  try {
    const presenter = _getPreviewPresenter();
    const key = `${loadedDocId}:${pair.bottom.id}:${pair.top.id}`;
    if (key !== _previewSessionKey) {
      presenter.reset(); // Old-pair loads must not appear in the new session.
      _previewSessionKey = key;
    }
    const transform = { ...getTransform(pair.top.id) };
    const meta = {
      ...(reason || {}), pair: currentPairIndex + 1,
      bottomLayerId: pair.bottom.id, topLayerId: pair.top.id,
      transform, requestedAt: Date.now(),
    };
    const generation = presenter.request(
      () => drawModule.buildPairFrame(bottomEntry, topEntry, transform, bottomEntry.w, bottomEntry.h),
      meta
    );
    return { status: "image-frame-requested", generation, ...meta };
  } catch (error) {
    console.error("[PREVIEW-IMAGE] request failed", error);
    setStatus(error.message || "Preview request failed — see console.");
    return { status: "image-request-error", message: error.message };
  }
}

// Compact diagnostics intentionally exclude pixel buffers and do not claim
// that a completed image load has already reached the physical display.
window.__getPreviewDiagnostics = () => ({
  queue: _previewPresenter ? _previewPresenter.getStats() : null,
  lastLoadedFrame: _lastPreviewFrame,
});

// Run manually from the UXP Developer Tool console after loading a pair.
window.__benchmarkPreviewRenderers = function (iterations) {
  const pair = pairs[currentPairIndex];
  if (!pair) return { status: "no-pair-loaded" };
  const bottomEntry = edgeCache.get(pair.bottom.id);
  const topEntry = edgeCache.get(pair.top.id);
  if (!bottomEntry || !topEntry) return { status: "edge-cache-miss" };

  const canvas = document.createElement("canvas");
  canvas.width = bottomEntry.w;
  canvas.height = bottomEntry.h;
  let result;
  try {
    result = drawModule.benchmarkMovingLayer(
      canvas, bottomEntry, topEntry, getTransform(pair.top.id), iterations || 5
    );
  } catch (err) {
    result = { status: "benchmark-error", message: err.message || String(err) };
  }
  console.log(`[PREVIEW-BENCH] ${JSON.stringify(result)}`);
  return result;
};

/** Fetch edges (if not cached) then redraw. */
async function renderCurrentPair() {
  if (!_previewVisible) return;
  const renderGeneration = ++_pairRenderGeneration;
  const canvas = document.getElementById("previewCanvas");
  const referenceCanvas = document.getElementById("referenceCanvas");
  const previewStack = document.getElementById("previewStack");
  if (!canvas || !referenceCanvas || !previewStack) return;

  if (pairs.length === 0) {
    _clearPreview();
    return;
  }

  const pair = pairs[currentPairIndex];
  if (!pair) return;
  _syncTransformControls(getTransform(pair.top.id));
  const key = `${loadedDocId}:${pair.bottom.id}:${pair.top.id}`;
  if (_previewSessionKey !== null && key !== _previewSessionKey) {
    if (_previewPresenter) _previewPresenter.reset();
    _previewSessionKey = null;
  }

  // Ensure edges are cached (normally done by _precomputeAllEdges).
  // If a layer was somehow missed, fetch it now inside a modal.
  if (!edgeCache.has(pair.bottom.id) || !edgeCache.has(pair.top.id)) {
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

  // Pair navigation/refresh may have happened while fetching missing edges.
  if (renderGeneration !== _pairRenderGeneration || pair !== pairs[currentPairIndex]) return;

  const bottomEntry  = edgeCache.get(pair.bottom.id);
  const topEntry     = edgeCache.get(pair.top.id);
  const topTransform = getTransform(pair.top.id);

  // Keep hidden diagnostic canvases sized; only complete image frames are
  // displayed. CSS scales the two images through the shared stack.
  const refEntry = bottomEntry || topEntry;
  if (refEntry) {
    [referenceCanvas, canvas].forEach(layerCanvas => {
      if (layerCanvas.width !== refEntry.w || layerCanvas.height !== refEntry.h) {
        layerCanvas.width = refEntry.w;
        layerCanvas.height = refEntry.h;
      }
    });
    _updateCanvasDisplaySize(referenceCanvas, refEntry.w, refEntry.h, previewStack);
    const dimsEl = document.getElementById("canvasDims");
    if (dimsEl) dimsEl.textContent = `Preview: ${refEntry.w}×${refEntry.h}`;
  }

  // [REAL] preview input diagnostics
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

  schedulePreviewRedraw({ trigger: "pair-ready" });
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
  if (!appEl) return false;
  const bodyRect = document.body.getBoundingClientRect();
  const width  = Math.max(720, Math.round(bodyRect.width  || 0));
  const height = Math.max(520, Math.round(bodyRect.height || 0));
  const widthStyle = `${width}px`;
  const heightStyle = `${height}px`;
  if (appEl.style.width === widthStyle && appEl.style.height === heightStyle) return false;
  appEl.style.width = widthStyle;
  appEl.style.height = heightStyle;
  return true;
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
  window.addEventListener("resize", () => {
    if (!_sizeAppToPanel()) return;
    if (views[activeView].panel) { views[activeView].panel.onResize(); return; }
    const canvas = document.getElementById("previewCanvas");
    const stack = document.getElementById("previewStack");
    if (canvas && stack) {
      _updateCanvasDisplaySize(canvas, canvas.width, canvas.height, stack);
      schedulePreviewRedraw({ trigger: "panel-resize" });
    }
  });
  window.addEventListener("unload", _hideActiveView);
  _wireTabs();

  logActiveDocInfo();

  // ---- Pair navigation ----
  _wireButton("btnPrevPair", async () => {
    cancelNudgeRepeat();
    currentPairIndex = Math.max(0, currentPairIndex - 1);
    updatePairLabel();
    await renderCurrentPair();
  });

  _wireButton("btnNextPair", async () => {
    cancelNudgeRepeat();
    const maxIdx = pairs.length > 0 ? pairs.length - 1 : 0;
    currentPairIndex = Math.min(maxIdx, currentPairIndex + 1);
    updatePairLabel();
    await renderCurrentPair();
  });

  // ---- Nudge buttons ----
  // Step = 2 edge-map pixels (roughly 20–30 doc pixels for a ~5400-wide doc).
  const NUDGE = 2;
  cancelNudgeRepeat = wireNudgeButtons({
    document,
    window,
    step: NUDGE,
    nudge: _nudge,
    canRepeat: () => _previewVisible && !applyingTransforms && Boolean(pairs[currentPairIndex]),
  });

  _wireSlider("translateX", tx => _translateCurrentPair({ tx }));
  _wireSlider("translateY", ty => _translateCurrentPair({ ty }));

  // ---- Scale sliders ----
  _wireSlider("scaleX", (val) => {
    if (pairs.length === 0) return;
    if (!_isValidScale(val)) return;
    const layerId = pairs[currentPairIndex].top.id;
    const t = { ...getTransform(layerId), sx: val };
    if (scaleLinked) t.sy = val;
    _setTransform(layerId, t);
    _setSliderValLabels(t.sx, t.sy);
    deferPreviewRedraw();
  });

  _wireSlider("scaleY", (val) => {
    if (pairs.length === 0) return;
    if (!_isValidScale(val)) return;
    const layerId = pairs[currentPairIndex].top.id;
    const t = { ...getTransform(layerId), sy: val };
    if (scaleLinked) t.sx = val;
    _setTransform(layerId, t);
    _setSliderValLabels(t.sx, t.sy);
    deferPreviewRedraw();
  });

  _wireSlider("rotate", angle => {
    const pair = pairs[currentPairIndex];
    if (!pair || !Number.isFinite(angle)) return;
    _setTransform(pair.top.id, { ...getTransform(pair.top.id), angle });
    _setRotationLabel(angle);
    deferPreviewRedraw();
  });

  // ---- Scale link toggle ----
  _wireButton("btnScaleLink", () => {
    scaleLinked = !scaleLinked;
    const btn = document.getElementById("btnScaleLink");
    if (btn) {
      btn.setAttribute("aria-pressed", String(scaleLinked));
      btn.setAttribute("title", scaleLinked ? "Unlink X and Y scaling" : "Link X and Y scaling");
    }
    const bridge = document.getElementById("scaleLinkBridge");
    if (bridge) bridge.setAttribute("visibility", scaleLinked ? "visible" : "hidden");
    setStatus(`Scale: ${scaleLinked ? "uniform (linked)" : "free (unlinked)"}`);
  });

  _wireButton("btnResetPair", () => _resetAlignment(false));
  _wireButton("btnResetAll", () => _resetAlignment(true));

  // ---- Apply to document ----
  _wireButton("btnApply", _onApplyToDocument);

  // ---- Layer checklist buttons ----
  _wireButton("btnLoadLayers", onLoadSelectedLayers);

  _wireButton("btnRefreshLayers", () => {
    if (applyingTransforms) return;
    _clearPreview();
    // Clear loaded state and re-read the active document.
    loadedLayers      = [];
    pairs             = [];
    loadedDocId       = null;
    loadedDocName     = "";
    loadedDocSize     = null;
    currentPairIndex  = 0;
    transformsByLayer = {};
    transformsNeedReload = false;
    appliedTransforms = {};
    applyIncomplete = false;
    _syncTransformControls(IDENTITY);
    edgeCache.clear();
    uiModule.setLoadedInfo(0);
    updatePairLabel();
    refreshLayerList();
  });

  // ---- Initial render sequence ----
  updatePairLabel();
  refreshLayerList(); // reads active doc, sets final status message

  // The opaque stack is the placeholder until a complete image loads.
  _clearPreview();
});

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

// Stereo Align is wired in this file. The other views bring their own panel.
const views = {
  align: { tab: "tabAlign", parts: ["main", "appFooter"], panel: null },
  lenticulate: { tab: "tabLenticulate", parts: ["lentMain", "lentFooter"], panel: null },
  pitch: { tab: "tabPitch", parts: ["pitchMain", "pitchFooter"], panel: null },
};

function _showActiveView() {
  if (views[activeView].panel) { views[activeView].panel.onShow(); return; }
  _previewVisible = true;
  _checkDocumentChanged();
  renderCurrentPair();
}

function _hideActiveView() {
  if (views[activeView].panel) { views[activeView].panel.onHide(); return; }
  _previewVisible = false;
  _disposePreview(); // Also stops a held nudge.
}

function _selectView(view) {
  if (view === activeView) return;
  _hideActiveView();
  activeView = view;
  for (const name of Object.keys(views)) {
    const { tab, parts } = views[name];
    const selected = name === view;
    for (const id of parts) document.getElementById(id).style.display = selected ? "flex" : "none";
    document.getElementById(tab).setAttribute("aria-selected", String(selected));
    document.getElementById(`${tab}Wrap`).className = selected ? "tab tabActive" : "tab";
  }
  for (const id of ["statusText", "docInfo"]) {
    document.getElementById(id).textContent = viewText[view][id] || "";
  }
  _showActiveView();
}

/** What Lenticulate needs to know about alignment. It never changes any of it. */
function _alignState() {
  const same = (a, b) => ["tx", "ty", "sx", "sy", "angle"].every(key => a[key] === b[key]);
  const pending = loadedLayers.filter(({ id }) => {
    const transform = getTransform(id);
    return !same(transform, IDENTITY) && !same(transform, appliedTransforms[id] || IDENTITY);
  });
  return {
    documentId: loadedDocId, layerIds: loadedLayers.map(layer => layer.id),
    applying: applyingTransforms, incomplete: applyIncomplete, pending: pending.length > 0,
    revision: JSON.stringify(pending.map(({ id }) => [id, getTransform(id)])),
  };
}

async function _chooseSaveFile(name, extension) {
  const { localFileSystem } = uxp.storage;
  const entry = await localFileSystem.getFileForSaving(name, { types: [extension] });
  return entry && { entry, sessionToken: localFileSystem.createSessionToken(entry) };
}

/** One small file in the plugin's own data folder. */
const _pitchStore = {
  async read() {
    const folder = await uxp.storage.localFileSystem.getDataFolder();
    const file = (await folder.getEntries()).find(entry => entry.name === "pitch-test.json");
    return file ? file.read() : null;
  },
  async write(text) {
    const folder = await uxp.storage.localFileSystem.getDataFolder();
    await (await folder.createFile("pitch-test.json", { overwrite: true })).write(text);
  },
};

function _wireTabs() {
  if (!document.getElementById("lentMain")) return;
  const adapter = createPhotoshopAdapter(ps);
  const shared = view => ({
    document, window, adapter, chooseFile: _chooseSaveFile,
    setStatus: message => _setViewText(view, "statusText", message),
    setDocInfo: info => _setViewText(view, "docInfo", info),
    createPresenter: (ids, profile) => createImagePresenter({
      ..._presenterHost,
      images: ids.map(id => document.getElementById(id)),
      createURL: frame => _createFrameURL(frame, profile() || "sRGB IEC61966-2.1"),
      onError(error, info) {
        console.error(`[${view.toUpperCase()}] preview failed`, error, info);
        _setViewText(view, "statusText", "Preview image failed to load.");
      },
    }),
  });
  views.lenticulate.panel = createLenticulatePanel({
    ...shared("lenticulate"),
    listLayers: layersModule.fetchPermittedLayers,
    getAlignState: _alignState,
    showAlign: () => _selectView("align"),
  });
  views.pitch.panel = createPitchPanel({
    ...shared("pitch"),
    store: _pitchStore,
    useLpi: lpi => { if (views.lenticulate.panel.setLpi(lpi)) _selectView("lenticulate"); },
  });
  for (const view of Object.keys(views)) _wireButton(views[view].tab, () => _selectView(view));
}

// ---------------------------------------------------------------------------
// Internal wiring helpers
// ---------------------------------------------------------------------------

function _wireButton(id, handler) {
  const el = document.getElementById(id);
  if (!el) { console.warn(`[UI] Missing button #${id}`); return; }
  el.addEventListener("click", handler);
}

// Use integer Spectrum ranges to preserve decimal scale and rotation steps.
const sliderUnits = { scaleX: 200, scaleY: 200, rotate: 10 };

function _resetAlignment(allPairs) {
  if (applyingTransforms) return;
  const pair = pairs[currentPairIndex];
  if (!pair) { setStatus("No pair loaded."); return; }

  _clearPreview();
  if (allPairs) transformsByLayer = {};
  else delete transformsByLayer[pair.top.id];

  _syncTransformControls(IDENTITY);
  setStatus(allPairs ? "Reset all pair transforms." : "Reset current pair transform.");
  renderCurrentPair();
}

function _wireSlider(id, handler) {
  const slider = document.getElementById(id);
  if (!slider) { console.warn(`[UI] Missing slider #${id}`); return; }
  const units = sliderUnits[id] || 1;
  let lastInputValue;
  const update = () => {
    if (applyingTransforms) return;
    const raw = Number(slider.value);
    if (!Number.isFinite(raw)) return;
    handler(raw / units);
    lastInputValue = raw;
  };
  slider.addEventListener("input", update);
  slider.addEventListener("change", () => {
    // Some host interactions commit without a preceding input event.
    if (Number(slider.value) !== lastInputValue) update();
    lastInputValue = undefined;
    _finalizePreviewRedraw("release");
  });
}

function _setSliderValue(id, value) {
  const slider = document.getElementById(id);
  if (!slider) return;
  const raw = Math.round(value * (sliderUnits[id] || 1));
  // Do not write back to a native slider while it owns a live drag.
  if (Number(slider.value) !== raw) slider.value = raw;
}

function _translateCurrentPair(offset) {
  const pair = pairs[currentPairIndex];
  if (!pair || applyingTransforms) return;
  const transform = { ...getTransform(pair.top.id), ...offset };
  _setTransform(pair.top.id, transform);
  _setOffsetSliders(transform);
  deferPreviewRedraw();
}

function _nudge(dx, dy) {
  const pair = pairs[currentPairIndex];
  if (!pair) { setStatus("Load layers first."); return; }
  const { tx, ty } = getTransform(pair.top.id);
  const xLimit = Number(document.getElementById("translateX").getAttribute("max"));
  const yLimit = Number(document.getElementById("translateY").getAttribute("max"));
  _translateCurrentPair({
    tx: Math.min(xLimit, Math.max(-xLimit, tx + dx)),
    ty: Math.min(yLimit, Math.max(-yLimit, ty + dy)),
  });
}

function _setOffsetSliders({ tx, ty }) {
  _setSliderValue("translateX", tx);
  _setSliderValue("translateY", ty);
  document.getElementById("translateXVal").textContent = String(tx);
  document.getElementById("translateYVal").textContent = String(ty);
}

/** Update the inert fixed-width numeric readouts next to each scale slider. */
function _setSliderValLabels(sx, sy) {
  const valX = document.getElementById("scaleXVal");
  const valY = document.getElementById("scaleYVal");
  _setSliderValue("scaleX", sx);
  _setSliderValue("scaleY", sy);
  if (valX) valX.textContent = Number(sx).toFixed(2);
  if (valY) valY.textContent = Number(sy).toFixed(2);
}

function _setRotationLabel(angle) {
  _setSliderValue("rotate", angle);
  const label = document.getElementById("rotateVal");
  if (label) label.textContent = `${angle.toFixed(1)}°`;
}

function _syncTransformControls(transform) {
  const grid = loadedDocSize && _computeTargetSize(loadedDocSize.width, loadedDocSize.height, 512);
  for (const [id, dimension] of [["translateX", grid?.width], ["translateY", grid?.height]]) {
    const input = document.getElementById(id);
    const limit = dimension ? Math.max(2, Math.ceil(dimension / 2)) : 128;
    if (Number(input.getAttribute("max")) !== limit) {
      input.setAttribute("min", String(-limit));
      input.setAttribute("max", String(limit));
    }
  }
  for (const id of ["translateX", "translateY", "scaleX", "scaleY", "rotate"]) {
    const slider = document.getElementById(id);
    if (pairs.length) slider.removeAttribute("disabled");
    else slider.setAttribute("disabled", "");
  }
  _setOffsetSliders(transform);
  _setSliderValLabels(transform.sx, transform.sy);
  _setRotationLabel(transform.angle);
}

// ---------------------------------------------------------------------------
// Apply to Document
// ---------------------------------------------------------------------------

async function _onApplyToDocument() {
  if (applyingTransforms) return;
  if (transformsNeedReload) {
    setStatus("Reload layers before applying another alignment.");
    return;
  }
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
  if (!docDims || docDims.width !== loadedDocSize?.width || docDims.height !== loadedDocSize?.height) {
    setStatus("Document dimensions changed or are unavailable. Reload layers first.");
    return;
  }

  applyingTransforms = true;
  const submitted = { ...transformsByLayer };
  cancelNudgeRepeat();
  setStatus("Applying transforms…");
  try {
    const { applied, skipped, failed, blocked } = await applyModule.applyToDocument(
      loadedDocId, pairs, transformsByLayer, refEntry.w, refEntry.h, docDims.width, docDims.height
    );
    if (blocked) {
      setStatus(blocked);
      return;
    }
    transformsNeedReload = applied > 0;
    appliedTransforms = submitted;
    applyIncomplete = failed > 0;
    setStatus(
      `Applied ${applied}. Skipped ${skipped} (reference or identity).` +
      (failed ? ` Failed ${failed}; see console.` : "") +
      (transformsNeedReload ? " Reload layers before applying again." : "")
    );
  } catch (err) {
    console.error("[MAIN] applyToDocument error:", err);
    applyIncomplete = true; // Some layers may already have changed.
    setStatus(err.message || "Apply failed. See console for details.");
  } finally {
    applyingTransforms = false;
  }
}
