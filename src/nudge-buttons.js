"use strict";

const HOLD_DELAY_MS = 350;
const REPEAT_INTERVAL_MS = 65;

function wireNudgeButtons({ document, window, step, nudge, canRepeat, timers = { setTimeout, clearTimeout } }) {
  let press = null;
  // A completed or cancelled pointer gesture can still produce a click.
  // A fresh pointer or keyboard activation clears that suppression.
  let suppressClickOn = null;

  function stop(cancelled) {
    if (!press) return;
    timers.clearTimeout(press.timer);
    if (cancelled || press.repeated) suppressClickOn = press.button;
    press = null;
  }

  function release(event) {
    if (press && event.pointerId === press.pointerId) stop(false);
  }

  function cancelPointer(event) {
    if (press && event.pointerId === press.pointerId) stop(true);
  }

  function cancel() { stop(true); }

  const buttons = [
    ["btnUp", 0, -step],
    ["btnDown", 0, step],
    ["btnLeft", -step, 0],
    ["btnRight", step, 0],
  ];

  for (const [id, dx, dy] of buttons) {
    const button = document.getElementById(id);
    if (!button) {
      console.warn(`[UI] Missing button #${id}`);
      continue;
    }

    button.addEventListener("pointerdown", event => {
      if (event.button !== 0 || event.isPrimary === false || press) return;
      suppressClickOn = null;
      if (!canRepeat()) return;

      const current = { button, pointerId: event.pointerId, repeated: false, timer: null };
      press = current;
      function repeat() {
        if (press !== current) return;
        if (!canRepeat()) {
          cancel();
          return;
        }
        current.repeated = true;
        nudge(dx, dy);
        if (press === current) current.timer = timers.setTimeout(repeat, REPEAT_INTERVAL_MS);
      }
      current.timer = timers.setTimeout(repeat, HOLD_DELAY_MS);
    });

    button.addEventListener("pointerup", release);
    button.addEventListener("pointercancel", cancelPointer);
    button.addEventListener("pointerleave", event => {
      if (press && press.button === button) cancelPointer(event);
    });
    button.addEventListener("blur", () => {
      if (press && press.button === button) cancel();
    });
    button.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        if (press && press.button === button) cancel();
        if (suppressClickOn === button) suppressClickOn = null;
      }
    });
    button.addEventListener("click", () => {
      if (press && press.button === button) stop(false);
      if (suppressClickOn === button) {
        suppressClickOn = null;
        return;
      }
      nudge(dx, dy);
    });
  }

  document.addEventListener("pointerup", release, true);
  document.addEventListener("pointercancel", cancelPointer, true);
  window.addEventListener("blur", cancel);
  return cancel;
}

module.exports = { wireNudgeButtons };
