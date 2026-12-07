"use strict";

const IDENTITY = Object.freeze({ tx: 0, ty: 0, sx: 1, sy: 1, angle: 0 });

// Scale about the preview centre, rotate clockwise in image coordinates,
// then translate in preview pixels. The affine matrix stores the total offset.
function pairMatrix(transform, width, height) {
  const { tx, ty, sx, sy, angle } = transform || IDENTITY;
  const radians = Number.isFinite(angle) ? angle * (Math.PI / 180) : 0;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const scaleX = Number.isFinite(sx) && sx > 0 ? sx : 1;
  const scaleY = Number.isFinite(sy) && sy > 0 ? sy : 1;
  const a = cos * scaleX;
  const b = -sin * scaleY;
  const c = sin * scaleX;
  const d = cos * scaleY;
  const cx = width / 2;
  const cy = height / 2;
  return {
    a, b, c, d,
    x: cx - a * cx - b * cy + (Number.isFinite(tx) ? tx : 0),
    y: cy - c * cx - d * cy + (Number.isFinite(ty) ? ty : 0),
  };
}

function compose(outer, inner) {
  return {
    a: outer.a * inner.a + outer.b * inner.c,
    b: outer.a * inner.b + outer.b * inner.d,
    c: outer.c * inner.a + outer.d * inner.c,
    d: outer.c * inner.b + outer.d * inner.d,
    x: outer.a * inner.x + outer.b * inner.y + outer.x,
    y: outer.c * inner.x + outer.d * inner.y + outer.y,
  };
}

function layerTransforms(pairs, transformsByLayer, mapWidth, mapHeight, docWidth, docHeight) {
  const docScaleX = docWidth / mapWidth;
  const docScaleY = docHeight / mapHeight;
  let cumulative = pairMatrix(null, mapWidth, mapHeight);
  return pairs.map(({ top }) => {
    // Map the upper layer into its neighbour, then into the bottom reference.
    cumulative = compose(cumulative, pairMatrix(transformsByLayer[top.id], mapWidth, mapHeight));
    const { a, b, c, d, x, y } = cumulative;
    return {
      layer: top,
      matrix: {
        a, b: b * docScaleX / docScaleY, c: c * docScaleY / docScaleX, d,
        x: x * docScaleX, y: y * docScaleY,
      },
    };
  });
}

function transformPoint({ a, b, c, d, x, y }, sourceX, sourceY) {
  return [a * sourceX + b * sourceY + x, c * sourceX + d * sourceY + y];
}

module.exports = { IDENTITY, pairMatrix, layerTransforms, transformPoint };
