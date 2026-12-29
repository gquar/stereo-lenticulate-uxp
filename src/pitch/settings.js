"use strict";

const { layoutTarget } = require("./target.js");

// The saved settings file. Together with the generator version printed on the
// target, it is enough to draw the same target again.
const VERSION = 1;
const LENGTHS = ["width", "height", "ppi", "bands"];

const defaults = () => ({
  unit: "in", width: "4", height: "6", ppi: "720", bands: "9",
  mode: "wide", wide: { center: "50", step: "0.25" }, fine: { center: "", step: "0.05" },
  reading: "",
});

/** The settings the target needs, with the chosen test's center and step. */
const targetSettings = state => ({
  unit: state.unit, width: state.width, height: state.height, ppi: state.ppi, bands: state.bands, ...state[state.mode],
});

const toText = state => JSON.stringify({ version: VERSION, ...state }, null, 2);

/** Read a settings file. Anything damaged or unknown gives the defaults. */
function fromText(text) {
  const state = defaults();
  let saved;
  try { saved = JSON.parse(text); } catch (_) { return state; }
  if (!saved || saved.version !== VERSION || !["wide", "fine"].includes(saved.mode)) return state;
  const string = (from, to, key) => { if (from && typeof from[key] === "string") to[key] = from[key]; };
  for (const key of [...LENGTHS, "unit", "reading"]) string(saved, state, key);
  for (const mode of ["wide", "fine"]) for (const key of ["center", "step"]) string(saved[mode], state[mode], key);
  state.mode = saved.mode;
  try { layoutTarget(targetSettings(state)); } catch (_) { return defaults(); }
  return state;
}

module.exports = { VERSION, defaults, targetSettings, toText, fromText };
