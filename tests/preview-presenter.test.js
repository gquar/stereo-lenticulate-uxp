"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createImagePresenter } = require("../src/preview/image-presenter.js");

function makeHarness(options = {}) {
  const scheduled = new Map();
  const revoked = [];
  const created = [];
  const frames = [];
  const errors = [];
  let nextFrameHandle = 1;
  let nextURL = 1;

  function makeImage() {
    const image = { style: { display: "" }, onload: null, onerror: null, _src: "" };
    Object.defineProperty(image, "src", {
      get() { return this._src; },
      set(value) {
        if (!value) options.onEmptySource?.(this);
        if (options.srcError && value && options.srcError()) throw new Error("src setter failed");
        this._src = value;
      },
    });
    image.load = () => image.onload && image.onload();
    image.fail = error => image.onerror && image.onerror(error || new Error("decode failed"));
    return image;
  }

  const images = [makeImage(), makeImage()];
  const presenter = createImagePresenter({
    images,
    createURL(frame) {
      if (options.createError && options.createError(frame)) throw new Error("URL creation failed");
      const url = `blob:${nextURL++}`;
      created.push({ url, frame });
      return url;
    },
    revokeURL(url) { revoked.push(url); },
    requestFrame(callback) {
      const handle = nextFrameHandle++;
      scheduled.set(handle, callback);
      return handle;
    },
    cancelFrame(handle) { scheduled.delete(handle); },
    onFrame(info) { frames.push(info); options.onFrame?.(info); },
    onError(error, info) { errors.push({ error, info }); options.onError?.(error, info); },
    loadTimeoutMs: options.loadTimeoutMs,
  });

  return {
    images, presenter, revoked, created, frames, errors,
    flushFrame() {
      const item = scheduled.entries().next().value;
      if (!item) return false;
      scheduled.delete(item[0]);
      item[1]();
      return true;
    },
    flushAllFrames() { while (this.flushFrame()) {} },
    pendingFrameCount() { return scheduled.size; },
  };
}

function build(id) {
  return () => ({ width: 1, height: 1, data: new Uint8Array([id, 2, 3]), stats: { id } });
}

test("rAF coalesces requests and builds only the latest frame", () => {
  const h = makeHarness();
  h.presenter.request(build(1), { id: 1 });
  h.presenter.request(build(2), { id: 2 });

  assert.equal(h.pendingFrameCount(), 1);
  assert.equal(h.presenter.getStats().requested, 2);
  assert.equal(h.presenter.getStats().discarded, 1);
  h.flushFrame();

  assert.equal(h.presenter.getStats().built, 1);
  assert.deepEqual(Array.from(h.created[0].frame.data), [2, 2, 3]);
  assert.equal(h.presenter.getStats().inflight, true);
  assert.equal(h.presenter.getStats().pending, false);
});

test("new image stays hidden until complete, then swaps and releases prior URL", () => {
  const h = makeHarness();
  h.presenter.request(build(1), { id: 1 });
  h.flushFrame();
  assert.deepEqual(h.images.map(image => image.style.visibility), ["hidden", "hidden"]);
  assert.deepEqual(h.images.map(image => image.style.display), ["block", "block"]);
  h.images[0].load();
  assert.deepEqual(h.images.map(image => image.style.visibility), ["visible", "hidden"]);
  assert.equal(h.frames[0].generation, 1);
  assert.equal(h.frames[0].stats.id, 1);
  assert.equal("data" in h.frames[0], false);

  h.presenter.request(build(2), { id: 2 });
  h.flushFrame();
  assert.deepEqual(h.images.map(image => image.style.visibility), ["visible", "hidden"]);
  assert.deepEqual(h.revoked, []);
  h.images[1].load();

  assert.deepEqual(h.images.map(image => image.style.visibility), ["hidden", "visible"]);
  assert.deepEqual(h.revoked, ["blob:1"]);
  assert.deepEqual(h.frames.map(frame => frame.generation), [1, 2]);
});

test("a reused hidden buffer does not queue an empty-source error for the next frame", () => {
  const queued = [];
  const h = makeHarness({
    onEmptySource: image => queued.push(() => image.fail(new Error("late empty-source error"))),
  });
  for (const i of [1, 2, 3]) {
    h.presenter.request(build(i));
    h.flushFrame();
    for (const sendError of queued.splice(0)) sendError();
    h.images[(i - 1) % 2].load();
  }
  assert.deepEqual(h.frames.map(frame => frame.generation), [1, 2, 3]);
  assert.equal(h.errors.length, 0);
  h.presenter.dispose();
  assert.deepEqual(h.revoked, ["blob:1", "blob:2", "blob:3"]);
});

