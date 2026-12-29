"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { openPanel, tick, timers } = require("./helpers/open-panel.js");

const loadAlign = (ui, transform) => ui.run(`
  loadedDocId = ${ui.host.source.id};
  loadedLayers = ${JSON.stringify(ui.host.job.layerIds)}.map(id => ({ id, name: "L" + id }));
  pairs = [{ bottom: loadedLayers[0], top: loadedLayers[1] }, { bottom: loadedLayers[1], top: loadedLayers[2] }];
  transformsByLayer = { [loadedLayers[1].id]: ${JSON.stringify(transform)} };
`);
const moved = { tx: 4, ty: 0, sx: 1, sy: 1, angle: 0 };

test("tabs swap the views, keep separate messages and stop a held nudge", async t => {
  timers.strict = false;
  t.after(() => { timers.strict = true; });
  const ui = openPanel();
  const views = () => ["main", "appFooter", "lentMain", "lentFooter"].map(id => ui.$(id).style.display !== "none");
  assert.deepEqual(views(), [true, true, false, false]);
  loadAlign(ui, moved);
  ui.run(`renderCurrentPair = async () => {}; loadedDocSize = { width: 12, height: 9 };`);
  ui.$("btnRight").dispatchEvent(Object.assign(new Event("pointerdown"), { button: 0, pointerId: 3 }));
  await tick(380);
  const held = ui.run("transformsByLayer[loadedLayers[1].id].tx");
  assert.ok(held > 4, "the nudge is repeating");
  await ui.click("tabLenticulate");
  assert.deepEqual(views(), [false, false, true, true]);
  assert.deepEqual([ui.$("tabAlign").getAttribute("aria-selected"), ui.$("tabLenticulateWrap").className], ["false", "tab tabActive"]);
  await tick(150);
  assert.equal(ui.run("transformsByLayer[loadedLayers[1].id].tx"), held, "the nudge stopped");

  ui.run(`setStatus("late alignment message")`);
  assert.notEqual(ui.$("statusText").textContent, "late alignment message");
  await ui.click("tabAlign");
  assert.deepEqual(views(), [true, true, false, false]);
  assert.equal(ui.$("statusText").textContent, "late alignment message");
  assert.equal(ui.run("transformsByLayer[loadedLayers[1].id].tx"), held, "pending work is kept");
});

