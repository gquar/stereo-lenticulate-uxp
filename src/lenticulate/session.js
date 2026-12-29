"use strict";

const { suggestCrop, limitingFrames, framesWithGaps, exactCrop, refitCrop } = require("./crop.js");
const { frameLookup, samplingDensity } = require("./axis.js");
const { outputSize, resizePercent } = require("./size.js");
const { plain, fieldText, readField, setUnit } = require("./print-fields.js");

function sourcePrint(doc) {
  const ppi = plain(doc.ppi);
  return { width: plain(doc.width / Number(ppi)), height: plain(doc.height / Number(ppi)), unit: "in", ppi };
}

/**
 * Everything the artist has chosen, without any screen or Photoshop code.
 * Frames keep their scan `number`, so reversing the list does not disturb the
 * opacity data recorded under those numbers. `label` is what the artist sees.
 */
function createSession() {
  const state = {
    doc: null, frames: [], coverage: null, historyId: null, index: 0,
    print: { width: "", height: "", unit: "in", ppi: "", lpi: "", phase: "0" },
    crop: null, suggestion: null, drawn: null, aspectKey: null,
  };

  const labelOf = number => state.frames.find(frame => frame.number === number).label;

  function output() {
    const { width, height, unit, ppi } = state.print;
    return outputSize({ width, height, unit, ppi });
  }

  /** Bring the crop in line with the print shape. A hand-placed box is kept. */
  function settle(force = false) {
    if (!state.coverage) return;
    let size;
    try { size = output(); } catch (_) { return; }
    const key = `${size.width}x${size.height}`;
    if (!force && key === state.aspectKey) return;
    state.aspectKey = key;
    state.suggestion = suggestCrop(state.coverage, size);
    state.crop = state.drawn ? refitCrop(state.drawn, size) : state.suggestion;
  }

  function load({ document, frames, coverage, historyId }, previews) {
    const same = state.doc && state.doc.id === document.id;
    const sameSize = same && state.doc.width === document.width && state.doc.height === document.height;
    if (!same) Object.assign(state.print, sourcePrint(document));
    if (!sameSize) state.drawn = null;
    state.doc = document;
    state.coverage = coverage;
    state.historyId = historyId;
    state.frames = frames.map((frame, i) => ({ ...frame, number: i + 1, label: frame.label || i + 1, preview: previews[i] }));
    state.index = Math.min(state.index, frames.length - 1);
    settle(true);
  }

  function clear() {
    Object.assign(state, {
      doc: null, frames: [], coverage: null, historyId: null, index: 0,
      crop: null, suggestion: null, drawn: null, aspectKey: null,
    });
  }

  function setCrop(crop) { state.drawn = state.crop = crop; }
  function restoreCrop() { state.drawn = null; state.crop = state.suggestion; }

  /** Trim to exactly the print's pixels. Returns why not, or null when done. */
  function useExact() {
    settle();
    const size = output();
    const near = state.crop || { left: 0, top: 0, width: state.doc.width, height: state.doc.height };
    const crop = exactCrop(state.coverage, size, near);
    if (!crop) return "The area shared by every frame is smaller than the print, so it must be enlarged.";
    setCrop(crop);
    return null;
  }

  function reverse() {
    state.frames.reverse();
    if (state.frames.length) state.index = state.frames.length - 1 - state.index;
  }

  const attempt = task => {
    try { return { value: task() }; } catch (error) { return { error: error.message }; }
  };

  /** What to show, and what still stands in the way of interlacing. */
  function review() {
    const blockers = [];
    const warnings = [];
    const { print, crop, coverage } = state;
    const size = attempt(output);
    if (!coverage) blockers.push("Review the frames first.");
    if (size.error) blockers.push(size.error);

    const lens = { lpi: print.lpi, ppi: print.ppi, frames: Math.max(2, state.frames.length) };
    let density = null;
    if (!print.lpi.trim()) blockers.push("Enter the measured LPI of your lens sheet.");
    else {
      const checked = attempt(() => {
        frameLookup({ ...lens, length: 1, phase: print.phase });
        return samplingDensity(lens);
      });
      if (checked.error) { if (checked.error !== size.error) blockers.push(checked.error); }
      else density = checked.value;
    }
    if (density && density.tooFewSamples) {
      warnings.push("Fewer than one pixel per view under each lens. Views will not separate cleanly. Use fewer frames or a higher PPI.");
    }

    let resize = null;
    let gaps = [];
    if (coverage && !crop && !size.error) {
      const fixes = limitingFrames(coverage, size.value).map(({ frame }) => labelOf(frame)).sort((a, b) => a - b);
      blockers.push("No area of this shape is fully opaque in every frame. " + (fixes.length
        ? `Leaving out frame ${fixes.join(" or ")} would fix it, or realign the frames.`
        : "Realign the frames or fill their transparent areas."));
    } else if (coverage && crop) {
      gaps = framesWithGaps(coverage, crop).map(({ frame, count }) => ({ label: labelOf(frame), count }));
      gaps.sort((a, b) => a.label - b.label);
      if (gaps.length) blockers.push(`Transparent pixels inside the crop in frame ${gaps.map(g => g.label).join(", ")}.`);
      if (size.value) {
        resize = resizePercent(crop, size.value);
        if (resize.upscaling) warnings.push("The artwork will be enlarged, which softens detail.");
      }
    }
    return { output: size.value || null, density, resize, gaps, blockers, warnings };
  }

  function job() {
    const size = output();
    const { print } = state;
    return {
      documentId: state.doc.id, layerIds: state.frames.map(frame => frame.id),
      reviewed: { width: state.doc.width, height: state.doc.height }, crop: { ...state.crop },
      print: { width: size.width, height: size.height, ppi: print.ppi, lpi: print.lpi, phase: print.phase, lenses: "vertical" },
    };
  }

  return {
    state, load, clear, settle, setCrop, restoreCrop, useExact, reverse, output, review, job,
    fieldText: name => fieldText(state.print, name),
    readField: (name, text) => readField(state.print, name, text),
    setUnit: unit => setUnit(state.print, unit),
  };
}

module.exports = { createSession, plain };
