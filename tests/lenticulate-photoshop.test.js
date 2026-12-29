"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { fakePhotoshop } = require("./helpers/fake-photoshop.js");

function assertClean({ state, documents, source }) {
  assert.deepEqual(documents, [source], "only the source stays open");
  assert.equal(state.live, 0, "all image data was disposed");
}

test("interlacing writes each stripe from the right layer into a new document", async () => {
  const host = fakePhotoshop();
  const result = await host.adapter.interlace(host.job);
  const output = host.documents.find(d => d.id === result.documentId);
  assert.deepEqual([output.name, output.resolution, output.colorProfileName, output.layers.length], ["art lenticular", 8, "Adobe RGB (1998)", 1]);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const k = Math.floor(3 * (((2 * x + 1) * 5) % 32) / 32); // 2.5 LPI at 8 PPI
    assert.deepEqual(output.layers[0].pixel(x, y), [k * 50, (x + 2) * 9, (y + 1) * 9, 255]);
  }
  assert.equal(host.state.live, 0);
  assert.equal(host.state.active, output);
  const again = await host.adapter.interlace(host.job);
  assert.notEqual(again.documentId, result.documentId);
  assert.equal(host.documents.length, 3);
});

test("a failure at any stage leaves only the source, which becomes active again", async () => {
  for (const fail of [{ read: "Frame 1" }, { put: true }, { readback: true }, { profile: true }, { level: 1 }]) {
    const host = fakePhotoshop();
    host.state.fail = fail;
    await assert.rejects(host.adapter.interlace(host.job), undefined, JSON.stringify(fail));
    assertClean(host);
    assert.equal(host.state.active, host.source);
    host.state.fail = {};
    await host.adapter.interlace(host.job); // Not left busy.
  }
});

test("cancelling while reading or writing leaves nothing behind", async () => {
  for (const hook of ["onProgress", "onPut"]) {
    const host = fakePhotoshop();
    host.state[hook] = () => { host.state.cancelled = true; };
    const warn = console.warn;
    console.warn = () => {};
    try { await assert.rejects(host.adapter.interlace(host.job), error => error.cancelled === true); }
    finally { console.warn = warn; }
    assertClean(host);
  }
});

test("a changed or closed source is refused before anything is created", async () => {
  const cases = [
    [h => { h.source.width = 13; }, /size changed/],
    [h => { h.documents.length = 0; }, /no longer open/],
    [h => { h.source.layers.pop(); }, /no longer in the document/],
    [h => { h.job.layerIds = h.job.layerIds.slice(0, 1); }, /at least two/],
    [h => { h.job.layerIds = [h.job.layerIds[0], h.job.layerIds[0]]; }, /only be used once/],
    [h => { h.source.layers[1].pixel = (x, y) => [0, 0, 0, x === 5 && y === 5 ? 254 : 255]; }, /Frame 2 has 1 transparent/],
  ];
  for (const [change, message] of cases) {
    const host = fakePhotoshop();
    change(host);
    const before = host.documents.length;
    await assert.rejects(host.adapter.interlace(host.job), message);
    assert.equal(host.documents.length, before);
    assert.equal(host.state.live, 0);
  }
});

test("anything a direct layer read would lose is reported with a remedy", async () => {
  const cases = [
    [h => { h.source.mode = "CMYKColorMode"; }, /RGB mode/], [h => { h.source.bitsPerChannel = "bitDepth16"; }, /8-bit/],
    [h => { h.source.colorProfileType = "none"; }, /no color profile/], [h => { h.source.pixelAspectRatio = 1.2; }, /square pixels/],
    [(h, l) => { l.kind = "smartObject"; }, /Smart Objects/], [(h, l) => { l.kind = "text"; }, /Only pixel layers/],
    [(h, l) => { l.visible = false; }, /hidden/], [(h, l) => { l.blendMode = "multiply"; }, /blend mode/],
    [(h, l) => { l.opacity = 50; }, /opacity/], [(h, l) => { l.fillOpacity = 0; }, /opacity/],
    [(h, l) => { l.isClippingMask = true; }, /Clipping/], [(h, l) => { l.facts = { hasUserMask: true, userMaskEnabled: true }; }, /mask/],
    [(h, l) => { l.facts = { hasVectorMask: true }; }, /mask/], [(h, l) => { l.facts = { layerFXVisible: true, layerEffects: {} }; }, /effects/],
    [(h, l) => { h.source.layers[0] = h.makeLayer("Group", null, { kind: "group", blendMode: "passThrough", visible: false, layers: [l] }); }, /hidden/],
    [(h, l) => { h.source.layers[0] = h.makeLayer("Group", null, { kind: "group", blendMode: "passThrough", opacity: 40, layers: [l] }); }, /group "Group" has reduced opacity/],
  ];
  for (const [change, message] of cases) {
    const host = fakePhotoshop();
    change(host, host.source.layers[0]);
    const { problems } = await host.adapter.inspectSource(host.source.id, host.job.layerIds);
    assert.ok(problems.some(p => message.test(p.message)), `${message}: ${JSON.stringify(problems)}`);
    await assert.rejects(host.adapter.interlace(host.job), message);
  }
  const host = fakePhotoshop();
  host.source.layers[0].facts = { hasUserMask: true, userMaskEnabled: false, layerFXVisible: false, layerEffects: {} };
  host.source.layers[1] = host.makeLayer("Group", null, { kind: "group", blendMode: "passThrough", layers: [host.source.layers[1]] });
  assert.deepEqual((await host.adapter.inspectSource(host.source.id, host.job.layerIds)).problems, []);
});

test("scanning reports shared coverage, and overlapping requests are refused", async () => {
  const host = fakePhotoshop();
  host.source.layers[0].pixel = x => [0, 0, 0, x < 3 ? 0 : 255];
  const first = host.adapter.scanSource(host.source.id, host.job.layerIds);
  await assert.rejects(host.adapter.interlace(host.job), /still working/);
  const { coverage } = await first;
  assert.deepEqual([coverage.frames, coverage.blocker[2], coverage.blocker[3]], [3, 3, 0]);
  assertClean(host);
});