test("prepared layers go from review to an interlaced, previewed and saved document", async () => {
  const ui = openPanel();
  await ui.click("tabLenticulate");
  assert.deepEqual(ui.frames(), ["Frame 1", "Frame 2", "Frame 3"]);
  for (const id of ["btnLentInterlace", "btnLentSave", "btnLentPreview", "btnLentRestore"]) assert.equal(ui.$(id).disabled, true, id);
  ui.$("btnLentPreview").dispatchEvent(new Event("click")); // A plain element still gets clicks.
  assert.match(ui.$("btnLentFrames").className, /viewSwitchOn/);
  await ui.click("btnLentReview");
  assert.equal(ui.$("lentFrameLabel").textContent, "Frame 1");
  assert.equal(ui.images.at(-1).colorProfile, "Adobe RGB (1998)");
  assert.match(ui.$("lentSummary").textContent, /measured LPI/);
  // Filled without any typing event, as dictation tools do: used on the next action.
  ui.$("lentLpi").value = "2.5";
  await ui.click("btnLentNext");
  assert.equal(ui.$("lentSummary").textContent, "Ready to interlace.");
  await ui.click("btnLentPrev");
  assert.match(ui.$("lentOutput").textContent, /^12 × 9 px/);
  await ui.click("btnLentInterlace");

  const output = ui.output();
  for (let x = 0; x < 12; x++) {
    const k = Math.floor(3 * (((2 * x + 1) * 5) % 32) / 32);
    assert.deepEqual(output.layers[0].pixel(x, 4), [k * 50, x * 9, 36, 255]);
  }
  // The result is previewed in the panel, and can be compared with the frames.
  assert.match(ui.$("statusText").textContent, /Save As/);
  assert.equal(ui.$("lentFrameNav").style.display, "none");
  assert.match(ui.$("btnLentPreview").className, /viewSwitchOn/);
  assert.deepEqual([ui.images.at(-1).width, ui.images.at(-1).height, ui.images.at(-1).colorProfile], [18, 14, "Adobe RGB (1998)"], "drawn at the size on screen");
  await ui.click("btnLentFrames");
  assert.equal(ui.$("lentFrameNav").style.display, "");

  output.saveAs = { psd: async entry => ui.saves.push(entry.name) };
  await ui.click("btnLentSave");
  assert.deepEqual(ui.files.asked, { name: "art lenticular.psd", types: ["psd"] });
  assert.deepEqual(ui.saves, [], "cancelling the dialog saves nothing");
  ui.files.next = { name: "print.psd", nativePath: "/x/print.psd" };
  await ui.click("btnLentSave");
  assert.deepEqual(ui.saves, ["print.psd"]);
  // It can be saved again in another format without interlacing again.
  ui.files.next = null;
  ui.$("lentFormat").selectedIndex = 1;
  ui.$("lentFormat").dispatchEvent(new Event("change"));
  await ui.click("btnLentSave");
  assert.deepEqual(ui.files.asked, { name: "art lenticular.tif", types: ["tif"] });

  // Changing a setting makes the result out of date; changing it back does not.
  await ui.type("lentLpi", "3");
  assert.equal(ui.$("btnLentSave").disabled, true);
  assert.match(ui.$("lentSummary").textContent, /Interlace again before saving/);
  await ui.type("lentLpi", "2.5");
  assert.equal(ui.$("btnLentSave").disabled, false);

  // Units sit inside the fields. Switching them alone does not outdate the result.
  assert.match(ui.$("lentWidth").value, /^\S+ in$/);
  const width = ui.$("lentWidth").value;
  await ui.click("btnLentMm");
  assert.match(ui.$("lentWidth").value, / mm$/);
  assert.deepEqual(["btnLentIn", "btnLentMm"].map(id => ui.$(id).getAttribute("aria-checked")), ["false", "true"]);
  assert.equal(ui.$("btnLentSave").disabled, false);
  await ui.click("btnLentMm"); // Already chosen: nothing changes.
  await ui.click("btnLentIn");
  assert.equal(ui.$("lentWidth").value, width);
  await ui.type("lentPpi", ui.$("lentPpi").value.replace(" PPI", ""));
  assert.match(ui.$("lentPpi").value, / PPI$/);

  // Explanations appear only while pointed at.
  assert.equal(ui.$("lentLensTip").style.display, "none");
  ui.$("lentLensInfo").dispatchEvent(new Event("pointerenter"));
  assert.equal(ui.$("lentLensTip").style.display, "");
  ui.$("lentLensInfo").dispatchEvent(new Event("pointerleave"));
  assert.equal(ui.$("lentLensTip").style.display, "none");

  // Reverse and interlace again without another review.
  ui.$("btnLentReverse").dispatchEvent(Object.assign(new Event("keydown"), { key: "Enter" }));
  assert.deepEqual(ui.frames(), ["Frame 3", "Frame 2", "Frame 1"]);
  assert.equal(ui.$("btnLentReverse").getAttribute("aria-pressed"), "true");
  await ui.click("btnLentInterlace");
  assert.equal(ui.host.documents.length, 3);
  assert.equal(ui.output().layers[0].pixel(0, 0)[0], 100);
});

test("frame names stay with their layers when reversed, refreshed or left out", async () => {
  const ui = openPanel();
  await ui.click("tabLenticulate");
  await ui.click("btnLentReverse");
  await ui.click("btnLentRefresh");
  assert.deepEqual(ui.frames(), ["Frame 3", "Frame 2", "Frame 1"], "the switch survives a refresh");
  const box = ui.$("lentFrames").children[1].children[0]; // Leave out Frame 2.
  box.checked = false;
  box.dispatchEvent(new Event("change"));
  await ui.click("btnLentReview");
  assert.equal(ui.$("lentFrameLabel").textContent, "Frame 3");
  await ui.click("btnLentNext");
  assert.equal(ui.$("lentFrameLabel").textContent, "Frame 1");
  await ui.click("btnLentReverse");
  assert.deepEqual(ui.frames(), ["Frame 1", "Frame 2", "Frame 3"]);
  assert.equal(ui.$("btnLentReverse").getAttribute("aria-pressed"), "false");
});

test("one crop is shared by every frame and can be moved, restored or made exact", async () => {
  const ui = openPanel();
  await ui.click("tabLenticulate");
  await ui.click("btnLentReview");
  await ui.type("lentLpi", "2.5");
  await ui.type("lentWidth", "1");
  await ui.type("lentHeight", "0.75"); // 8 × 6 px
  const resize = () => ui.$("lentResize").textContent;
  assert.match(resize(), /^66\.67%/);
  ui.pointer("pointerdown", 12, 9); // Bottom-right corner inwards.
  ui.pointer("pointermove", 8, 6);
  ui.pointer("pointerup", 8, 6);
  assert.match(resize(), /copied exactly/);
  ui.pointer("pointerdown", 4, 3); // Drag the middle.
  ui.pointer("pointermove", 6, 5);
  ui.pointer("pointerup", 6, 5);
  await ui.click("btnLentNext");
  assert.equal(ui.$("lentFrameLabel").textContent, "Frame 2");
  await ui.click("btnLentInterlace");
  assert.deepEqual(ui.output().layers[0].pixel(0, 0).slice(1), [18, 18, 255], "cropped from 2, 2");
  await ui.click("btnLentRestore");
  assert.match(resize(), /^66\.67%/);
  await ui.click("btnLentExact");
  assert.match(resize(), /copied exactly/);
  await ui.click("btnLentInterlace");
  assert.deepEqual(ui.output().layers[0].pixel(0, 0).slice(1), [18, 9, 255], "cropped from 2, 1");
});

