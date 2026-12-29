"use strict";

// Settings are kept as the exact text the artist typed. These helpers show that
// text with its unit, like Photoshop's own panels, and read it back.
const LENGTHS = ["width", "height"];
const SUFFIXES = { ppi: "PPI", center: "LPI", step: "LPI", reading: "LPI" };

/** Trim a computed size for a text field. Four decimals are far below a pixel. */
const plain = value => String(Number(value.toFixed(4)));

function fieldText(print, name) {
  const value = print[name];
  const unit = LENGTHS.includes(name) ? print.unit : SUFFIXES[name];
  return unit && value.trim() && Number.isFinite(Number(value)) ? `${value} ${unit}` : value;
}

/** Change a length to the other unit. Text that is not a number is left alone. */
function converted(value, from) {
  const number = Number(value);
  if (!value.trim() || !Number.isFinite(number)) return value;
  // A thousandth of a mm is far below a pixel, and undoes rounding in inches.
  return from === "in" ? String(Number((number * 25.4).toFixed(3))) : plain(number / 25.4);
}

/** Read a field back. The digits are kept exactly unless another unit was typed. */
function readField(print, name, text) {
  const typed = String(text).trim();
  if (LENGTHS.includes(name)) {
    const [, value, suffix] = /^(.*?)\s*(mm|in|inch|inches|")?$/i.exec(typed);
    const unit = !suffix ? print.unit : suffix.toLowerCase() === "mm" ? "mm" : "in";
    print[name] = unit === print.unit ? value : converted(value, unit);
  } else print[name] = typed.replace(/\s*[pl]pi$/i, "");
}

function setUnit(print, unit) {
  if (unit === print.unit) return;
  for (const side of LENGTHS) print[side] = converted(print[side], print.unit);
  print.unit = unit;
}

module.exports = { plain, fieldText, readField, setUnit };
