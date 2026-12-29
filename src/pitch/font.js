"use strict";

// A 5 × 7 dot font holding only what the target prints. Drawing the labels here
// keeps the target identical on every computer, whatever fonts are installed.
const GLYPHS = {
  "0": "01110 10001 10001 10001 10001 10001 01110",
  "1": "00100 01100 00100 00100 00100 00100 01110",
  "2": "01110 10001 00001 00010 00100 01000 11111",
  "3": "11111 00010 00100 00010 00001 10001 01110",
  "4": "00010 00110 01010 10010 11111 00010 00010",
  "5": "11111 10000 11110 00001 00001 10001 01110",
  "6": "00110 01000 10000 11110 10001 10001 01110",
  "7": "11111 00001 00010 00100 01000 01000 01000",
  "8": "01110 10001 10001 01110 10001 10001 01110",
  "9": "01110 10001 10001 01111 00001 00010 01100",
  ".": "0 0 0 0 0 0 1",
  " ": "000 000 000 000 000 000 000",
  E: "11111 10000 10000 11110 10000 10000 11111",
  I: "111 010 010 010 010 010 111",
  M: "10001 11011 10101 10101 10001 10001 10001",
  N: "10001 11001 10101 10011 10001 10001 10001",
  P: "11110 10001 10001 11110 10000 10000 10000",
  S: "01111 10000 10000 01110 00001 00001 11110",
  T: "11111 00100 00100 00100 00100 00100 00100",
  V: "10001 10001 10001 10001 10001 01010 00100",
};
const ROWS = 7;

const glyph = character => {
  if (!GLYPHS[character]) throw new RangeError(`No glyph for "${character}".`);
  return GLYPHS[character].split(" ");
};

/** Width in dots, with one empty dot between characters. */
const textWidth = text => [...text].reduce((sum, c) => sum + glyph(c)[0].length + 1, -1);

/** Call `dot(column, row)` for every filled dot. */
function eachDot(text, dot) {
  let left = 0;
  for (const character of text) {
    const rows = glyph(character);
    rows.forEach((bits, row) => {
      for (let i = 0; i < bits.length; i++) if (bits[i] === "1") dot(left + i, row);
    });
    left += rows[0].length + 1;
  }
}

module.exports = { ROWS, textWidth, eachDot };
