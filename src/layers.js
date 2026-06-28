// src/layers.js
// Fetches layers from the active Photoshop document, filters out
// unsupported types (adjustment, text), and builds consecutive pairs.
//
// Layer kinds we ALLOW (allowlist, ALL LOWERCASE — we lowercase layer.kind before comparing).
// Photoshop returns mixed-case strings like "smartObject"; we normalise both sides.
//
// "pixel"       = normal raster layer
// "normal"      = alternate string some PS builds return for raster
// "smartobject" = smart object (treated as rasterized for preview)
//
// Invisible layers are always skipped regardless of kind.
// Note: if you see unexpected layer types in the console, add them here.

"use strict";

const ps = require("photoshop");
const app = ps.app;

// All entries must be lowercase — we compare against layer.kind.toLowerCase().
const ALLOWED_KINDS = ["pixel", "normal", "smartobject"];

// Public API
// ---------------------------------------------------------------------------

/**
 * Read ALL layers from the active document (recursing into groups) and return
 * only the permitted ones.
 *
 * Returns an array of { id, name, kind } in TOP-TO-BOTTOM visual order
 * (same order as Photoshop's Layers panel: index 0 = topmost layer).
 * Returns [] if there is no active document or something goes wrong.
 */
function fetchPermittedLayers() {
  try {
    const doc = app.activeDocument;
    if (!doc) {
      console.log("[LAYERS] fetchPermittedLayers: no active document.");
      return [];
    }

    const result = [];
    _collectLayers(doc.layers, result);

    console.log(
      `[LAYERS] fetchPermittedLayers: found ${result.length} permitted layer(s) (top-to-bottom order).`
    );
    result.forEach((l, i) =>
      console.log(`  [${i}] id=${l.id}  kind="${l.kind}"  name="${l.name}"`)
    );

    return result;
  } catch (err) {
    console.error("[LAYERS] fetchPermittedLayers error:", err);
    return [];
  }
}

/**
 * Build consecutive pairs from a LOADED layer list.
 *
 * loadedLayers  –  array of { id, name } in BOTTOM-TO-TOP stack order.
 *                  loadedLayers[0] is the bottommost (background-side) layer.
 *
 * Returns an array of { bottom: {id,name}, top: {id,name} }.
 * For N loaded layers you get N-1 pairs.
 */
function buildPairs(loadedLayers) {
  const pairs = [];
  for (let i = 0; i < loadedLayers.length - 1; i++) {
    pairs.push({
      bottom: loadedLayers[i],
      top: loadedLayers[i + 1],
    });
  }
  console.log(`[LAYERS] buildPairs: ${pairs.length} pair(s) built.`);
  pairs.forEach((p, i) =>
    console.log(`  Pair ${i}: bottom="${p.bottom.name}" (id=${p.bottom.id}) → top="${p.top.name}" (id=${p.top.id})`)
  );
  return pairs;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Recursively walk a LayerSet (array-like) and push permitted layers into result.
 * Layers within groups are collected in the same visual top-to-bottom order
 * that Photoshop uses.
 */
function _collectLayers(layerSet, result) {
  // layerSet is a Photoshop LayerSet — iterate with a plain for loop for safety.
  for (let i = 0; i < layerSet.length; i++) {
    const layer = layerSet[i];
    const kind = (layer.kind || "").toString().toLowerCase();

    if (kind === "group") {
      // Recurse into group — it may contain pixel/SO layers.
      if (layer.layers) {
        _collectLayers(layer.layers, result);
      }
    } else if (ALLOWED_KINDS.includes(kind)) {
      // Skip invisible layers regardless of kind.
      if (layer.visible === false) {
        console.log(`[LAYERS] Skipping invisible layer "${layer.name}" (kind="${layer.kind}")`);
      } else {
        result.push({ id: layer.id, name: layer.name, kind });
      }
    } else {
      // Log what we skip so the developer can confirm the kind string.
      console.log(`[LAYERS] Skipping layer "${layer.name}" (kind="${layer.kind}")`);
    }
  }
}

module.exports = { fetchPermittedLayers, buildPairs };