test("unapplied or incomplete alignment asks first, and new changes ask again", async () => {
  const ui = openPanel();
  loadAlign(ui, moved);
  await ui.click("tabLenticulate");
  assert.match(ui.notice(), /not applied/);
  assert.equal(ui.$("btnLentReview").disabled, true);
  await ui.click("btnLentAccept");
  assert.equal(ui.notice(), "");
  await ui.click("btnLentReview");
  await ui.type("lentLpi", "2.5");
  await ui.click("tabAlign");
  ui.run("transformsByLayer[loadedLayers[2].id] = { tx: 0, ty: 3, sx: 1, sy: 1, angle: 0 }");
  await ui.click("tabLenticulate");
  assert.match(ui.notice(), /not applied/);
  assert.equal(ui.$("btnLentInterlace").disabled, true);
  await ui.click("btnLentReturn");
  assert.notEqual(ui.$("main").style.display, "none");

  ui.run("appliedTransforms = { ...transformsByLayer }"); // A complete Apply.
  await ui.click("tabLenticulate");
  assert.equal(ui.$("btnLentInterlace").disabled, false);
  await ui.click("tabAlign");
  ui.run("applyIncomplete = true");
  await ui.click("tabLenticulate");
  assert.match(ui.notice(), /did not finish/);

  const other = openPanel(); // Alignment of a different document is ignored.
  loadAlign(other, moved);
  other.run("loadedDocId = 999");
  await other.click("tabLenticulate");
  assert.equal(other.notice(), "");
});

test("Apply records exactly what was submitted, and flags failures", async () => {
  const ui = openPanel();
  loadAlign(ui, moved);
  ui.run(`
    loadedDocSize = { width: 12, height: 9 };
    edgeCache.set(loadedLayers[0].id, 12, 9, new Uint8Array(108));
    applyModule.applyToDocument = async () => ({ applied: 1, skipped: 1, failed: 0, blocked: null });
  `);
  assert.equal(ui.run("_alignState().pending"), true);
  await ui.run("_onApplyToDocument()");
  assert.deepEqual([ui.run("_alignState().pending"), ui.run("transformsNeedReload")], [false, true]);
  ui.run("_resetAlignment(true)");
  assert.equal(ui.run("_alignState().pending"), false);
  ui.run(`transformsNeedReload = false; applyModule.applyToDocument = async () => ({ applied: 1, skipped: 1, failed: 1, blocked: null });`);
  await ui.run("_onApplyToDocument()");
  assert.equal(ui.run("_alignState().incomplete"), true);
});

test("edits after the review are read again, and a changed crop is shown first", async () => {
  const ui = openPanel();
  await ui.click("tabLenticulate");
  await ui.click("btnLentReview");
  await ui.type("lentLpi", "2.5");
  const layer = ui.host.source.layers.at(-1); // Frame 0
  layer.pixel = () => [7, 8, 9, 255];
  ui.host.source.activeHistoryState = { id: 2 };
  await ui.click("btnLentInterlace");
  assert.deepEqual(ui.output().layers[0].pixel(0, 0), [7, 8, 9, 255]);

  layer.pixel = x => [7, 8, 9, x < 4 ? 0 : 255];
  ui.host.source.activeHistoryState = { id: 3 };
  await ui.click("btnLentInterlace");
  assert.equal(ui.host.documents.length, 2, "nothing new was created");
  assert.match(ui.notice(), /suggested crop/);
  await ui.click("btnLentInterlace");
  assert.equal(ui.host.documents.length, 3);
});

test("problems are listed by layer, and closing the source clears the review", async () => {
  const ui = openPanel();
  await ui.click("tabLenticulate");
  ui.host.source.layers[1].opacity = 50;
  await ui.click("btnLentReview");
  assert.match(ui.notice(), /Frame 2 \(Frame 1\): The layer has reduced opacity/);
  ui.host.source.layers[1].opacity = 100;
  await ui.click("btnLentReview");
  assert.equal(ui.notice(), "");
  ui.panel.hide();
  ui.host.documents.length = 0;
  ui.host.state.active = null;
  ui.panel.show();
  assert.equal(ui.$("btnLentInterlace").disabled, true);
  assert.equal(ui.$("docInfo").textContent, "No document loaded.");
});

