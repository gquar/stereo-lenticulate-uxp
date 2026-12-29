"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { fakePhotoshop } = require("./fake-photoshop.js");

const root = path.join(__dirname, "..", "..");

// Browser-like timers refuse to run as methods of another object. The nudge
// buttons predate this check and are left as they are.
const timers = { strict: true };
for (const name of ["setTimeout", "clearTimeout"]) {
  const original = globalThis[name];
  globalThis[name] = function (...args) {
    if (timers.strict && this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
    return original(...args);
  };
}
const markup = fs.readFileSync(path.join(root, "index.html"), "utf8");
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

class Element extends EventTarget {
  constructor(attributes = {}) {
    super();
    this.attributes = attributes;
    this.style = { display: /display: none/.test(attributes.style || "") ? "none" : "" };
    this.children = [];
    this.textContent = "";
    this.value = attributes.value || "";
    this.clientWidth = 404;
    this.clientHeight = 304;
  }
  getAttribute(name) { return this.attributes[name]; }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  get disabled() { return "disabled" in this.attributes; }
  appendChild(child) { this.children.push(child); return child; }
  set innerHTML(_) { this.children = []; }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { left: 0, top: 0, width: parseFloat(this.style.width) || 800, height: parseFloat(this.style.height) || 600 }; }
  set src(_) { setTimeout(() => this.onload && this.onload()); }
}

/** The real main.js and index.html ids on a stand-in DOM and Photoshop. */
function openPanel(dataFiles = new Map()) {
  const host = fakePhotoshop();
  const elements = new Map();
  for (const [, tag] of markup.matchAll(/<([^!/][^>]*)>/g)) {
    const attributes = Object.fromEntries([...tag.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(m => [m[1], m[2] ?? ""]));
    if (attributes.id) elements.set(attributes.id, new Element(attributes));
  }
  const document = new EventTarget();
  document.body = new Element();
  document.getElementById = id => elements.get(id) || null;
  document.createElement = () => new Element();
  const saves = [];
  const files = { next: null };
  let panel;
  const uxp = {
    entrypoints: { setup(config) { panel = config.panels.vanilla; } },
    storage: { localFileSystem: {
      async getFileForSaving(name, options) { files.asked = { name, types: [...options.types] }; return files.next; },
      createSessionToken: () => "token",
      async getDataFolder() {
        return {
          getEntries: async () => [...dataFiles.keys()].map(name => ({ name, read: async () => dataFiles.get(name) })),
          createFile: async name => ({ write: async text => { dataFiles.set(name, text); } }),
        };
      },
    } },
  };
  const images = [];
  const load = file => {
    const module = { exports: {} };
    const require_ = id => id === "photoshop" ? host.ps : id === "uxp" ? uxp : require(path.join(path.dirname(file), id));
    new Function("module", "exports", "require", "console", fs.readFileSync(file, "utf8"))(module, module.exports, require_, quiet);
    return module.exports;
  };
  const quiet = { log() {}, warn() {}, error() {} };
  const context = vm.createContext({
    document, window: new EventTarget(), console: quiet, setTimeout, clearTimeout,
    ImageBlob: class { constructor(data, options) { images.push(options); } },
    URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
    require: id => id === "uxp" ? uxp : id === "photoshop" ? host.ps
      : /layers|apply/.test(id) ? load(path.join(root, id)) : require(path.join(root, id)),
  });
  vm.runInContext(fs.readFileSync(path.join(root, "main.js"), "utf8"), context);
  document.dispatchEvent(new Event("DOMContentLoaded"));
  const $ = id => elements.get(id);
  const ui = {
    host, $, saves, files, images, document, panel,
    run: code => vm.runInContext(code, context),
    async click(id) {
      assert.equal($(id).disabled, false, `${id} is disabled: ${$("lentSummary").textContent}`);
      $(id).dispatchEvent(new Event("click"));
      await tick(25);
    },
    async type(id, value) { $(id).value = value; $(id).dispatchEvent(new Event("input")); $(id).dispatchEvent(new Event("change")); await tick(); },
    pointer(type, x, y) {
      const stack = $("lentStack").getBoundingClientRect();
      const event = Object.assign(new Event(type), { pointerId: 1, button: 0, clientX: x * stack.width / 12, clientY: y * stack.height / 9 });
      (type === "pointerdown" ? $("lentStack") : document).dispatchEvent(event);
    },
    notice: () => $("lentNotice").style.display === "none" ? "" : $("lentNoticeText").children.map(c => c.textContent).join(" "),
    frames: () => $("lentFrames").children.map(row => row.children.map(c => c.textContent).filter(Boolean).join(" ")),
    output: () => host.documents.at(-1),
  };
  return ui;
}

module.exports = { openPanel, tick, timers };
