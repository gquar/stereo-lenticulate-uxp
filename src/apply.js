"use strict";

const ps = require("photoshop");
const { layerTransforms, transformPoint } = require("./transform.js");

async function applyToDocument(documentId, pairs, transformsByLayer, mapWidth, mapHeight, docWidth, docHeight) {
  const operations = layerTransforms(pairs, transformsByLayer, mapWidth, mapHeight, docWidth, docHeight);
  let applied = 0;
  let skipped = 1; // The bottom reference stays fixed.
  let failed = 0;
  let blocked = null;

  await ps.core.executeAsModal(async () => {
    const doc = ps.app.activeDocument;
    if (doc?.id !== documentId || doc.width !== docWidth || doc.height !== docHeight) {
      blocked = "The loaded document or its dimensions changed. Reload layers first.";
      return;
    }
    if (doc.selection.bounds) {
      blocked = "Deselect the active pixel selection before applying.";
      return;
    }

    for (const { layer, matrix } of operations) {
      const { a, b, c, d, x, y } = matrix;
      const epsilon = 1e-10;
      const onlyTranslation = Math.abs(a - 1) < epsilon && Math.abs(d - 1) < epsilon &&
        Math.abs(b) < epsilon && Math.abs(c) < epsilon;
      if (onlyTranslation && Math.abs(x) < 0.5 && Math.abs(y) < 0.5) {
        skipped++;
        continue;
      }

      try {
        const targetLayer = findLayerById(doc.layers, layer.id);
        if (!targetLayer) throw new Error("Layer is no longer in the loaded document.");

        const command = onlyTranslation
          ? moveDescriptor(x, y)
          : transformDescriptor(targetLayer.boundsNoEffects, matrix);
        const results = await ps.action.batchPlay([selectDescriptor(layer.id), command], {});
        const error = results.find(result => result?._obj === "error");
        if (error) throw new Error(error.message || "Photoshop rejected the transform.");
        applied++;
      } catch (error) {
        failed++;
        console.error(`[APPLY] Failed for "${layer.name}" (id=${layer.id}):`, error);
      }
    }
  }, { commandName: "Stereo Layer Align — Apply Transforms" });

  return { applied, skipped, failed, blocked };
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

const currentLayer = [{ _ref: "layer", _enum: "ordinal", _value: "targetEnum" }];

function pixels(value) { return { _unit: "pixelsUnit", _value: value }; }

function moveDescriptor(x, y) {
  return {
    _obj: "move",
    _target: currentLayer,
    to: { _obj: "offset", horizontal: pixels(x), vertical: pixels(y) },
  };
}

function transformDescriptor({ left, top, right, bottom }, matrix) {
  if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) {
    throw new Error("Layer has no usable pixel bounds.");
  }
  // Send four corners so Photoshop resamples once even if composition included
  // shear. The document-space corners incorporate the preview's centre pivot.
  const corners = [[left, top], [right, top], [right, bottom], [left, bottom]];
  return {
    _obj: "transform",
    rectangle: [left, top, right, bottom].map(pixels),
    quadrilateral: corners.flatMap(([x, y]) => transformPoint(matrix, x, y)).map(pixels),
    _options: { dialogOptions: "dontDisplay" },
  };
}

function selectDescriptor(layerId) {
  return {
    _obj: "select",
    _target: [{ _ref: "layer", _id: layerId }],
    makeVisible: false,
  };
}

module.exports = { applyToDocument, findLayerById };
