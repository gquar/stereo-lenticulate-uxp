"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { wireNudgeButtons } = require("../src/nudge-buttons.js");

function makeHarness() {
  let now = 0;
  let pending = null;
  const timers = {
    setTimeout(run, delay) {
      assert.equal(pending, null, "only one nudge timer should be scheduled");
      pending = { run, at: now + delay };
      return pending;
    },
    clearTimeout(timer) {
      if (pending === timer) pending = null;
    },
  };
  const buttons = new Map(
    ["btnUp", "btnDown", "btnLeft", "btnRight"].map(id => [id, new EventTarget()])
  );
  const document = new EventTarget();
  document.getElementById = id => buttons.get(id);
  const window = new EventTarget();
  const steps = [];
  let pairReady = true;
  const cancel = wireNudgeButtons({
    document,
    window,
    step: 2,
    nudge: (...delta) => steps.push(delta),
    canRepeat: () => pairReady,
    timers,
  });
  const emit = (target, type, properties = {}) =>
    target.dispatchEvent(Object.assign(new Event(type), { button: 0, pointerId: 1, ...properties }));
  return {
    left: buttons.get("btnLeft"), right: buttons.get("btnRight"), document, window, emit,
    steps, cancel,
    removePair() { pairReady = false; },
    tick(ms) {
      const end = now + ms;
      while (pending && pending.at <= end) {
        const { run, at } = pending;
        now = at;
        pending = null;
        run();
      }
      now = end;
    },
  };
}

test("a quick pointer click and keyboard activation each nudge once", () => {
  const h = makeHarness();
  h.emit(h.left, "pointerdown");
  h.tick(100);
  h.emit(h.left, "pointerup");
  h.emit(h.left, "click");
  h.tick(500);
  h.emit(h.right, "keydown", { key: " " });
  h.emit(h.right, "click");
  assert.deepEqual(h.steps, [[-2, 0], [2, 0]]);
});

test("a held nudge repeats and outside release stops it without a trailing click", () => {
  const h = makeHarness();
  h.emit(h.right, "pointerdown");
  h.tick(349);
  assert.deepEqual(h.steps, []);
  h.tick(1);
  h.tick(65);
  h.emit(h.document, "pointerup", { pointerId: 2 });
  h.tick(65);
  h.emit(h.document, "pointerup");
  h.emit(h.right, "click");
  h.tick(500);
  assert.deepEqual(h.steps, [[2, 0], [2, 0], [2, 0]]);

  h.emit(h.right, "pointerdown");
  h.emit(h.right, "pointerup");
  h.emit(h.right, "click");
  assert.equal(h.steps.length, 4);
});

test("leaving the button, cancellation, blur and session changes stop repetition", () => {
  for (const cancelGesture of [
    h => h.emit(h.left, "pointerleave"),
    h => h.emit(h.document, "pointercancel"),
    h => h.emit(h.window, "blur"),
    h => h.cancel(),
    h => h.removePair(),
  ]) {
    const h = makeHarness();
    h.emit(h.left, "pointerdown");
    h.tick(350);
    cancelGesture(h);
    h.tick(65);
    h.tick(500);
    assert.deepEqual(h.steps, [[-2, 0]]);
  }
});

test("a canceled press leaves the button available to keyboard activation", () => {
  const h = makeHarness();
  h.emit(h.left, "pointerdown");
  h.cancel();
  h.tick(500);
  h.emit(h.left, "keydown", { key: "Enter" });
  h.emit(h.left, "click");
  assert.deepEqual(h.steps, [[-2, 0]]);
});