test("an in-flight completed frame can show while pending requests collapse to newest", () => {
  const h = makeHarness();
  h.presenter.request(build(1), "first");
  h.flushFrame();
  h.presenter.request(build(2), "replaced");
  h.presenter.request(build(3), "latest");
  assert.equal(h.presenter.getStats().pending, true);
  assert.equal(h.pendingFrameCount(), 0);

  // The current complete transform is allowed to display, so sustained input
  // cannot starve visible updates while image decode takes longer than rAF.
  h.images[0].load();
  assert.equal(h.frames[0].generation, 1);
  assert.equal(h.pendingFrameCount(), 1);
  h.flushFrame();
  assert.equal(h.presenter.getStats().built, 2);
  assert.deepEqual(Array.from(h.created[1].frame.data), [3, 2, 3]);
  h.images[1].load();
  assert.deepEqual(h.frames.map(frame => frame.generation), [1, 3]);
  assert.equal(h.presenter.getStats().discarded, 1);
});

test("load failure preserves visible image, cleans URL, and drains newest pending request", () => {
  const h = makeHarness();
  h.presenter.request(build(1));
  h.flushFrame();
  h.images[0].load();
  h.presenter.request(build(2));
  h.flushFrame();
  h.presenter.request(build(3));
  h.images[1].fail();

  assert.deepEqual(h.images.map(image => image.style.visibility), ["visible", "hidden"]);
  assert.deepEqual(h.revoked, ["blob:2"]);
  assert.equal(h.errors.length, 1);
  assert.equal(h.errors[0].info.phase, "load-error");
  assert.equal(h.pendingFrameCount(), 1);
  h.flushFrame();
  assert.deepEqual(Array.from(h.created[2].frame.data), [3, 2, 3]);
});

test("src setter and URL creation errors preserve current frame and clean up", () => {
  let shouldThrowSrc = false;
  const srcHarness = makeHarness({ srcError: () => shouldThrowSrc });
  srcHarness.presenter.request(build(1));
  srcHarness.flushFrame();
  srcHarness.images[0].load();
  shouldThrowSrc = true;
  srcHarness.presenter.request(build(2));
  srcHarness.flushFrame();
  assert.deepEqual(srcHarness.images.map(image => image.style.visibility), ["visible", "hidden"]);
  assert.deepEqual(srcHarness.revoked, ["blob:2"]);
  assert.equal(srcHarness.errors[0].info.phase, "src-error");

  const urlHarness = makeHarness({ createError: frame => frame.data[0] === 2 });
  urlHarness.presenter.request(build(2));
  urlHarness.flushFrame();
  assert.equal(urlHarness.presenter.getStats().errors, 1);
  assert.equal(urlHarness.presenter.getStats().inflight, false);
  assert.equal(urlHarness.created.length, 0);
});

test("reset invalidates captured callbacks, hides buffers, and revokes URLs", () => {
  const h = makeHarness();
  h.presenter.request(build(1));
  h.flushFrame();
  const oldLoad = h.images[0].onload;
  const oldError = h.images[0].onerror;
  h.presenter.reset();
  h.presenter.request(build(2), "new session");
  h.flushFrame();
  oldLoad();
  oldError(new Error("late error"));

  assert.deepEqual(h.images.map(image => image.style.visibility), ["hidden", "hidden"]);
  assert.deepEqual(h.revoked, ["blob:1"]);
  assert.equal(h.frames.length, 0);
  assert.equal(h.errors.length, 0);
  assert.equal(h.presenter.getStats().inflight, true);
  h.images[0].load();
  assert.equal(h.frames.length, 1);
  assert.equal(h.frames[0].meta, "new session");
});

test("reset cancels queued rAF; dispose blocks future requests and callbacks", () => {
  const h = makeHarness();
  h.presenter.request(build(1));
  assert.equal(h.pendingFrameCount(), 1);
  h.presenter.reset();
  assert.equal(h.pendingFrameCount(), 0);
  assert.equal(h.presenter.getStats().pending, false);

  h.presenter.request(build(2));
  h.flushFrame();
  const oldLoad = h.images[0].onload;
  h.presenter.dispose();
  oldLoad();
  assert.equal(h.presenter.request(build(3)), null);
  assert.equal(h.frames.length, 0);
  assert.equal(h.presenter.getStats().inflight, false);
});

test("load timeout preserves prior complete frame and prevents an endless retry", async () => {
  const h = makeHarness({ loadTimeoutMs: 10 });
  h.presenter.request(build(1));
  h.flushFrame();
  h.images[0].load();
  h.presenter.request(build(2));
  h.flushFrame();
  await new Promise(resolve => setTimeout(resolve, 25));

  assert.deepEqual(h.images.map(image => image.style.visibility), ["visible", "hidden"]);
  assert.equal(h.presenter.getStats().errors, 1);
  assert.equal(h.presenter.getStats().built, 2);
  assert.equal(h.pendingFrameCount(), 0);
  assert.deepEqual(h.revoked, ["blob:2"]);
});
