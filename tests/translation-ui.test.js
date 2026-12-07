"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function loadPanel() {
  const elements = new Map();
  const markup = fs.readFileSync(path.join(root, "index.html"), "utf8");
  for (const [, id, min, max, value] of markup.matchAll(/<input id="([^"]+)" type="range" min="([^"]+)" max="([^"]+)" step="[^"]+" value="([^"]+)"/g)) {
    const thumb = { style: {} };
    const input = Object.assign(new EventTarget(), {
      min, max, value, thumb,
      parentElement: { querySelector: () => thumb, classList: { add() {}, remove() {} } },
    });
    elements.set(id, input);
    elements.set(id + "Val", { textContent: "" });
  }
  for (const id of ["btnLeft", "btnRight", "btnUp", "btnDown", "btnResetPair", "btnNextPair", "btnPrevPair"]) {
    elements.set(id, new EventTarget());
  }

  const document = new EventTarget();
  document.getElementById = id => elements.get(id) || null;
  const context = vm.createContext({
    document,
    window: new EventTarget(),
    console: { log() {}, warn() {} },
    require(id) {
      if (id === "uxp") return { entrypoints: { setup() {} } };
      if (id === "photoshop") return { app: { activeDocument: null } };
      if (id === "./src/layers.js" || id === "./src/apply.js") return {};
      return require(path.join(root, id));
    },
  });
  vm.runInContext(fs.readFileSync(path.join(root, "main.js"), "utf8"), context);
  document.dispatchEvent(new Event("DOMContentLoaded"));
  assert.equal(elements.get("translateX").disabled, true);
  vm.runInContext(`
    pairs = [{ bottom: { id: 1 }, top: { id: 2 } }, { bottom: { id: 2 }, top: { id: 3 } }];
    loadedDocSize = { width: 400, height: 200 };
    renderCurrentPair = async () => _syncTransformControls(getTransform(pairs[currentPairIndex].top.id));
    renderCurrentPair();
  `, context);
  return elements;
}

test("translation sliders, nudge buttons and per-pair controls stay in sync", () => {
  const elements = loadPanel();
  const horizontal = elements.get("translateX");
  const vertical = elements.get("translateY");
  const rotation = elements.get("rotate");
  assert.equal(horizontal.disabled, false);
  assert.equal(horizontal.max, 200);
  assert.equal(vertical.max, 100);

  horizontal.value = "50";
  horizontal.dispatchEvent(new Event("input"));
  assert.equal(horizontal.thumb.style.left, "62.5%");
  elements.get("btnRight").dispatchEvent(new Event("click"));
  assert.equal(Number(horizontal.value), 52);
  assert.equal(elements.get("translateXVal").textContent, "52");

  elements.get("btnUp").dispatchEvent(new Event("click"));
  assert.equal(Number(vertical.value), -2);
  assert.equal(elements.get("translateYVal").textContent, "-2");

  rotation.value = "6";
  rotation.dispatchEvent(new Event("input"));
  elements.get("btnNextPair").dispatchEvent(new Event("click"));
  assert.equal(Number(horizontal.value), 0);
  assert.equal(Number(rotation.value), 0);
  elements.get("btnPrevPair").dispatchEvent(new Event("click"));
  assert.equal(Number(horizontal.value), 52);
  assert.equal(Number(vertical.value), -2);
  assert.equal(Number(rotation.value), 6);

  elements.get("btnResetPair").dispatchEvent(new Event("click"));
  for (const slider of [horizontal, vertical, rotation]) assert.equal(Number(slider.value), 0);
});
