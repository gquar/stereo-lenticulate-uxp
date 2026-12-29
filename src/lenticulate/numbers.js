"use strict";

// Decimal settings are held as exact fractions. Binary floating point can put
// a pixel centre on the wrong side of a frame boundary (720 PPI is safe at
// 49.71 LPI, but D=3, p=2, N=3 already fails at the sixth pixel).
const DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?$/;

/** Parse a plain decimal such as "49.705" into { n, d } BigInts, d > 0. */
function parseDecimal(value, name = "Value") {
  const text = String(value ?? "").trim();
  const match = DECIMAL.exec(text);
  const digits = match && (match[2] + (match[3] || ""));
  if (!digits) throw new RangeError(`${name} must be a plain decimal number.`);
  if (digits.length > 24) throw new RangeError(`${name} has too many digits.`);
  const n = BigInt(digits);
  return { n: match[1] === "-" ? -n : n, d: 10n ** BigInt((match[3] || "").length) };
}

function parsePositive(value, name) {
  const fraction = parseDecimal(value, name);
  if (fraction.n <= 0n) throw new RangeError(`${name} must be greater than zero.`);
  return fraction;
}

function requireInteger(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

module.exports = { parseDecimal, parsePositive, requireInteger };
