"use strict";

const { createControls } = require("../panel-controls.js");
const { createSession } = require("./session.js");
const { buildPreview, drawCrop, resizeImage } = require("./preview.js");
const { moveCrop, resizeCrop } = require("./crop.js");
const { createLensView } = require("./lens.js");

const GRAB = 14; // Screen pixels around a corner that count as grabbing it.
const SETTLE_DELAY_MS = 500;
const TILT_STEPS = 200; // The tilt slider's range.

/**
 * Wire the Lenticulate view. Stereo Align is only consulted through
 * `getAlignState`, and only this module's own elements are changed.
 */
function createLenticulatePanel(options) {
  const {
    document, window, adapter, listLayers, getAlignState, showAlign, createPresenter,
    chooseFile, setStatus, setDocInfo,
  } = options;
  const session = createSession();
  const { state } = session;
  const $ = id => document.getElementById(id);
  const text = (id, value) => { $(id).textContent = value; };
  const { show, enable, onPress, choose, wireTip, fitter } = createControls($);
  const fit = fitter("lentPane", "lentStack", 1.5, size => showImage(size));

  let visible = false;
  let working = false;
  let presenter = null;
  let layers = []; // Checklist: { id, name, kind, checked, label }. Label 1 is the bottom layer.
  let reversed = false; // Frames run from the top layer down.
  let listedDoc = null;
  let result = null; // Last interlaced document: { documentId, name, preview, lens, labels, profile, key }
  let view = "frames"; // The left side: "frames", "interlaced" or "lens".
  let tilt = 0.5; // Where the print is seen from: 0 is the left, 1 the right.
  let format = "psd";
  let message = null; // { lines, action } from the last refusal
  let accepted = null; // Align warning the artist has already dismissed
  let settleTimer = null;
  let drag = null;

  const reviewed = () => Boolean(state.coverage);

  // ---- Frames ------------------------------------------------------------

  function refreshLayers() {
    session.clear();
    result = null; // It may belong to another document.
    view = "frames";
    if (presenter) presenter.reset();
    message = null;
    listedDoc = adapter.activeDocument();
    layers = listedDoc ? listLayers().slice().reverse()
      .map((layer, i) => ({ ...layer, checked: true, label: i + 1 })) : [];
    if (reversed) layers.reverse();
    const align = getAlignState();
    if (listedDoc && align.documentId === listedDoc.id && align.layerIds.length > 1 &&
        align.layerIds.every(id => layers.some(layer => layer.id === id))) {
      for (const layer of layers) layer.checked = align.layerIds.includes(layer.id);
    }
    setStatus(listedDoc ? "Choose the frames, then review them." : "Open a document with your prepared frames.");
    renderLayers();
    render();
  }

  function renderLayers() {
    const list = $("lentFrames");
    list.innerHTML = "";
    for (const layer of layers) {
      const row = document.createElement("label");
      row.className = "layerItem";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.className = "layerCheckbox";
      box.checked = layer.checked;
      box.addEventListener("change", () => {
        if (working) { box.checked = layer.checked; return; }
        layer.checked = box.checked;
        // A different set of frames needs its own opacity scan and crop.
        session.clear();
        view = "frames";
        if (presenter) presenter.reset();
        renderLayers();
        render();
      });
      const name = document.createElement("span");
      name.className = "layerName";
      name.textContent = `Frame ${layer.label}${layer.kind === "smartobject" ? " [SO]" : ""}`;
      row.setAttribute("title", `Layer: ${layer.name}`);
      // UXP dims the text right after a checkbox, so an empty element
      // takes the dimming instead of the name.
      row.appendChild(box);
      row.appendChild(document.createElement("span"));
      row.appendChild(name);
      list.appendChild(row);
    }
    if (!layers.length) {
      const empty = document.createElement("p");
      empty.className = "layerListEmpty";
      empty.textContent = "No compatible layers found.";
      list.appendChild(empty);
    }
  }

  const chosenIds = () => layers.filter(layer => layer.checked).map(layer => layer.id);

  function reverse() {
    if (working) return;
    reversed = !reversed;
    layers.reverse();
    session.reverse();
    renderLayers();
    render();
    drawFrame();
  }

  /** Name a problem's frame as the list does, with its layer to find it by. */
  function problemLine({ layerId, name, message: reason }) {
    const layer = layers.find(item => item.id === layerId);
    if (layer) return `Frame ${layer.label} (${layer.name}): ${reason}`;
    return (name ? `${name}: ` : "") + reason;
  }

  // ---- Stereo Align hand-off -----------------------------------------------

  /** Unapplied or partly applied alignment on this document, if any. */
  function alignWarning() {
    const target = state.doc || listedDoc;
    const align = getAlignState();
    if (!target || align.documentId !== target.id) return null;
    if (align.applying) return { key: "applying", lines: ["Stereo Align is still applying changes."] };
    if (align.incomplete) {
      return { key: `incomplete ${align.revision}`, lines: ["The last Apply did not finish for every layer. Check the layers in Photoshop before printing."] };
    }
    if (align.pending) {
      return { key: `pending ${align.revision}`, lines: ["Stereo Align has changes you have not applied. They will not be in the print."] };
    }
    return null;
  }

  const openWarning = () => {
    const warning = alignWarning();
    return warning && warning.key !== accepted ? warning : null;
  };

  // ---- Work ----------------------------------------------------------------

  async function run(status, task) {
    if (working) return undefined;
    working = true;
    message = null;
    setStatus(status);
    render();
    try {
      return await task();
    } catch (error) {
      if (error.name !== "LenticulateError") console.error("[LENTICULATE]", error);
      const problems = error.problems || [];
      message = {
        lines: problems.length ? problems.map(problemLine) : [error.message || String(error)],
      };
      setStatus(error.cancelled ? "Cancelled." : "Something needs attention.");
      return undefined;
    } finally {
      working = false;
      render();
    }
  }

  async function scan(documentId, layerIds) {
    const previews = [];
    const source = await adapter.scanSource(documentId, layerIds, (frame, i, doc) => {
      previews[i] = buildPreview(frame, doc);
    });
    const label = id => (layers.find(layer => layer.id === id) || {}).label;
    session.load({ ...source, frames: source.frames.map(frame => ({ ...frame, label: label(frame.id) })) }, previews);
    view = "frames";
    syncFields();
  }

  function reviewFrames() {
    if (openWarning() || !listedDoc) { render(); return undefined; }
    return run("Reading frames…", async () => {
      await scan(listedDoc.id, chosenIds());
      setStatus(`${state.frames.length} frames ready. Check the crop on each one.`);
    }).then(drawFrame);
  }

  /** Identifies exactly what would be interlaced now, or null if nothing can be. */
  function currentKey() {
    try { return state.crop && JSON.stringify(session.job()); } catch (_) { return null; }
  }
  const resultIsCurrent = () => Boolean(result) && result.key === currentKey();

  function interlace() {
    settleNow();
    if (openWarning() || session.review().blockers.length) { render(); return undefined; }
    return run("Interlacing…", async () => {
      const now = adapter.sourceStatus(state.doc.id);
      if (now && now.historyId !== state.historyId) {
        // Edited since the review: read it again and keep the crop if it holds.
        const before = JSON.stringify(state.crop);
        await scan(state.doc.id, state.frames.map(frame => frame.id));
        drawFrame();
        if (JSON.stringify(state.crop) !== before) {
          message = { lines: ["The source changed and so did the suggested crop. Check it, then interlace again."] };
          setStatus("Check the updated crop.");
          return;
        }
        if (session.review().blockers.length) { setStatus("The edited frames need attention."); return; }
      }
      const key = currentKey();
      const { print } = state;
      const lensPrint = { lpi: print.lpi, ppi: print.ppi, phase: print.phase, frames: state.frames.length };
      const labels = state.frames.map(frame => frame.label);
      let preview;
      let lens;
      let profile;
      const created = await adapter.interlace(session.job(), (raster, doc) => {
        preview = buildPreview({ ...raster, components: 3, left: 0, top: 0 }, raster);
        lens = createLensView(raster, lensPrint);
        profile = doc.profile;
      });
      result = { ...created, preview, lens, labels, profile, key };
      view = "interlaced";
      setTilt((Math.floor(labels.length / 2) + 0.5) / labels.length); // The middle of a frame, not a boundary.
      setStatus("Interlaced. Try Lens Preview, then choose Save As.");
    }).then(drawFrame);
  }

  function save() {
    if (!resultIsCurrent()) { render(); return undefined; }
    const target = result;
    return run("Saving…", async () => {
      const file = await chooseFile(`${target.name}.${format}`, format);
      if (!file) { setStatus("Save cancelled."); return; }
      await adapter.saveOutput({ documentId: target.documentId, format, ...file });
      setStatus(`Saved ${file.entry.name}.`);
    });
  }

  // ---- Settings --------------------------------------------------------------

  const fields = { lentWidth: "width", lentHeight: "height", lentPpi: "ppi", lentLpi: "lpi", lentPhase: "phase" };

  function syncFields() {
    for (const id of Object.keys(fields)) {
      const value = session.fieldText(fields[id]);
      if ($(id).value !== value) $(id).value = value;
    }
    choose({ btnLentIn: state.print.unit === "in", btnLentMm: state.print.unit === "mm" });
  }

  /** Dictation and accessibility tools can fill a field without an event. */
  function readFields() {
    for (const id of Object.keys(fields)) session.readField(fields[id], $(id).value);
  }

  function settleNow() {
    readFields();
    clearTimeout(settleTimer);
    settleTimer = null;
    const before = state.crop;
    session.settle();
    if (state.crop !== before) drawFrame();
    render();
  }

  function onField() {
    readFields(); // Typed text is kept exactly, so no pitch digits are lost.
    message = null;
    render();
    clearTimeout(settleTimer);
    settleTimer = setTimeout(settleNow, SETTLE_DELAY_MS);
  }

  /** Typing is finished: use it, and show the value with its unit again. */
  function commitFields() {
    settleNow();
    syncFields();
  }

  function useUnit(unit) {
    session.setUnit(unit);
    syncFields();
    settleNow();
  }

  function changeCrop(task) {
    if (working || !reviewed()) return;
    message = null;
    view = "frames";
    try {
      const problem = task();
      if (problem) message = { lines: [problem] };
    } catch (error) {
      message = { lines: [error.message] };
    }
    render();
    drawFrame();
  }

  // ---- Readouts ----------------------------------------------------------------

  const length = (pixels, ppi) => (pixels / ppi * (state.print.unit === "mm" ? 25.4 : 1)).toFixed(2);

  function render() {
    const warning = openWarning();
    const { output, density, resize, blockers, warnings } = session.review();
    const doc = state.doc || listedDoc;
    if (visible) {
      setDocInfo(doc ? `${doc.name} · ${doc.width}×${doc.height}` : "No document loaded.");
    }
    text("lentDocument", doc
      ? `${doc.width} × ${doc.height} px · ${length(doc.width, doc.ppi)} × ${length(doc.height, doc.ppi)} ${state.print.unit} · ` +
        `${Number(doc.ppi.toFixed(3))} PPI · ${doc.mode.replace("ColorMode", "")} ${doc.bits.replace("bitDepth", "")}-bit · ${doc.profile}`
      : "No document.");

    const printed = value => value.toFixed(output.unit === "mm" ? 2 : 3);
    text("lentOutput", output
      ? `${output.width} × ${output.height} px · ${printed(output.actualWidth)} × ${printed(output.actualHeight)} ${output.unit}` : "—");
    const percent = value => `${Number(value.toFixed(2))}%`;
    text("lentResize", !resize ? "—" : resize.unchanged ? "100%, pixels copied exactly"
      : `${percent(resize.x)}${Math.abs(resize.x - resize.y) >= 0.005 ? ` × ${percent(resize.y)}` : ""}, ${resize.upscaling ? "enlarged" : "reduced"}`);
    text("lentDensity", density && state.frames.length
      ? `${density.pixelsPerLens.toFixed(2)} px per lens, ${density.pixelsPerView.toFixed(2)} per view` : "—");

    const lines = warning ? warning.lines : message ? message.lines : [];
    const notice = $("lentNoticeText");
    notice.innerHTML = "";
    for (const line of lines) {
      const p = document.createElement("p");
      p.textContent = line;
      notice.appendChild(p);
    }
    show("lentNotice", lines.length > 0);
    show("lentNoticeActions", Boolean(warning) && warning.key !== "applying");

    const count = chosenIds().length;
    text("btnLentReview", reviewed() ? "Review Again" : "Review Frames");
    $("btnLentReview").setAttribute("variant", reviewed() ? "secondary" : "cta");
    enable("btnLentReview", !working && !warning && count > 1);
    enable("btnLentRefresh", !working);
    enable("btnLentReverse", !working && count > 1);
    $("btnLentReverse").className = reversed ? "toggle toggleOn" : "toggle";
    $("btnLentReverse").setAttribute("aria-pressed", String(reversed));
    const frame = state.frames[state.index];
    text("lentFrameLabel", frame ? `Frame ${frame.label}` : "Frame —");
    show("lentFrameNav", view === "frames");
    show("lentTilt", view === "lens");
    if (view === "lens") text("lentSeen", seenText());
    enable("btnLentPrev", state.index > 0);
    enable("btnLentNext", state.index < state.frames.length - 1);
    enable("btnLentPreview", Boolean(result));
    enable("btnLentLens", Boolean(result));
    for (const [id, name] of [["btnLentFrames", "frames"], ["btnLentPreview", "interlaced"], ["btnLentLens", "lens"]]) {
      $(id).className = view === name ? "viewSwitch viewSwitchOn" : "viewSwitch";
      $(id).setAttribute("aria-pressed", String(view === name));
    }
    enable("btnLentRestore", !working && reviewed() && state.crop !== state.suggestion);
    enable("btnLentExact", !working && reviewed() && Boolean(output) && !(resize && resize.unchanged));
    for (const id of [...Object.keys(fields), "btnLentIn", "btnLentMm"]) enable(id, !working);

    const current = resultIsCurrent();
    const hints = working ? ["Working…"] : [...blockers.slice(0, 1), ...warnings];
    if (!hints.length && !current) hints.push("Ready to interlace.");
    if (!working && !blockers.length && result && !current) hints.unshift("Settings changed. Interlace again before saving.");
    text("lentSummary", hints.join(" "));
    enable("btnLentInterlace", !working && !warning && !blockers.length);
    enable("btnLentSave", !working && current);
    // Highlight whichever step comes next.
    $("btnLentInterlace").setAttribute("variant", current ? "secondary" : "cta");
    $("btnLentSave").setAttribute("variant", current ? "cta" : "secondary");
    enable("lentFormat", !working);
  }

  // ---- Preview and crop box -----------------------------------------------------

  function drawFrame() {
    if (!visible || !(view === "frames" ? state.frames[state.index] : result)) return;
    showImage(fit(view === "frames" ? state.frames[state.index].preview : result.preview));
  }

  /** Draw at the size on screen. The host's own resizing leaves jagged edges. */
  function showImage(size) {
    const frame = state.frames[state.index];
    if (!size || !visible || !(view === "frames" ? frame : result)) return;
    if (!presenter) {
      presenter = createPresenter(["lentImageA", "lentImageB"], () => (view === "frames" ? state.doc || {} : result).profile);
    }
    if (view === "lens") {
      const { lens } = result;
      const position = tilt;
      presenter.request(() => lens.draw(position, size), { tilt: position });
    } else if (view === "interlaced") {
      const { preview } = result;
      presenter.request(() => resizeImage(preview, size), { interlaced: true });
    } else {
      const { crop, doc } = state;
      presenter.request(() => resizeImage(drawCrop(frame.preview, crop, doc), size), { frame: state.index + 1 });
    }
  }

  function showView(name) {
    view = result ? name : "frames";
    render();
    drawFrame();
  }

  function setTilt(position) {
    tilt = position;
    const raw = Math.round(position * TILT_STEPS);
    if (Number($("lentTiltSlider").value) !== raw) $("lentTiltSlider").value = raw;
  }

  /** The frames visible from this side, such as "Frame 2" or "Frames 2 + 3". */
  function seenText() {
    const seen = result.lens.shares(tilt)
      .map((share, i) => ({ share, label: result.labels[i] }))
      .sort((a, b) => b.share - a.share);
    const mixed = seen.filter(({ share }) => share >= 0.1).map(({ label }) => label).sort((a, b) => a - b);
    if (seen[0].share >= 0.9 || mixed.length === 1) return `Frame ${seen[0].label}`;
    return mixed.length > 3 ? "Mixed frames" : `Frames ${mixed.join(" + ")}`;
  }

  function onTilt() {
    const raw = Number($("lentTiltSlider").value);
    if (!result || view !== "lens" || !Number.isFinite(raw)) return;
    tilt = raw / TILT_STEPS;
    text("lentSeen", seenText());
    drawFrame();
  }

  function step(by) {
    const next = state.index + by;
    if (next < 0 || next >= state.frames.length) return;
    state.index = next;
    render();
    drawFrame();
  }

  function pointer(event) {
    const box = $("lentStack").getBoundingClientRect();
    return {
      x: (event.clientX - box.left) * state.doc.width / box.width,
      y: (event.clientY - box.top) * state.doc.height / box.height,
      grab: GRAB * state.doc.width / box.width,
    };
  }

  function startDrag(event) {
    if (working || drag || view !== "frames" || !state.crop || event.button !== 0 || event.isPrimary === false) return;
    settleNow();
    if (!state.crop) return;
    const at = pointer(event);
    const { crop } = state;
    const right = crop.left + crop.width;
    const bottom = crop.top + crop.height;
    let corner = null;
    // Keep the middle of a small box free for moving it.
    let nearest = Math.min(at.grab, crop.width / 4, crop.height / 4);
    for (const [name, x, y] of [["nw", crop.left, crop.top], ["ne", right, crop.top], ["sw", crop.left, bottom], ["se", right, bottom]]) {
      const distance = Math.max(Math.abs(at.x - x), Math.abs(at.y - y));
      if (distance <= nearest) { nearest = distance; corner = name; }
    }
    if (!corner && (at.x < crop.left || at.x > right || at.y < crop.top || at.y > bottom)) return;
    let aspect;
    try { aspect = session.output(); } catch (_) { return; }
    drag = { id: event.pointerId, at, crop, corner, aspect };
    if (event.preventDefault) event.preventDefault();
  }

  function moveDrag(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const { x, y } = pointer(event);
    const dx = x - drag.at.x;
    const dy = y - drag.at.y;
    const { crop, corner } = drag;
    if (!dx && !dy) return;
    session.setCrop(corner
      ? resizeCrop(crop, corner,
        (corner.includes("w") ? crop.left : crop.left + crop.width) + dx,
        (corner.includes("n") ? crop.top : crop.top + crop.height) + dy, drag.aspect, state.doc)
      : moveCrop(crop, dx, dy, state.doc));
    drawFrame();
  }

  function endDrag(event) {
    if (!drag || (event && event.pointerId !== drag.id)) return;
    drag = null;
    message = null;
    render(); // Full-resolution opacity is counted once, on release.
  }

  /** Take an LPI measured with the pitch test. */
  function setLpi(value) {
    if (working) return false;
    session.readField("lpi", value);
    syncFields();
    render();
    return true;
  }

  // ---- Lifecycle ------------------------------------------------------------------

  function onShow() {
    visible = true;
    const active = adapter.activeDocument();
    if (state.doc) {
      const now = adapter.sourceStatus(state.doc.id);
      if (!now) refreshLayers();
      else if (!working && now.historyId !== state.historyId) {
        message = { lines: ["The source was edited since this review. Choose Review Again to update the preview and crop."] };
      }
    } else if (!working && (active && active.id) !== (listedDoc && listedDoc.id)) {
      refreshLayers();
    }
    render();
    drawFrame();
  }

  function onHide() {
    visible = false;
    endDrag();
    if (presenter) presenter.dispose();
    presenter = null;
  }

  const buttons = {
    btnLentRefresh: () => { if (!working) refreshLayers(); },
    btnLentReview: reviewFrames,
    btnLentReverse: reverse,
    btnLentPrev: () => step(-1),
    btnLentNext: () => step(1),
    btnLentRestore: () => changeCrop(session.restoreCrop),
    btnLentExact: () => changeCrop(session.useExact),
    btnLentIn: () => useUnit("in"),
    btnLentMm: () => useUnit("mm"),
    btnLentFrames: () => showView("frames"),
    btnLentPreview: () => showView("interlaced"),
    btnLentLens: () => showView("lens"),
    btnLentInterlace: interlace,
    btnLentSave: save,
    btnLentReturn: showAlign,
    btnLentAccept: () => {
      const warning = alignWarning();
      accepted = warning && warning.key;
      render();
    },
  };
  for (const id of Object.keys(buttons)) {
    onPress(id, () => {
      if (!working) commitFields();
      return buttons[id]();
    });
  }
  for (const id of Object.keys(fields)) {
    $(id).addEventListener("input", onField);
    $(id).addEventListener("change", () => { onField(); commitFields(); });
    $(id).addEventListener("blur", () => { if (!working) commitFields(); });
  }
  for (const type of ["input", "change"]) $("lentTiltSlider").addEventListener(type, onTilt);
  for (const name of ["lentCrop", "lentLens", "lentPrint", "lentView"]) wireTip(name, "lentLeft");
  $("lentFormat").selectedIndex = 0;
  $("lentFormat").addEventListener("change", () => {
    format = ["psd", "tif", "png"][$("lentFormat").selectedIndex] || format;
  });
  $("lentStack").addEventListener("pointerdown", startDrag);
  document.addEventListener("pointermove", moveDrag);
  document.addEventListener("pointerup", endDrag, true);
  document.addEventListener("pointercancel", endDrag, true);
  window.addEventListener("blur", () => endDrag());
  syncFields();
  render();

  return { onShow, onHide, onResize: drawFrame, setLpi };
}

module.exports = { createLenticulatePanel };
