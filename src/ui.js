// src/ui.js
// DOM helpers, status updates, layer checklist rendering, and checklist reading.
// This module is purely UI — it does NOT touch Photoshop APIs directly.

"use strict";

// ---------------------------------------------------------------------------
// Low-level DOM helpers
// ---------------------------------------------------------------------------

/**
 * Get a DOM element by id, warn if missing (helps catch typos in index.html).
 */
function $(id) {
  const el = document.getElementById(id);
  if (!el) {
    console.warn(`[UI] Missing element with id="#${id}". Check index.html.`);
  }
  return el;
}

// ---------------------------------------------------------------------------
// Status / info labels
// ---------------------------------------------------------------------------

/**
 * Write a message to #statusText and echo it to the console.
 */
function setStatus(msg) {
  const el = $("statusText");
  if (el) el.textContent = msg;
  console.log("[STATUS]", msg);
}

/**
 * Update the "Loaded N layers" label below the Load button.
 * Pass count=0 to show the "none loaded" fallback.
 */
function setLoadedInfo(count) {
  const el = $("loadedInfo");
  if (!el) return;
  el.textContent = count > 0 ? `Loaded ${count} layer(s).` : "No layers loaded.";
}

/**
 * Update the pair navigation label.
 *
 * pairIndex  –  zero-based index of the current pair
 * pairs      –  array of { bottom: {id,name}, top: {id,name} }
 */
function updatePairLabel(pairIndex, pairs) {
  const el = $("pairLabel");
  if (!el) return;

  if (!pairs || pairs.length === 0) {
    el.textContent = "Pair: — (no layers loaded)";
    return;
  }

  const pair = pairs[pairIndex];
  if (!pair) {
    el.textContent = `Pair: — (index ${pairIndex} out of range)`;
    return;
  }

  // Human-friendly 1-based counting.
  el.textContent =
    `Pair ${pairIndex + 1}/${pairs.length}: ${pair.bottom.name} → ${pair.top.name}`;
}

// ---------------------------------------------------------------------------
// Layer checklist
// ---------------------------------------------------------------------------

/**
 * Render a scrollable checkbox list inside containerEl.
 *
 * layers  –  array of { id, name, kind } in TOP-TO-BOTTOM visual order
 *            (same order as Photoshop's Layers panel).
 *            All items are checked by default so the user can uncheck
 *            layers they want to exclude.
 *
 * Each checkbox carries data attributes:
 *   data-layer-id   — numeric Photoshop layer id
 *   data-layer-name — layer name string
 */
function renderLayerChecklist(layers, containerEl) {
  if (!containerEl) return;

  if (!layers || layers.length === 0) {
    containerEl.innerHTML =
      "<p class='layerListEmpty'>No compatible layers found in the active document.<br>"
      + "Open a document that has pixel or smart-object layers.</p>";
    return;
  }

  // Build one label+checkbox row per layer.
  // "[SO]" badge makes smart objects easy to spot.
  const html = layers
    .map((layer) => {
      const badge = layer.kind === "smartobject" ? " [SO]" : "";
      // Escape the name in case it contains HTML special characters.
      const safeName = _escapeHtml(layer.name);
      return (
        `<label class="layerItem">` +
        `<input type="checkbox" class="layerCheckbox"` +
        ` data-layer-id="${layer.id}"` +
        ` data-layer-name="${_escapeAttr(layer.name)}"` +
        ` checked />` +
        // UXP dims the text right after a checkbox, so give it nothing to dim.
        `<span></span>` +
        `<span class="layerName">${safeName}${badge}</span>` +
        `</label>`
      );
    })
    .join("");

  containerEl.innerHTML = html;
  console.log(`[UI] renderLayerChecklist: rendered ${layers.length} item(s).`);
}

/**
 * Read which layer rows are currently checked.
 *
 * Returns an array of { id: Number, name: String } in DOM order
 * (top-to-bottom visual, matching the original Photoshop layer order).
 * The caller is responsible for reversing this to get bottom-to-top order.
 */
function getCheckedLayerInfos(containerEl) {
  if (!containerEl) return [];

  const checked = containerEl.querySelectorAll("input.layerCheckbox:checked");
  const result = [];
  checked.forEach((cb) => {
    result.push({
      id: Number(cb.dataset.layerId),
      name: cb.dataset.layerName,
    });
  });
  return result;
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

function _escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function _escapeAttr(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;");
}

module.exports = {
  $,
  setStatus,
  setLoadedInfo,
  updatePairLabel,
  renderLayerChecklist,
  getCheckedLayerInfos,
};
