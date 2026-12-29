"use strict";

const { createInterlacer } = require("./interlace.js");
const { createCoverage, addCoverage, checkFrame } = require("./crop.js");

const TARGET_PROFILE = "Adobe RGB (1998)"; // Only pure black and white are drawn.

/** An expected refusal. `problems` lists what the artist can fix. */
class LenticulateError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.name = "LenticulateError";
    this.problems = problems;
  }
}

/**
 * The only Lenticulate code that talks to Photoshop. It reads the source and
 * never edits it. `ps` is require("photoshop"), passed in so tests can fail
 * individual host calls.
 */
function createPhotoshopAdapter(ps) {
  const { app, core, action, imaging, constants } = ps;
  let busy = false;

  const findDocument = id => Array.from(app.documents).find(doc => doc.id === id) || null;

  function describeDocument(doc) {
    return {
      id: doc.id, name: doc.name, width: doc.width, height: doc.height, ppi: doc.resolution,
      mode: String(doc.mode), bits: String(doc.bitsPerChannel),
      profile: doc.colorProfileName, hasProfile: String(doc.colorProfileType) !== "none",
      pixelAspectRatio: doc.pixelAspectRatio,
    };
  }

  function documentProblems(facts) {
    const problems = [];
    const add = message => problems.push({ message });
    if (facts.mode !== "RGBColorMode") add("The document must be in RGB mode. Convert a copy with Image > Mode > RGB Color.");
    if (facts.bits !== "bitDepth8") add("The document must be 8-bit. Convert a copy with Image > Mode > 8 Bits/Channel.");
    if (!facts.hasProfile || !facts.profile || facts.profile === "None") {
      add("The document has no color profile. Choose one with Edit > Assign Profile.");
    }
    if (Math.abs(facts.pixelAspectRatio - 1) > 1e-6) add("The document must use square pixels.");
    return problems;
  }

  /** Every layer with the groups around it and the layer directly above it. */
  function flatten(layers, parents = [], result = []) {
    const list = Array.from(layers);
    list.forEach((layer, i) => {
      result.push({ layer, parents, above: list[i - 1] || null });
      if (layer.layers) flatten(layer.layers, [...parents, layer], result);
    });
    return result;
  }

  // Reading one layer returns its own pixels. Anything that makes the layer
  // look different in the document would be lost, so refuse it by name.
  async function layerProblems(doc, { layer, parents, above }) {
    const problems = [];
    const add = message => problems.push({ layerId: layer.id, name: layer.name, message });
    const kind = String(layer.kind);
    if (kind !== "pixel") {
      add(kind === "smartObject"
        ? "Smart Objects are not supported yet. Rasterize a copy of the layer."
        : "Only pixel layers can be frames. Rasterize a copy of the layer.");
      return problems;
    }
    if (!layer.visible || parents.some(group => !group.visible)) add("The layer is hidden. Show it or leave it out.");
    if (layer.isClippingMask || (above && above.isClippingMask)) add("Clipping masks are not supported. Merge a copy of the clipped layers.");

    for (const item of [layer, ...parents]) {
      const where = item === layer ? "The layer" : `Its group "${item.name}"`;
      const [facts] = await action.batchPlay([{
        _obj: "get", _target: [{ _ref: "layer", _id: item.id }, { _ref: "document", _id: doc.id }],
      }], {});
      if (!facts || facts._obj === "error") throw new Error(`Photoshop could not describe "${item.name}".`);
      const blend = String(item.blendMode);
      if (blend !== "normal" && !(item !== layer && blend === "passThrough")) add(`${where} uses a blend mode. Set it to Normal or merge a copy.`);
      if (item.opacity < 99.9 || item.fillOpacity < 99.9) add(`${where} has reduced opacity. Set opacity and fill to 100%.`);
      if ((facts.hasUserMask && facts.userMaskEnabled !== false) ||
          (facts.hasVectorMask && facts.vectorMaskEnabled !== false)) add(`${where} has a mask. Apply it to a copy.`);
      if (facts.layerFXVisible && facts.layerEffects) add(`${where} has layer effects. Rasterize the style on a copy.`);
    }
    return problems;
  }

  async function checkSource(documentId, layerIds) {
    const doc = findDocument(documentId);
    if (!doc) throw new LenticulateError("The source document is no longer open.");
    if (layerIds.length < 2) throw new LenticulateError("Choose at least two frames.");
    if (new Set(layerIds).size !== layerIds.length) throw new LenticulateError("A layer can only be used once.");
    const facts = describeDocument(doc);
    const problems = documentProblems(facts);
    const entries = flatten(doc.layers);
    const frames = [];
    for (const id of layerIds) {
      const entry = entries.find(({ layer }) => layer.id === id);
      if (!entry) problems.push({ layerId: id, message: "A selected layer is no longer in the document." });
      else {
        frames.push({ id, name: entry.layer.name });
        problems.push(...await layerProblems(doc, entry));
      }
    }
    return { doc, facts, frames, problems };
  }

  /** Describe the source and everything that must be fixed before printing. */
  async function inspectSource(documentId, layerIds) {
    const { facts, frames, problems } = await checkSource(documentId, layerIds);
    return { document: facts, frames, problems };
  }

  async function requireSource(documentId, layerIds) {
    const source = await checkSource(documentId, layerIds);
    if (source.problems.length) {
      const { name, message } = source.problems[0];
      const more = source.problems.length - 1;
      throw new LenticulateError(
        `${name ? `"${name}": ` : ""}${message}${more ? ` (${more} more)` : ""}`, source.problems
      );
    }
    return source;
  }

  /** Read one layer's own pixels at full resolution, without matting. */
  async function readLayer(documentID, layerID, facts) {
    const result = await imaging.getPixels({
      documentID, layerID, sourceBounds: { left: 0, top: 0, right: facts.width, bottom: facts.height },
      colorSpace: "RGB", componentSize: 8, applyAlpha: false,
    });
    const { imageData, sourceBounds: bounds, level } = result;
    try {
      const { width, height, components } = imageData;
      if (level || imageData.componentSize !== 8 || imageData.colorSpace !== "RGB" ||
          imageData.colorProfile !== facts.profile || !bounds ||
          bounds.right - bounds.left !== width || bounds.bottom - bounds.top !== height ||
          imageData.pixelFormat !== (components === 4 ? "RGBA" : "RGB")) {
        throw new Error("Photoshop returned pixels in an unexpected form.");
      }
      const data = await imageData.getData({ chunky: true });
      const frame = { data, width, height, components, left: bounds.left, top: bounds.top };
      checkFrame(frame);
      return frame;
    } finally {
      imageData.dispose();
    }
  }

  async function modal(commandName, task) {
    if (busy) throw new LenticulateError("Lenticulate is still working on the last request.");
    busy = true;
    let context;
    let original; // Photoshop can hand a failure back as plain text.
    try {
      return await core.executeAsModal(async ctx => {
        context = ctx;
        try { return await task(ctx); } catch (error) { original = error; throw error; }
      }, { commandName });
    } catch (error) {
      if (context && context.isCancelled) {
        const cancelled = new LenticulateError("Cancelled. Nothing was created.");
        cancelled.cancelled = true;
        throw cancelled;
      }
      throw original || error;
    } finally {
      busy = false;
    }
  }

  function step(context, value, commandName) {
    if (context.isCancelled) throw new Error("Cancelled");
    context.reportProgress({ value, commandName });
  }

  /**
   * Read every frame's opacity for the crop suggestion. `visit` also receives
   * each full-resolution frame, for making a small preview.
   */
  function scanSource(documentId, layerIds, visit = () => {}) {
    return modal("Check frames", async context => {
      const { doc, facts, frames } = await requireSource(documentId, layerIds);
      const coverage = createCoverage(facts.width, facts.height);
      for (let i = 0; i < frames.length; i++) {
        step(context, i / frames.length, `Checking frame ${i + 1} of ${frames.length}`);
        const frame = await readLayer(documentId, frames[i].id, facts);
        addCoverage(coverage, frame);
        visit(frame, i, facts);
      }
      return { document: facts, frames, coverage, historyId: doc.activeHistoryState.id };
    });
  }

  /** The history step changes whenever the document is edited. */
  function sourceStatus(documentId) {
    const doc = findDocument(documentId);
    return doc && { width: doc.width, height: doc.height, historyId: doc.activeHistoryState.id };
  }

  function activeDocument() {
    const doc = app.documents.length ? app.activeDocument : null;
    return doc && describeDocument(doc);
  }

  function requireSize(doc, raster, ppi, profile) {
    const facts = describeDocument(doc);
    if (facts.width !== raster.width || facts.height !== raster.height || facts.profile !== profile ||
        Math.abs(facts.ppi - Number(ppi)) > 0.001 || doc.layers.length !== 1) {
      throw new Error("Photoshop did not create the document with the requested size, resolution and profile.");
    }
  }

  /** Replace everything on a layer, then read it back to be sure. */
  async function writeLayer(doc, layerID, raster) {
    const facts = describeDocument(doc);
    const imageData = await imaging.createImageDataFromBuffer(raster.data, {
      width: raster.width, height: raster.height, components: 3, chunky: true,
      colorSpace: "RGB", colorProfile: facts.profile,
    });
    try {
      await imaging.putPixels({ documentID: doc.id, layerID, imageData, replace: true });
    } finally {
      imageData.dispose();
    }
    const back = await readLayer(doc.id, layerID, facts);
    const { data, components } = back;
    let same = back.width === raster.width && back.height === raster.height;
    for (let i = 0, j = 0; same && j < raster.data.length; i += components, j += 3) {
      same = data[i] === raster.data[j] && data[i + 1] === raster.data[j + 1] &&
        data[i + 2] === raster.data[j + 2] && (components === 3 || data[i + 3] === 255);
    }
    if (!same) throw new Error("The document's pixels do not match the finished image.");
  }

  /**
   * Put a finished RGB raster in a new unsaved document. The document is closed
   * and `previous` is active again if any check fails.
   */
  async function createOutput(context, raster, { name, layerName, ppi, profile, previous }) {
    let doc = null;
    try {
      doc = await app.createDocument({
        name, width: raster.width, height: raster.height, resolution: Number(ppi), depth: 8,
        mode: constants.NewDocumentMode.RGB, fill: constants.DocumentFill.TRANSPARENT, profile,
      });
      // Photoshop itself closes the document if the user cancels from here.
      await context.hostControl.registerAutoCloseDocument(doc.id);
      const layer = doc.layers[0];
      requireSize(doc, raster, ppi, profile);
      await writeLayer(doc, layer.id, raster);
      layer.name = layerName;
      await context.hostControl.unregisterAutoCloseDocument(doc.id);
      return { documentId: doc.id, layerId: layer.id, name: doc.name, width: raster.width, height: raster.height };
    } catch (error) {
      // After a cancellation these calls throw and auto-close does the work.
      try {
        if (doc) await doc.closeWithoutSaving();
        if (previous) app.activeDocument = previous;
      } catch (cleanupError) {
        console.warn("[LENTICULATE] cleanup left to Photoshop:", cleanupError);
      }
      throw error;
    }
  }

  /**
   * Interlace the layers, in the given order, into a new unsaved document.
   * `reviewed` is the document size the crop was drawn on. Pixels are always
   * read again, so edits since the review are included. The document is made
   * only after the whole raster is ready, and is closed if a check fails.
   * `visit` receives the finished raster, for making a small preview.
   */
  function interlace({ documentId, layerIds, reviewed, crop, print }, visit = () => {}) {
    return modal("Interlace frames", async context => {
      const source = await requireSource(documentId, layerIds);
      const { facts, frames } = source;
      if (facts.width !== reviewed.width || facts.height !== reviewed.height) {
        throw new LenticulateError("The document size changed. Review the crop again.");
      }
      const job = createInterlacer({
        doc: facts, crop, width: print.width, height: print.height, frames: frames.length,
        lpi: print.lpi, ppi: print.ppi, phase: print.phase, lenses: print.lenses,
      });
      for (let i = 0; i < frames.length; i++) {
        step(context, i / (frames.length + 1), `Interlacing frame ${i + 1} of ${frames.length}`);
        job.addFrame(i, await readLayer(documentId, frames[i].id, facts));
      }
      const raster = job.finish();
      step(context, frames.length / (frames.length + 1), "Creating the document");

      visit(raster, facts);
      return createOutput(context, raster, {
        name: `${facts.name.replace(/\.[^.]+$/, "")} lenticular`, layerName: "Lenticular",
        ppi: print.ppi, profile: facts.profile, previous: source.doc,
      });
    });
  }

  /** The pitch test layer, if its document is open and still has this size. */
  function findTarget(target, { width, height, ppi }) {
    const doc = target && findDocument(target.documentId);
    if (!doc || doc.width !== width || doc.height !== height || Math.abs(doc.resolution - Number(ppi)) > 0.001 ||
        documentProblems(describeDocument(doc)).length) return null;
    const entry = flatten(doc.layers).find(({ layer }) => layer.id === target.layerId);
    return entry && String(entry.layer.kind) === "pixel" ? { doc, layer: entry.layer } : null;
  }

  const canReplaceTarget = (target, size) => Boolean(findTarget(target, size));

  /**
   * Put a pitch test in Photoshop. If the last one is still open at this size,
   * only its own layer is replaced, as one undo step. Otherwise a new document
   * is made. Nothing else is ever touched.
   */
  function putTarget({ raster, ppi, target }) {
    return modal("Make pitch test", async context => {
      const found = findTarget(target, { width: raster.width, height: raster.height, ppi });
      const previous = app.documents.length ? app.activeDocument : null;
      step(context, 0.5, found ? "Updating the pitch test" : "Creating the pitch test");
      if (!found) {
        const created = await createOutput(context, raster, {
          name: "Pitch test", layerName: "Pitch test", ppi, profile: TARGET_PROFILE, previous,
        });
        return { ...created, replaced: false };
      }
      const { doc, layer } = found;
      const history = await context.hostControl.suspendHistory({ documentID: doc.id, name: "Update pitch test" });
      let done = false;
      try {
        await writeLayer(doc, layer.id, raster);
        done = true;
      } finally {
        await context.hostControl.resumeHistory(history, done); // false puts the old pixels back.
      }
      app.activeDocument = doc;
      return { documentId: doc.id, layerId: layer.id, name: doc.name, width: raster.width, height: raster.height, replaced: true };
    });
  }

  /**
   * Save a finished document to a file the artist picked. PSD and TIFF become
   * the document's file. PNG is written as a copy. TIFF has no DOM method, and
   * saveAs.png drops the color profile, so both use a save descriptor.
   */
  function saveOutput({ documentId, entry, sessionToken, format }) {
    return modal("Save image", async () => {
      const doc = findDocument(documentId);
      if (!doc) throw new LenticulateError("That document is no longer open. Make it again to save it.");
      if (Array.from(app.documents).some(other => other.id !== doc.id && other.path && other.path === entry.nativePath)) {
        throw new LenticulateError("That file is open in Photoshop. Choose another name.");
      }
      if (format === "psd") {
        await doc.saveAs.psd(entry, { embedColorProfile: true });
        return;
      }
      const as = {
        tif: { _obj: "TIFF", byteOrder: { _enum: "platform", _value: "macintosh" }, LZWCompression: false },
        png: { _obj: "PNGFormat", method: { _enum: "PNGMethod", _value: "quick" } },
      }[format];
      if (!as) throw new LenticulateError("Choose PSD, TIFF or PNG.");
      app.activeDocument = doc;
      const [result] = await action.batchPlay([{
        _obj: "save", as, in: { _path: sessionToken, _kind: "local" }, documentID: doc.id,
        copy: format === "png", lowerCase: true, embedProfiles: true,
        _options: { dialogOptions: "dontDisplay" },
      }], {});
      if (result && result._obj === "error") throw new Error(result.message || "Photoshop could not save the file.");
    });
  }

  return { inspectSource, scanSource, sourceStatus, activeDocument, interlace, canReplaceTarget, putTarget, saveOutput };
}

module.exports = { createPhotoshopAdapter, LenticulateError };