test("the lens preview tilts through the interlaced frames", async () => {
  const ui = openPanel();
  await ui.click("tabLenticulate");
  assert.equal(ui.$("btnLentLens").disabled, true);
  await ui.click("btnLentReview");
  await ui.type("lentPpi", "240"); // 240 px wide
  await ui.type("lentLpi", "20"); // 12 px per lens, 4 per view
  await ui.type("lentWidth", "1");
  await ui.type("lentHeight", "0.75");
  await ui.click("btnLentInterlace");
  assert.equal(ui.$("lentTilt").style.display, "none");
  await ui.click("btnLentLens");
  assert.equal(ui.$("lentTilt").style.display, "");
  ui.$("lentPane").clientHeight = 154; // The slider row takes its space a moment later.
  await tick(80);
  assert.deepEqual([ui.$("lentStack").style.width, ui.$("lentStack").style.height], ["200px", "150px"]);
  ui.$("lentPane").clientHeight = 34;
  await ui.click("btnLentPreview");
  await tick(80);
  assert.deepEqual([ui.$("lentStack").style.width, ui.$("lentStack").style.height], ["40px", "30px"]);
  ui.$("lentPane").clientHeight = 154; // Resizing the panel can also be reported late.
  await tick(80);
  assert.equal(ui.$("lentStack").style.width, "200px");
  await ui.click("btnLentLens");
  await tick(80);
  assert.equal(ui.$("lentFrameNav").style.display, "none");
  assert.equal(ui.$("lentSeen").textContent, "Frame 2", "starts on a frame, not between two");
  const tilt = async value => {
    ui.$("lentTiltSlider").value = value;
    ui.$("lentTiltSlider").dispatchEvent(new Event("input"));
    await tick(25);
    return ui.$("lentSeen").textContent;
  };
  const before = ui.images.length;
  assert.equal(await tilt(33), "Frame 3", "from the left you see the last frame");
  assert.equal(await tilt(167), "Frame 1");
  assert.match(await tilt(67), /^Frames 2 \+ 3$/);
  assert.equal(ui.images.length, before + 3);
  for (let value = 0; value <= 200; value++) {
    ui.$("lentTiltSlider").value = value;
    ui.$("lentTiltSlider").dispatchEvent(new Event("input"));
    assert.match(ui.$("lentSeen").textContent, /^(Frame \d|Frames \d \+ \d)$/, `at ${value}`);
  }
  await tick(25);
  assert.equal(ui.images.at(-1).colorProfile, "Adobe RGB (1998)");

  // Labels follow the layers when the order is reversed.
  await ui.click("btnLentReverse");
  await tilt(33);
  assert.equal(ui.$("lentSeen").textContent, "Frame 3", "the made image has not changed yet");
  await ui.click("btnLentInterlace");
  await ui.click("btnLentLens");
  assert.equal(await tilt(33), "Frame 1");
  await ui.click("btnLentFrames");
  assert.equal(ui.$("lentTilt").style.display, "none");
});

test("refreshing for another document drops the last document's result", async () => {
  const ui = openPanel();
  await ui.click("tabLenticulate");
  await ui.click("btnLentReview");
  await ui.type("lentLpi", "2.5");
  await ui.click("btnLentInterlace");
  await ui.click("btnLentLens");
  const made = ui.output();

  const other = ui.host.makeDocument({ name: "bigger.psd", width: 24, height: 16, resolution: 8, profile: "sRGB" },
    [1, 0].map(k => ui.host.makeLayer(`Big ${k}`, () => [200 + k, 1, 2, 255])));
  await ui.click("btnLentRefresh");
  assert.match(ui.$("docInfo").textContent, /^bigger\.psd/);
  assert.match(ui.$("btnLentFrames").className, /viewSwitchOn/);
  for (const id of ["btnLentPreview", "btnLentLens", "btnLentSave"]) assert.equal(ui.$(id).disabled, true, id);
  assert.equal(ui.$("lentTilt").style.display, "none");
  assert.ok(ui.host.documents.includes(made), "the finished document itself stays open");
  await ui.click("btnLentReview");
  for (const id of ["btnLentPreview", "btnLentLens"]) assert.equal(ui.$(id).disabled, true, `${id} after review`);

  await ui.click("btnLentInterlace");
  assert.equal(ui.output().layers[0].pixel(0, 0)[1], 1);
  assert.deepEqual([ui.images.at(-1).width, ui.images.at(-1).height, ui.images.at(-1).colorProfile], [36, 24, "sRGB"]);
  await ui.click("btnLentLens");
  assert.deepEqual([ui.images.at(-1).width, ui.images.at(-1).height], [36, 24]);
  assert.notEqual(other, ui.output());
});
