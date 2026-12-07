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
  for (const [, id, min, max, value] of markup.matchAll(/<sp-slider id="([^"]+)" min="([^"]+)" max="([^"]+)" step="[^"]+" value="([^"]+)"/g)) {
    const attributes = new Map([["min", min], ["max", max], ["disabled", ""]]);
    const slider = Object.assign(new EventTarget(), {
      value,
      getAttribute: name => attributes.get(name),
      hasAttribute: name => attributes.has(name),
      setAttribute: (name, value) => attributes.set(name, value),
      removeAttribute: name => attributes.delete(name),
    });
    elements.set(id, slider);
    elements.set(id + "Val", { textContent: "" });
  }
  for (const id of ["btnLeft", "btnRight", "btnUp", "btnDown", "btnResetPair", "btnResetAll", "btnNextPair", "btnPrevPair"]) {
    elements.set(id, new EventTarget());
  }

  const link = new EventTarget();
  const linkAttributes = new Map([["aria-pressed", markup.match(/id="btnScaleLink"[^>]*aria-pressed="([^"]+)"/)[1]]]);
  link.setAttribute = (name, value) => linkAttributes.set(name, value);
  link.getAttribute = name => linkAttributes.get(name);
  elements.set("btnScaleLink", link);
  const bridgeAttributes = new Map();
  elements.set("scaleLinkBridge", {
    setAttribute: (name, value) => bridgeAttributes.set(name, value),
    getAttribute: name => bridgeAttributes.get(name),
  });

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
  assert.equal(elements.get("translateX").hasAttribute("disabled"), true);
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
  assert.equal(horizontal.hasAttribute("disabled"), false);
  assert.equal(horizontal.getAttribute("max"), "200");
  assert.equal(vertical.getAttribute("max"), "100");

  horizontal.value = "50";
  horizontal.dispatchEvent(new Event("input"));
  assert.equal(elements.get("translateXVal").textContent, "50");
  elements.get("btnRight").dispatchEvent(new Event("click"));
  assert.equal(Number(horizontal.value), 52);
  assert.equal(elements.get("translateXVal").textContent, "52");

  elements.get("btnUp").dispatchEvent(new Event("click"));
  assert.equal(Number(vertical.value), -2);
  assert.equal(elements.get("translateYVal").textContent, "-2");

  rotation.value = "63";
  rotation.dispatchEvent(new Event("change"));
  elements.get("scaleX").value = "201";
  elements.get("scaleX").dispatchEvent(new Event("input"));
  assert.equal(Number(elements.get("scaleY").value), 201);
  assert.equal(elements.get("rotateVal").textContent, "6.3°");
  elements.get("btnNextPair").dispatchEvent(new Event("click"));
  assert.equal(Number(horizontal.value), 0);
  assert.equal(Number(rotation.value), 0);
  elements.get("btnPrevPair").dispatchEvent(new Event("click"));
  assert.equal(Number(horizontal.value), 52);
  assert.equal(Number(vertical.value), -2);
  assert.equal(Number(rotation.value), 63);

  elements.get("btnResetPair").dispatchEvent(new Event("click"));
  for (const slider of [horizontal, vertical, rotation]) assert.equal(Number(slider.value), 0);
});


test("the icon toggle reflects linked scale and switches between independent and linked axes", () => {
  const elements = loadPanel();
  const link = elements.get("btnScaleLink");
  const bridge = elements.get("scaleLinkBridge");
  const scaleX = elements.get("scaleX");
  const scaleY = elements.get("scaleY");
  assert.equal(link.getAttribute("aria-pressed"), "true");

  link.dispatchEvent(new Event("click"));
  assert.equal(link.getAttribute("aria-pressed"), "false");
  assert.equal(bridge.getAttribute("visibility"), "hidden");
  scaleX.value = "210";
  scaleX.dispatchEvent(new Event("input"));
  assert.equal(Number(scaleY.value), 200);

  link.dispatchEvent(new Event("click"));
  assert.equal(link.getAttribute("aria-pressed"), "true");
  assert.equal(bridge.getAttribute("visibility"), "visible");
  scaleY.value = "220";
  scaleY.dispatchEvent(new Event("input"));
  assert.equal(Number(scaleX.value), 220);
});


test("Reset All clears both pairs while keeping the current pair selected", () => {
  const elements = loadPanel();
  const horizontal = elements.get("translateX");
  const vertical = elements.get("translateY");
  const rotation = elements.get("rotate");
  horizontal.value = "35";
  horizontal.dispatchEvent(new Event("input"));
  elements.get("btnNextPair").dispatchEvent(new Event("click"));
  vertical.value = "-22";
  vertical.dispatchEvent(new Event("input"));
  rotation.value = "44";
  rotation.dispatchEvent(new Event("input"));

  elements.get("btnResetAll").dispatchEvent(new Event("click"));
  assert.equal(Number(vertical.value), 0);
  assert.equal(Number(rotation.value), 0);

  elements.get("btnPrevPair").dispatchEvent(new Event("click"));
  assert.equal(Number(horizontal.value), 0);

  // A nudge after reset belongs to this pair and stays here on navigation.
  elements.get("btnRight").dispatchEvent(new Event("click"));
  elements.get("btnNextPair").dispatchEvent(new Event("click"));
  assert.equal(Number(horizontal.value), 0);
  elements.get("btnPrevPair").dispatchEvent(new Event("click"));
  assert.equal(Number(horizontal.value), 2);
});
