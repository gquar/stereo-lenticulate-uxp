"use strict";

const { createControls } = require("../panel-controls.js");
const { fieldText, readField, setUnit } = require("../lenticulate/print-fields.js");
const { parsePositive } = require("../lenticulate/numbers.js");
const { samplingDensity } = require("../lenticulate/axis.js");
const { buildPreview } = require("../lenticulate/preview.js");
const { layoutTarget, drawTarget, drawPreview } = require("./target.js");
const { defaults, targetSettings, toText, fromText } = require("./settings.js");

const SETTLE_DELAY_MS = 400;
const FIELDS = {
  pitchCenter: "center", pitchStep: "step", pitchBands: "bands",
  pitchWidth: "width", pitchHeight: "height", pitchPpi: "ppi", pitchReading: "reading",
};

/** Wire the Pitch Test view. It makes test targets and never reads artwork. */
function createPitchPanel(options) {
  const { document, adapter, createPresenter, chooseFile, setStatus, setDocInfo, useLpi, store } = options;
  const $ = id => document.getElementById(id);
  const { show, enable, onPress, choose, wireTip, fitter } = createControls($);
  const fit = fitter("pitchPane", "pitchStack", 1);
  const text = (id, value) => { $(id).textContent = value; };

  let state = defaults();
  let visible = false;
  let working = false;
  let presenter = null;
  let preview = null; // { key, image }
  let made = null; // The last target put in Photoshop: { documentId, layerId, key }
  let format = "psd";
  let problem = null; // Message from the last refusal.
  let settleTimer = null;
  let saving = Promise.resolve();

  // ---- Settings ------------------------------------------------------------

  /** One flat view of the settings, so every field is read and shown the same way. */
  const flat = () => ({ ...state, ...state[state.mode] });

  function readFields() {
    const values = flat();
    for (const id of Object.keys(FIELDS)) readField(values, FIELDS[id], $(id).value);
    const { center, step } = values;
    for (const key of ["width", "height", "ppi", "bands", "reading"]) state[key] = values[key];
    state[state.mode] = { center, step };
  }

  function syncFields() {
    const values = flat();
    for (const id of Object.keys(FIELDS)) {
      const value = fieldText(values, FIELDS[id]);
      if ($(id).value !== value) $(id).value = value;
    }
    choose({ btnPitchWide: state.mode === "wide", btnPitchFine: state.mode === "fine" });
    choose({ btnPitchIn: state.unit === "in", btnPitchMm: state.unit === "mm" });
  }

  const validReading = () => {
    try { return Boolean(parsePositive(state.reading, "Best band")); } catch (_) { return false; }
  };

  function selectMode(mode, center) {
    state.mode = mode;
    if (center) state[mode].center = center;
    // A fine test starts from the band already read, or from the wide center.
    if (!state[mode].center) state[mode].center = validReading() ? state.reading : state.wide.center;
    changed();
  }

  /** Settings are final: show them with units, redraw, and remember them. */
  function changed() {
    clearTimeout(settleTimer);
    settleTimer = null;
    syncFields();
    render();
    drawImage();
    const text = toText(state);
    // One write at a time, so an older one cannot finish last.
    saving = saving.then(() => store.write(text)).catch(error => console.warn("[PITCH] settings not saved:", error));
  }

  function commitFields() {
    readFields();
    changed();
  }

  // ---- Work ------------------------------------------------------------------

  /** What the target would be now, or why it cannot be made. */
  function review() {
    try {
      const settings = targetSettings(state);
      const layout = layoutTarget(settings);
      const highest = layout.bands[layout.bands.length - 1].lpi;
      const density = samplingDensity({ lpi: highest, ppi: settings.ppi, frames: 2 });
      if (density.tooFewSamples) throw new RangeError("The resolution is too low to draw these stripes.");
      const size = { width: layout.width, height: layout.height, ppi: settings.ppi };
      return { settings, layout, density, size, key: JSON.stringify([size, layout.bands.map(band => band.lpi), layout.note]) };
    } catch (error) {
      return { blocker: error.message };
    }
  }

  async function run(status, task) {
    if (working) return;
    working = true;
    problem = null;
    setStatus(status);
    render();
    try {
      await task();
    } catch (error) {
      if (error.name !== "LenticulateError") console.error("[PITCH]", error);
      problem = error.message || String(error);
      setStatus(error.cancelled ? "Cancelled." : "Something needs attention.");
    } finally {
      working = false;
      render();
    }
  }

  function make() {
    const { settings, size, key, blocker } = review();
    if (blocker) return undefined;
    return run("Drawing the pitch test…", async () => {
      const result = await adapter.putTarget({ raster: drawTarget(settings), ppi: size.ppi, target: made });
      made = { documentId: result.documentId, layerId: result.layerId, key };
      setDocInfo(`${result.name} · ${result.width}×${result.height}`);
      setStatus(result.replaced ? "Pitch test updated." : "Pitch test ready. Print it at 100% scale.");
    });
  }

  function save() {
    const { documentId } = made;
    return run("Saving…", async () => {
      const file = await chooseFile(`pitch test.${format}`, format);
      if (!file) { setStatus("Save cancelled."); return; }
      await adapter.saveOutput({ documentId, format, ...file });
      setStatus(`Saved ${file.entry.name}.`);
    });
  }

  // ---- Screen ------------------------------------------------------------------

  function render() {
    const { layout, density, size, key, blocker } = review();
    const mm = state.unit === "mm";
    text("pitchRange", layout ? `${layout.bands[0].lpi} to ${layout.bands[layout.bands.length - 1].lpi} LPI` : "—");
    text("pitchOutput", layout
      ? `${layout.width} × ${layout.height} px · ${layout.actualWidth.toFixed(mm ? 2 : 3)} × ${layout.actualHeight.toFixed(mm ? 2 : 3)} ${state.unit}` : "—");
    text("pitchDensity", density ? `${density.pixelsPerLens.toFixed(2)} px per lens` : "—");

    const replaces = Boolean(size) && adapter.canReplaceTarget(made, size);
    const current = replaces && made.key === key;
    text("btnPitchMake", replaces ? "Update Target" : "Create Target");
    text("pitchSummary", working ? "Working…" : problem || blocker ||
      (current ? "Print this document from Photoshop at 100% scale."
        : replaces ? "Settings changed. Update the target before saving or printing."
          : made && size ? "This makes a new document." : "Ready to create."));
    enable("btnPitchMake", !working && !blocker);
    enable("btnPitchSave", !working && current);
    $("btnPitchMake").setAttribute("variant", current ? "secondary" : "cta");
    $("btnPitchSave").setAttribute("variant", current ? "cta" : "secondary");
    enable("btnPitchRefine", !working && validReading());
    enable("btnPitchUse", !working && validReading());
    for (const id of [...Object.keys(FIELDS), "btnPitchWide", "btnPitchFine", "btnPitchIn", "btnPitchMm", "pitchFormat"]) enable(id, !working);
  }

  function drawImage() {
    if (!visible) return;
    const { settings, key, blocker } = review();
    if (!blocker && (!preview || preview.key !== key)) {
      try {
        const raster = drawPreview(settings);
        preview = { key, image: buildPreview({ ...raster, components: 3, left: 0, top: 0 }, raster) };
      } catch (_) { /* The last image stays. The footer explains real problems. */ }
    }
    if (!preview) return;
    const { image } = preview;
    fit(image);
    if (!presenter) presenter = createPresenter(["pitchImageA", "pitchImageB"], () => undefined);
    presenter.request(() => image, { pitch: true });
  }

  function onShow() {
    visible = true;
    render();
    drawImage();
  }

  function onHide() {
    if (settleTimer) commitFields();
    visible = false;
    if (presenter) presenter.dispose();
    presenter = null;
  }

  const buttons = {
    btnPitchWide: () => selectMode("wide"),
    btnPitchFine: () => selectMode("fine"),
    btnPitchIn: () => { setUnit(state, "in"); changed(); },
    btnPitchMm: () => { setUnit(state, "mm"); changed(); },
    btnPitchRefine: () => selectMode("fine", state.reading),
    btnPitchUse: () => useLpi(state.reading),
    btnPitchMake: make,
    btnPitchSave: save,
  };
  for (const id of Object.keys(buttons)) {
    onPress(id, () => {
      if (working) return undefined;
      problem = null;
      commitFields();
      return buttons[id]();
    });
  }
  for (const id of Object.keys(FIELDS)) {
    $(id).addEventListener("input", () => {
      readFields(); // Typed text is kept exactly, so no pitch digits are lost.
      problem = null;
      render();
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => { settleTimer = null; drawImage(); }, SETTLE_DELAY_MS);
    });
    for (const type of ["change", "blur"]) $(id).addEventListener(type, () => { if (!working) commitFields(); });
  }
  for (const name of ["pitchBands", "pitchPrint", "pitchReading"]) wireTip(name, "pitchLeft");
  // The target may have been closed or resized in Photoshop since the last look.
  $("pitchFooter").addEventListener("pointerenter", render);
  $("pitchFormat").selectedIndex = 0;
  $("pitchFormat").addEventListener("change", () => {
    format = ["psd", "tif", "png"][$("pitchFormat").selectedIndex] || format;
  });

  setStatus("Print a pitch test to measure your lens sheet.");
  setDocInfo("");
  syncFields();
  render();
  const ready = Promise.resolve().then(() => store.read()).then(saved => {
    if (!saved) return;
    state = fromText(saved);
    syncFields();
    render();
    drawImage();
  }).catch(error => console.warn("[PITCH] settings not loaded:", error));

  return { onShow, onHide, onResize: () => drawImage(), ready };
}

module.exports = { createPitchPanel };
