"use strict";

const TIP_HEIGHT = 110; // Room kept for the tallest explanation.
const FIT_CHECK_MS = 50;
const FIT_CHECKS = 20;

/** Small behaviours shared by the Lenticulate and Pitch Test tabs. */
function createControls($) {
  const off = new Set(); // Disabled controls. Plain text buttons need this check.

  let openTip = null;

  const show = (id, visible) => { $(id).style.display = visible ? "" : "none"; };

  function enable(id, enabled) {
    if (enabled) { off.delete(id); $(id).removeAttribute("disabled"); }
    else { off.add(id); $(id).setAttribute("disabled", ""); }
  }

  /** Run a handler on click, and on Enter or Space for plain elements. */
  function onPress(id, handler) {
    const press = () => (off.has(id) ? undefined : handler());
    $(id).addEventListener("click", press);
    if (!["button", "radio"].includes($(id).getAttribute("role"))) return;
    $(id).addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      press();
    });
  }

  /** Fill the chosen half of a two-way switch: { elementId: isChosen }. */
  function choose(halves) {
    for (const id of Object.keys(halves)) {
      $(id).className = halves[id] ? "segment segmentOn" : "segment";
      $(id).setAttribute("aria-checked", String(halves[id]));
    }
  }

  /** Show `<name>Tip` over the pane, level with `<name>Info`, while pointed at. */
  function wireTip(name, paneId) {
    const reveal = shown => () => {
      const pane = $(paneId).getBoundingClientRect();
      const y = $(`${name}Info`).getBoundingClientRect().top - pane.top - 8;
      $(`${name}Tip`).style.top = `${Math.max(0, Math.min(y, pane.height - TIP_HEIGHT))}px`;
      if (shown && openTip && openTip !== name) show(`${openTip}Tip`, false);
      openTip = shown ? name : null;
      show(`${name}Tip`, shown);
    };
    for (const type of ["pointerenter", "focus", "click"]) $(`${name}Info`).addEventListener(type, reveal(true));
    for (const type of ["pointerleave", "blur"]) $(`${name}Info`).addEventListener(type, reveal(false));
  }

  /**
   * Returns fit(image), which sizes a stack to show the image whole. The host
   * reports an old or zero pane size for a moment after a tab opens, a row
   * appears or the panel is resized, so the size is followed for a second.
   * fit returns the size, or null if there is none yet. `onSize` gets each
   * later change.
   */
  function fitter(paneId, stackId, maxScale, onSize = () => {}) {
    let timer = null;
    let size = null;
    return function fit(image) {
      const pane = $(paneId);
      const stack = $(stackId);
      let [width, height, checks] = [0, 0, FIT_CHECKS];
      const apply = () => {
        if (pane.clientWidth === width && pane.clientHeight === height) return false;
        width = pane.clientWidth;
        height = pane.clientHeight;
        const scale = Math.min(maxScale, (width - 4) / image.width, (height - 4) / image.height);
        if (scale <= 0) return false;
        size = { width: Math.max(1, Math.round(image.width * scale)), height: Math.max(1, Math.round(image.height * scale)) };
        stack.style.width = `${size.width}px`;
        stack.style.height = `${size.height}px`;
        return true;
      };
      const follow = () => {
        if (apply() && timer) onSize(size);
        timer = checks-- > 0 ? setTimeout(follow, FIT_CHECK_MS) : null;
      };
      clearTimeout(timer);
      timer = null;
      size = null;
      follow();
      return size;
    };
  }

  return { show, enable, onPress, choose, wireTip, fitter };
}

module.exports = { createControls };
