// src/apply.js
// Applies accumulated pairwise transforms to the Photoshop document layers.
// All moves are wrapped in a single executeAsModal call → one history state.
//
// Cumulative transform for layer i (0-based, bottom-to-top):
//   Layer 0 (bottom reference): identity — not touched.
//   Layer i: composition of pair 0 through pair i-1.
//     Translation: cumTx += pair[p].tx  (additive, approximation valid for small shifts)
//     Scale:       cumSx *= pair[p].sx  (multiplicative)
//
// Coordinate conversion (edge-map pixels → document pixels):
//   txDoc = cumTx * (docW / edgeMapW)
//   tyDoc = cumTy * (docH / edgeMapH)

"use strict";

const ps  = require("photoshop");
const app = ps.app;

/**
 * Apply cumulative transforms to the document.
 *
 * @param {Array}  loadedLayers      - [{id, name}] in bottom-to-top order
 * @param {Array}  pairs             - [{bottom, top}] consecutive pairs
 * @param {Object} transformsByLayer - { [layerId]: {tx, ty, sx, sy} } (edge-map units)
 * @param {number} edgeMapW          - edge-map width  (pixels)
 * @param {number} edgeMapH          - edge-map height (pixels)
 * @param {number} docW              - document width  (pixels)
 * @param {number} docH              - document height (pixels)
 * @returns {Promise<{applied: number, skipped: number}>}
 */
async function applyToDocument(
  loadedLayers, pairs, transformsByLayer,
  edgeMapW, edgeMapH, docW, docH
) {
  if (loadedLayers.length < 2 || pairs.length === 0) {
    return { applied: 0, skipped: 0 };
  }

  const scaleX = docW / edgeMapW;
  const scaleY = docH / edgeMapH;

  // Compute the cumulative document-pixel transform for each layer.
  const ops = loadedLayers.map((layer, i) => {
    let cumTx = 0, cumTy = 0, cumSx = 1, cumSy = 1;
    for (let p = 0; p < i; p++) {
      const t = transformsByLayer[pairs[p].top.id] || { tx: 0, ty: 0, sx: 1, sy: 1 };
      cumTx += t.tx;
      cumTy += t.ty;
      cumSx *= t.sx;
      cumSy *= t.sy;
    }
    return {
      id:    layer.id,
      name:  layer.name,
      txDoc: cumTx * scaleX,
      tyDoc: cumTy * scaleY,
      sx:    cumSx,
      sy:    cumSy,
    };
  });

  let applied = 0, skipped = 0;

  await ps.core.executeAsModal(async () => {
    for (const op of ops) {
      const isIdentity = (
        Math.abs(op.txDoc) < 0.5 &&
        Math.abs(op.tyDoc) < 0.5 &&
        Math.abs(op.sx - 1) < 0.0001 &&
        Math.abs(op.sy - 1) < 0.0001
      );
      if (isIdentity) { skipped++; continue; }

      const hasScale = (Math.abs(op.sx - 1) > 0.0001 || Math.abs(op.sy - 1) > 0.0001);

      console.log(
        `[APPLY] "${op.name}" (id=${op.id}): ` +
        `tx=${op.txDoc.toFixed(1)}px ty=${op.tyDoc.toFixed(1)}px ` +
        `sx=${op.sx.toFixed(4)} sy=${op.sy.toFixed(4)}`
      );

      try {
        if (hasScale) {
          await _transformLayer(op.id, op.txDoc, op.tyDoc, op.sx, op.sy);
        } else {
          await _moveLayer(op.id, op.txDoc, op.tyDoc);
        }
        applied++;
      } catch (err) {
        console.error(`[APPLY] Failed for "${op.name}" (id=${op.id}):`, err);
        // Continue with remaining layers rather than aborting.
      }
    }
  }, { commandName: "Stereo Layer Align — Apply Transforms" });

  return { applied, skipped };
}

/**
 * Find a Photoshop layer object by numeric ID, searching recursively.
 * Returns the DOM Layer object or null if not found.
 *
 * @param {LayerSet} layerSet - doc.layers or a group's .layers
 * @param {number}   id       - Photoshop layer id
 */
function findLayerById(layerSet, id) {
  for (let i = 0; i < layerSet.length; i++) {
    const layer = layerSet[i];
    if (layer.id === id) return layer;
    if (layer.layers) {
      const found = findLayerById(layer.layers, id);
      if (found) return found;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// batchPlay helpers
// ---------------------------------------------------------------------------

/** Translate a layer by (txDoc, tyDoc) document pixels. */
async function _moveLayer(layerId, txDoc, tyDoc) {
  await ps.action.batchPlay([
    _selectDescriptor(layerId),
    {
      _obj: "move",
      _target: [{ _ref: "layer", _enum: "ordinal", _value: "targetEnum" }],
      to: {
        _obj: "offset",
        horizontal: { _unit: "pixelsUnit", _value: txDoc },
        vertical:   { _unit: "pixelsUnit", _value: tyDoc },
      },
    },
  ], { synchronousExecution: false });
}

/** Scale and translate a layer (free-transform centred on the layer's bounding box). */
async function _transformLayer(layerId, txDoc, tyDoc, sx, sy) {
  await ps.action.batchPlay([
    _selectDescriptor(layerId),
    {
      _obj: "transform",
      _target: [{ _ref: "layer", _enum: "ordinal", _value: "targetEnum" }],
      freeTransformCenterState: { _enum: "quadCenterState", _value: "QCSAverage" },
      offset: {
        _obj: "offset",
        horizontal: { _unit: "pixelsUnit", _value: txDoc },
        vertical:   { _unit: "pixelsUnit", _value: tyDoc },
      },
      width:  { _unit: "percentUnit", _value: sx * 100 },
      height: { _unit: "percentUnit", _value: sy * 100 },
      interfaceIconFrameDimmed: false,
    },
  ], { synchronousExecution: false });
}

/** batchPlay descriptor to select a layer by ID without making it visible. */
function _selectDescriptor(layerId) {
  return {
    _obj: "select",
    _target: [{ _ref: "layer", _id: layerId }],
    makeVisible: false,
  };
}

module.exports = { applyToDocument, findLayerById };
