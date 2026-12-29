"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { openPanel, tick } = require("./helpers/open-panel.js");
const { drawTarget } = require("../src/pitch/target.js");

// Small enough to check quickly, with every rule still in force.
async function openSmall(files) {
  const ui = openPanel(files);
  await ui.click("tabPitch");
  await ui.type("pitchPpi", "150");
  return ui;
}
const summary = ui => ui.$("pitchSummary").textContent;
const matches = (layer, target) => {
  for (let y = 0; y < target.height; y += 5) for (let x = 0; x < target.width; x += 3) {
    if (layer.pixel(x, y)[0] !== target.data[(y * target.width + x) * 3]) return false;
  }
  return true;
};
const settings = { unit: "in", width: "4", height: "6", ppi: "150", bands: "9", center: "50", step: "0.25" };

test("a target is created once, then updated in place, and other layers are left alone", async () => {
  const ui = await openSmall();
  assert.equal(ui.$("pitchMain").style.display, "flex");
  assert.equal(ui.$("lentMain").style.display, "none");
  assert.equal(ui.$("pitchRange").textContent, "49.00 to 51.00 LPI");
  assert.equal(ui.$("pitchCenter").value, "50 LPI");
  assert.equal(ui.$("btnPitchSave").disabled, true);
  await ui.click("btnPitchMake");
  const doc = ui.output();
  assert.deepEqual([doc.name, doc.width, doc.height, doc.resolution, doc.layers[0].name], ["Pitch test", 600, 900, 150, "Pitch test"]);
  assert.ok(matches(doc.layers[0], drawTarget(settings)));
  assert.equal(ui.$("btnPitchSave").disabled, false);

  const note = ui.host.makeLayer("My notes", () => [1, 2, 3, 255]);
  doc.layers.unshift(note);
  await ui.type("pitchStep", "0.1");
  assert.equal(ui.$("btnPitchMake").textContent, "Update Target");
  assert.equal(ui.$("btnPitchSave").disabled, true, "an outdated target is not saved by mistake");
  assert.match(summary(ui), /Update the target/);
  await ui.click("btnPitchMake");
  assert.equal(ui.host.documents.length, 2, "still the source and one target");
  assert.ok(matches(doc.layers[1], drawTarget({ ...settings, step: "0.1" })));
  assert.deepEqual(note.pixel(0, 0), [1, 2, 3, 255]);

  // Another size never stretches or resizes the old test.
  await ui.type("pitchWidth", "5");
  assert.equal(ui.$("btnPitchMake").textContent, "Create Target");
  await ui.click("btnPitchMake");
  assert.equal(ui.host.documents.length, 3);
  assert.equal(doc.width, 600);

  // A closed document is replaced by a new one.
  ui.host.documents.pop();
  ui.$("pitchFooter").dispatchEvent(new Event("pointerenter"));
  assert.equal(ui.$("btnPitchMake").textContent, "Create Target");
  assert.equal(ui.$("btnPitchSave").disabled, true);
  await ui.click("btnPitchFine");
  assert.equal(ui.$("btnPitchMake").textContent, "Create Target");
  assert.equal(ui.host.state.live, 0);
});

test("a failed update puts the old target back", async () => {
  const ui = await openSmall();
  await ui.click("btnPitchMake");
  await ui.type("pitchStep", "0.1");
  ui.host.state.fail = { readback: true };
  await ui.click("btnPitchMake");
  assert.match(summary(ui), /do not match/);
  assert.ok(matches(ui.output().layers[0], drawTarget(settings)));
  ui.host.state.fail = {};
  await ui.click("btnPitchMake");
  assert.ok(matches(ui.output().layers[0], drawTarget({ ...settings, step: "0.1" })));
});

test("the best band leads to a fine test and then to Lenticulate", async () => {
  const ui = await openSmall();
  for (const id of ["btnPitchRefine", "btnPitchUse"]) assert.equal(ui.$(id).disabled, true, id);
  await ui.type("pitchReading", "49.75");
  assert.equal(ui.$("pitchReading").value, "49.75 LPI");
  await ui.click("btnPitchRefine");
  assert.equal(ui.$("pitchRange").textContent, "49.55 to 49.95 LPI");
  assert.equal(ui.$("btnPitchFine").getAttribute("aria-checked"), "true");
  await ui.click("btnPitchWide");
  assert.equal(ui.$("pitchRange").textContent, "49.00 to 51.00 LPI", "the wide test is kept");
  await ui.type("pitchReading", "49.71 lpi");
  await ui.click("btnPitchUse");
  assert.equal(ui.$("lentMain").style.display, "flex");
  assert.equal(ui.$("lentLpi").value, "49.71");
  await ui.click("btnLentReview");
  assert.equal(ui.$("lentLpi").value, "49.71", "reviewing frames keeps it");
});

test("problems are explained, and units and settings are remembered", async () => {
  const files = new Map();
  const ui = await openSmall(files);
  await ui.type("pitchBands", "8");
  assert.match(summary(ui), /odd number/);
  assert.equal(ui.$("btnPitchMake").disabled, true);
  await ui.type("pitchBands", "7");
  await ui.click("btnPitchMm");
  assert.equal(ui.$("pitchWidth").value, "101.6 mm");
  await tick(20);
  const again = openPanel(files);
  await tick(20);
  await again.click("tabPitch");
  assert.deepEqual(["pitchBands", "pitchWidth", "pitchPpi"].map(id => again.$(id).value), ["7", "101.6 mm", "150 PPI"]);
  assert.equal(again.$("btnPitchMm").getAttribute("aria-checked"), "true");

  files.set("pitch-test.json", "not json");
  const fresh = openPanel(files);
  await tick(20);
  assert.equal(fresh.$("pitchPpi").value, "720 PPI");
});

test("the preview keeps its shape when the tab opens before it has a size", async () => {
  const ui = openPanel();
  ui.$("pitchPane").clientWidth = ui.$("pitchPane").clientHeight = 0;
  await ui.click("tabPitch");
  ui.$("pitchPane").clientWidth = 404;
  ui.$("pitchPane").clientHeight = 304;
  await tick(120);
  const { width, height } = ui.$("pitchStack").style;
  assert.ok(Math.abs(parseFloat(width) / parseFloat(height) - 4 / 6) < 0.01, `${width} x ${height}`);
  assert.equal(ui.images.length, 1);
});

test("one explanation is open at a time", async () => {
  const ui = openPanel();
  await ui.click("tabPitch");
  const open = () => ["Bands", "Print", "Reading"].filter(name => ui.$(`pitch${name}Tip`).style.display === "");
  const send = (name, type) => ui.$(`pitch${name}Info`).dispatchEvent(new Event(type));
  send("Bands", "pointerenter");
  assert.deepEqual(open(), ["Bands"]);
  send("Reading", "click");
  assert.deepEqual(open(), ["Reading"]);
  send("Reading", "pointerleave");
  assert.deepEqual(open(), []);
});
