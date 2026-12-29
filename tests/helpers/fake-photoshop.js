"use strict";

const assert = require("node:assert/strict");
const { createPhotoshopAdapter } = require("../../src/lenticulate/photoshop.js");

// A stand-in Photoshop. It checks our arguments, cleanup and refusals; it is
// not evidence of how the real host behaves (see photoshop/generate-probe.psjs).
function fakePhotoshop() {
  let nextId = 1;
  const state = { live: 0, autoClose: new Set(), cancelled: false, fail: {}, modalDepth: 0, active: null };
  const documents = [];

  function makeLayer(name, pixel, extra = {}) {
    return { id: nextId++, name, kind: "pixel", visible: true, blendMode: "normal", opacity: 100, fillOpacity: 100, isClippingMask: false, pixel, facts: {}, ...extra };
  }
  function makeDocument(options, layers) {
    const doc = {
      id: nextId++, name: options.name, width: options.width, height: options.height, resolution: options.resolution,
      mode: "RGBColorMode", bitsPerChannel: "bitDepth8", colorProfileName: options.profile, colorProfileType: "customEnum",
      pixelAspectRatio: 1, layers, activeHistoryState: { id: 1 },
      async closeWithoutSaving() {
        if (state.cancelled) throw new Error("host cancelled");
        documents.splice(documents.indexOf(doc), 1);
        if (state.active === doc) state.active = documents[0] || null;
      },
    };
    documents.push(doc);
    state.active = doc;
    return doc;
  }
  const allLayers = layers => layers.flatMap(l => [l, ...(l.layers ? allLayers(l.layers) : [])]);
  const wrap = image => { state.live++; return { ...image, dispose() { state.live--; } }; };

  const ps = {
    app: {
      documents,
      get activeDocument() { return state.active; },
      set activeDocument(doc) { state.active = doc; },
      async createDocument(options) {
        const doc = makeDocument(options, [makeLayer("Layer 1", null)]);
        if (state.fail.profile) doc.colorProfileName = "sRGB";
        return doc;
      },
    },
    constants: { NewDocumentMode: { RGB: "rgb" }, DocumentFill: { TRANSPARENT: "clear" } },
    core: {
      async executeAsModal(task) {
        const context = {
          get isCancelled() { return state.cancelled; },
          reportProgress() { if (state.onProgress) state.onProgress(); },
          hostControl: {
            async registerAutoCloseDocument(id) { state.autoClose.add(id); },
            async unregisterAutoCloseDocument(id) { state.autoClose.delete(id); },
            async suspendHistory({ documentID }) {
              const doc = documents.find(d => d.id === documentID);
              return { doc, pixels: allLayers(doc.layers).map(layer => [layer, layer.pixel]) };
            },
            async resumeHistory({ doc, pixels }, commit) {
              if (commit) doc.activeHistoryState = { id: nextId++ };
              else for (const [layer, pixel] of pixels) layer.pixel = pixel;
            },
          },
        };
        try { return await task(context); }
        catch (error) { throw String(error); } // As seen in Photoshop 28.1.0.
        finally {
          for (const id of state.autoClose) {
            const i = documents.findIndex(d => d.id === id);
            if (i >= 0) documents.splice(i, 1);
          }
          state.autoClose.clear();
        }
      },
    },
    action: {
      async batchPlay([command]) {
        const layer = documents.flatMap(d => allLayers(d.layers)).find(l => l.id === command._target[0]._id);
        return [{ hasUserMask: false, ...layer.facts }];
      },
    },
    imaging: {
      async getPixels({ documentID, layerID, sourceBounds, applyAlpha }) {
        assert.equal(applyAlpha, false);
        const doc = documents.find(d => d.id === documentID);
        const layer = allLayers(doc.layers).find(l => l.id === layerID);
        if (state.fail.read === layer.name) throw new Error("read failed");
        const { right: width, bottom: height } = sourceBounds;
        const data = new Uint8Array(width * height * 4);
        for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < 4; c++) data[i++] = layer.pixel(x, y)[c];
        if (state.fail.readback && layer.written) data[5] ^= 1;
        return { level: state.fail.level || 0, sourceBounds: { left: 0, top: 0, right: width, bottom: height }, imageData: wrap({
          width, height, components: 4, componentSize: 8, colorSpace: "RGB", colorProfile: doc.colorProfileName,
          pixelFormat: "RGBA", getData: async () => data,
        }) };
      },
      async createImageDataFromBuffer(data, options) { return wrap({ data, ...options }); },
      async putPixels({ documentID, layerID, imageData }) {
        if (state.onPut) state.onPut();
        if (state.fail.put || state.cancelled) throw new Error("put failed");
        const layer = documents.find(d => d.id === documentID).layers.find(l => l.id === layerID);
        const { data, width } = imageData;
        layer.written = true;
        layer.pixel = (x, y) => [...data.slice((y * width + x) * 3, (y * width + x) * 3 + 3), 255];
      },
    },
  };
  const source = makeDocument({ name: "art.psd", width: 12, height: 9, resolution: 8, profile: "Adobe RGB (1998)" },
    [2, 1, 0].map(k => makeLayer(`Frame ${k}`, (x, y) => [k * 50, x * 9, y * 9, 255])));
  const layerIds = source.layers.map(l => l.id).reverse();
  const job = {
    documentId: source.id, layerIds, reviewed: { width: 12, height: 9 }, crop: { left: 2, top: 1, width: 8, height: 8 },
    print: { width: 8, height: 8, ppi: "8", lpi: "2.5", phase: "0" },
  };
  return { ps, state, documents, source, job, makeLayer, makeDocument, adapter: createPhotoshopAdapter(ps) };
}

module.exports = { fakePhotoshop };
