// src/features/cache.js
// In-memory cache: layerId (Number) → { w, h, edges: Uint8Array }
//
// Each edge map is ~256 KB for 512×512. With 40 layers that is ~10 MB —
// well within UXP panel memory limits.

"use strict";

const _store = Object.create(null); // plain dictionary, no prototype

function has(layerId) {
  return String(layerId) in _store;
}

function get(layerId) {
  return _store[String(layerId)] || null;
}

function set(layerId, w, h, edges) {
  _store[String(layerId)] = { w, h, edges };
}

/** Remove all cached entries (call when loading a new document or layer set). */
function clear() {
  const keys = Object.keys(_store);
  keys.forEach(k => delete _store[k]);
  console.log(`[CACHE] Cleared ${keys.length} edge map(s).`);
}

module.exports = { has, get, set, clear };
