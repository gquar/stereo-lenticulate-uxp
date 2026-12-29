# Tests and Photoshop verification

Run `npm test` from the plugin directory. The suite uses the built-in Node.js test runner and was checked with Node.js 24.

These tests exercise only pure JavaScript paths:

- `edges.test.js` checks that flat RGB pixels produce no edges and a hard brightness boundary produces a binary Sobel edge mask.
- `preview-draw.test.js` gives the renderers a mocked canvas context and checks fill commands, class counts, and that a moving-layer redraw clears only its overlay while leaving the reference canvas untouched.
- `preview-frame.test.js` checks that the pure RGB frame builder matches the canvas renderer across transforms, clipping, overlap, and missing inputs, and that returned buffers remain independent.
- `preview-resampling.test.js` checks inverse nearest-neighbor mask scaling against independently transformed pixel footprints, including fractional and unequal scales, intentional gaps, separate objects, exact overlap colors, clipping, nudges, and reset.
- `preview-presenter.test.js` uses mocked animation frames, images, and object URLs to check coalesced requests, a bounded queue retaining only the latest pending state, double buffering, load failures, reset/dispose behavior, and resource cleanup.
- `image-blob-frame.test.js` checks the ImageBlob byte adapter's opaque `[A,R,G,B]` conversion, including a multi-row frame backed by a nonzero-offset view.
- `nudge-buttons.test.js` uses mock events and a fake clock to verify single clicks, press-and-hold repetition, release, and cancellation.
- `translation-ui.test.js` drives the panel handlers with mock elements to check slider and nudge synchronization, the scale link toggle, pair navigation, and reset.
- `rotation.test.js` checks the preview pivot and rotation direction, three-layer transform composition, and placement of cropped pixels in the document grid.

The Node suite checks computed frames and mocked interactions. Use Photoshop to verify pixel extraction, native input events, on-screen presentation, and document Apply.

## Photoshop/UXP visual retest

The pure preview builder remains packed RGB. The ImageBlob handoff currently expands each pixel to opaque `[A,R,G,B]` bytes while declaring `pixelFormat: "RGBA"`, `components: 4`, and `hasAlpha: true`. This empirical adapter matches a visual calibration in Photoshop 27.11 on macOS; it does not establish documented ARGB support, and Adobe's ImageBlob reference documents RGB/RGBA formats. Retest this byte order when changing Photoshop/UXP host versions or platforms.

The preview swaps complete image frames during slider interaction. Retest in Photoshop with a real pair loaded:

1. Drag each slider continuously, then make a large jump and release. Check for blank frames, doubled edges, or a visible flash, and confirm the final image matches the exact slider transform after release.
2. Confirm blue stationary edges and red moving edges appear on white, with dark overlap pixels.
3. Exercise reset, load/switch pair, refresh, and panel close/reopen; verify the preview recovers and stale frames do not reappear.
4. If inspecting `window.__getPreviewDiagnostics()`, use it to inspect queue state and `lastLoadedFrame`. Callback timings describe work completion; they do not establish when or whether the screen presented those pixels.

### Translation slider and nudge retest

1. With a pair loaded, drag Offset X and Offset Y. Check that the adjacent value and the preview match, and that the thumb stays in sync when an end button nudges the same axis. Click each arrow once and check that the moving edge map shifts by one step in the expected direction. Focus an arrow and activate it with Space and Enter to check keyboard input. The offset tracks should have room between the quiet Spectrum buttons on both sides.
2. Hold an arrow until it repeats, then release over the button. Check that it stops immediately with no extra step and the preview settles at the last offset.
3. Hold again, move the pointer outside the button, and release. Repeat with panel focus loss or a panel hide. Check that reopening or switching pairs does not resume the repeat.
4. Drag each of the five sliders in both directions and release. Check that the numeric value and preview settle together. If the previous frame is retained after a load failure, check that the status clears once the latest frame loads.

### Rotation and Apply retest

1. In a disposable three-layer document, place asymmetric landmarks away from the canvas centre. Load all three layers and hide unselected artwork that could affect the sampled composite.
2. On the first pair, nudge, unlink and adjust scale, and drag Rotation in each direction. Positive angles turn clockwise. Switch pairs, give the next pair a different rotation, then return to confirm the slider restores the first pair's angle. Reset a pair and confirm the angle and preview return to identity.
3. With mixed transforms on both pairs, Apply. Compare the new layer landmarks with the accumulated alignment, leaving the bottom reference fixed. Reload before a second Apply. Try Apply with a pixel selection or a different document active and confirm Photoshop makes no changes.
4. If the fixture uses transparent layers, confirm their previews retain the original position on the document canvas.

A Photoshop 2027 script exercised the same Apply code with three synthetic off-centre pixel layers. Both moving layers applied successfully, the bottom reference stayed fixed, and all resulting bounds were within one pixel of the independently calculated corners. The script also checked the white-matted composite. Slider and panel event behavior require the interactive retest above.

### Scaling coherence retest

Hold the layer pair, extraction resolution, and panel size fixed. Use a pair with straight building edges, thin curves or diagonals, and separate objects or intentional openings. Inspect the identity preview first: gaps already present in the edge mask are expected to enlarge with the content.

1. With scales linked, compare 1.00, just above 1.00 (one slider step), 1.25, 1.50, 1.75, and 2.00. Check that continuous lines do not acquire extra holes and that thickness does not abruptly double at the first step.
2. Drag continuously and make large jumps, then release. Check responsiveness, shimmer, flicker, blank frames, and the exact final transform. A successful image-load callback alone cannot pass this check.
3. Unlink the axes and enlarge one at a time. Check that openings and separate boundaries remain distinct, including near the preview borders. Exercise nudges and Reset Pair, verifying the stationary reference and identity geometry.
4. Check reduction down to 0.50 separately. Nearest-neighbor sampling can discard thin features during reduction; record whether that makes alignment less useful. This renderer does not infer missing boundaries or provide antialiasing.

Passing the Node suite establishes computed geometry only. Record the Photoshop visual result separately before accepting the scaling change.

### Release candidate check on Photoshop 28.0.0

On macOS, revision `0fc49ae` passed host checks on a disposable 256 × 192 RGB document with two raster layers and one embedded Smart Object. The fixture used off-center 24 × 16 pixel rectangles with an asymmetric interior mark. Each frame was on its own transparent layer, and the Smart Object was the top layer.

- The layer list loaded both pairs. Sampling restored the original visibility of the three fixture layers.
- Scripted UXP events exercised translation, linked and independent scale, rotation, pair navigation, a single nudge, Reset Pair, and Reset All. Reset All retained the selected pair. Document bounds stayed fixed throughout the preview and reset operations.
- Apply rejected an active pixel selection and a different document with matching dimensions. It then transformed both moving layers while keeping the bottom layer fixed. The maximum difference from independently calculated layer bounds was 0.813 document pixels. A second Apply required a reload even after Reset All.
- A separate visible Photoshop dialog using the candidate renderer showed the blue reference and red moving edges after an 8.5° input. A scripted burst of slider input loaded the final frame. A scripted pointer hold repeated a nudge, then stopped on release without an extra click. The preview recovered after invoking the panel hide and show callbacks. Use the interactive checklist above to verify physical pointer input and repeated reopening of the installed panel.

### Recorded Photoshop 27.11 preview result

On November 6, 2026, a manual check in Photoshop 27.11 on macOS confirmed preview colors and geometry, smooth scale dragging, and large scale jumps after calibrating byte order. Console counters also recorded intermittent image-load errors during rapid updates. The presenter now replaces the hidden buffer’s source directly to avoid delayed errors from assigning an empty image source. Repeat the rapid-update checks on the target host before drawing conclusions about remaining load errors.

## Lenticulate pixel probe

`photoshop/pixel-probe.psjs` checks the Photoshop behavior that print generation depends on. Run it with **File > Scripts > Browse**. It uses its own coordinate-coded documents, closes only those, and logs `[PROBE]` lines ending in a `SUMMARY`. It does not need the plugin or change its UXP Developer Tool entry.

On December 28, 2026, all 15 checks passed in Photoshop 28.1.0 on macOS with an 8-bit Adobe RGB (1998) fixture:

- `getPixels` with explicit `documentID` and `layerID` returned exact pixels for an opaque layer beneath a cover and for an offset layer with a hole and partial alpha, including while another document was active. Reads left history, visibility, and layer selection unchanged.
- Returned bounds are trimmed to the layer's pixels. Request chunky data from `getData`; `isChunky` reports `false` even when the returned array is chunky.
- `putPixels` output matched on readback, with the requested dimensions, 720 PPI, and profile.
- PSD, TIFF, and PNG copies reopened with exact pixels, PPI, and profile. TIFF has no DOM save method, so it uses a `save` descriptor. PNG needs the same route because `saveAs.png` dropped the profile. `embedProfiles` must sit beside `as`; placed inside it, the TIFF reopened without a profile.
- A 2880 × 4320 RGBA layer took 47 ms to write and 36 ms to read in one run. This excludes crop, resize, and interlacing.

`registerAutoCloseDocument` takes effect when the outermost modal scope exits. A script already runs inside one, so an abandoned document closed only after the script ended. Automatic cleanup and user cancellation still need checking from the panel. The probe does not cover Smart Objects, masks, effects, blend modes, or other color modes and depths.

## Lenticulate core

`src/lenticulate/` holds the print calculations without any Photoshop calls. Each test compares results with a reference that works differently from the code:

- `lenticulate-axis.test.js` checks frame lookup against hand-calculated patterns, an interval-filling reference, and hashes from a separate Python `Fraction` implementation. It covers all 2880 columns at 49.71 and 49.705 LPI. It also checks print-size rounding and rejected settings.
- `lenticulate-crop.test.js` compares the suggested crop with an exhaustive search on 120 small irregular masks, then checks ties, trimmed frames, partial alpha, limiting frames, and drag limits.
- `lenticulate-interlace.test.js` checks exact copying at 100%, resizing against a direct 2D calculation, and coordinate-coded 96% and 120% crops at 2880 × 4320. It confirms that interlacing uses the pixels of each fully resized frame and that incomplete or transparent jobs are refused.

Conventions: pixel centres are at `u + 0.5`, a centre on a boundary takes the frame that starts there, and positive phase moves stripe boundaries left. Crops are whole document pixels whose short side is rounded to the nearest pixel, so horizontal and vertical resize percentages can differ slightly. Resizing uses Catmull-Rom on the stored 8-bit profile values, widened when shrinking.

On December 28, 2026, one Node.js 24 run on synthetic frames took 0.41 s to resize and interlace four 2900 × 4340 frames to 2880 × 4320, plus 0.42 s to suggest the crop. Peak process memory was 166 MB with one source buffer reused for every frame. Photoshop timing and memory are not measured yet.

## Lenticulate Photoshop connection

`src/lenticulate/photoshop.js` checks the source layers, reads them, creates the output document, and saves it.

`lenticulate-photoshop.test.js` runs it against a stand-in host to check refusals, disposal, cancellation, overlapping requests, and cleanup. `photoshop/generate-probe.psjs` runs the same code in Photoshop on its own documents. Run it with **File > Scripts > Browse** and leave Photoshop alone until it logs `[GENERATE] SUMMARY`.

On December 28, 2026, all 17 checks passed in Photoshop 28.1.0 on macOS, with expected pixels calculated in the script:

- Three trimmed layers beneath unrelated artwork gave the expected shared crop and exact interlaced pixels, in both orders. The result was an unsaved document with one visible layer, 720 PPI, and the source profile.
- The source kept its layers, layer selection, and full undo history. A layer edited in place was read again, and earlier output did not change.
- Injected read, write, and corrupted-write failures left no extra document and returned to the source. A crop with transparent pixels was refused before a document was created.
- Saved PSD, TIFF, and PNG files reopened with exact pixels, PPI, and profile.
- Masked, styled, blended, translucent, hidden, and Smart Object layers were each refused by name.
- Four 3000 × 4500 frames took about 0.2 s to scan, 0.4–0.6 s for the crop suggestion, and 0.6–0.7 s to generate a verified 2880 × 4320 document, across two runs on flat synthetic colors.

Photoshop lists only part of `historyStates` for a document that is not active, so compare history with that document active. User cancellation and automatic closing in the real host still need checking from the panel. Group refusals and clipping masks have only been tested with the stand-in.

## Lenticulate panel

`lenticulate-session.test.js` covers the settings, crop and warnings without a
screen. `lenticulate-panel.test.js` runs the real `main.js` and the ids in
`index.html` against a stand-in DOM and the stand-in Photoshop in
`helpers/fake-photoshop.js`. It covers the tabs, the hand-off from Stereo Align,
review, crop dragging, Interlace, the result preview, Save As and edits made after a review.

Neither replaces a check in Photoshop. Layout, keyboard focus, preview color,
pointer dragging, the save dialog and cancelling still need one.

## Pitch test

`src/pitch/target.js` draws the target without any Photoshop calls. Its stripes use the same frame lookup as interlacing with two views, so an LPI read from the target means the same thing in Lenticulate. Each band starts with a black stripe at its left edge. Labels use a built-in dot font, so the pixels do not depend on installed fonts. Raise `GENERATOR` when the same settings draw different pixels. The number is printed on the target.

- `pitch-target.test.js` checks every stripe pixel against whole-number arithmetic for three ranges. It samples a target once per lens to confirm that the matching band is even and the others drift. It also checks exact band values, ruler length, spacing, refusals, and the settings file.
- `pitch-panel.test.js` drives the tab on a stand-in host: creating, updating in place, leaving other layers alone, putting the old target back after a failure, and passing the reading to Lenticulate.
- `photoshop/pitch-probe.psjs` runs the same code in Photoshop on its own documents. Run it with **File > Scripts > Browse**.

On December 29, 2026, all 8 probe checks passed in Photoshop 28.1.0 on macOS. A 2880 × 4320 target at 720 PPI matched pixel for pixel and took about 0.7 s to create and check. An update replaced only the target layer in one history step, undo restored the previous target, and a simulated failure put it back automatically.

Photoshop can hand an error thrown inside `executeAsModal` back as plain text, so the adapter keeps the original error.

## Lens preview

`src/lenticulate/lens.js` reads a small spot of the finished interlaced raster under each lens and smooths between lenses. Images are drawn at their size on screen, because the host's own resizing leaves jagged edges. A lens reverses the strip beneath it, so the last frame is seen from the left. `lenticulate-lens.test.js` interlaces flat frames with the real print code and checks that each angle shows one frame, that reversing, phase and low sampling show up, that transitions fade evenly across the sheet at 720 and 1000 PPI, and that irregular pixels match a separate numerical integration.

On December 29, 2026, the preview was checked in Photoshop 28.1.0 on macOS with four 4000 × 6000 frames at 49.71 LPI. Transitions faded without strips, the frame label was correct at all 201 slider positions, and a 51-step drag showed 12–14 complete images in 1.1 s.

## Panel run in Photoshop

On December 29, 2026, a temporary script pressed the real panel's controls in Photoshop 28.1.0 on macOS, using only its own documents:

- Three 2880 × 4320 frames were reviewed, interlaced in 0.66 s, and tilted through frames 3, 2 and 1. During a 41-step drag at about 50 events a second, 11 complete images were shown in 0.8 s.
- Save As wrote PSD, TIFF, and PNG files that reopened with the same pixels, 720 PPI, and profile. The script supplied the file, so the native dialog itself was not covered.
- Eight 3000 × 4500 frames were reviewed in 1.3 s and interlaced to 2880 × 4320 in 1.1 s. Each of eight angles showed its own frame.
- A pitch reading set up the fine test and was handed to Lenticulate. A saved PNG target reopened unchanged.
- In Stereo Align, five nudges moved the preview by 10 px. Apply moved the 600 px wide document's layer by 12 px and left the reference fixed. Lenticulate warned while the change was unapplied.
- Previews kept their proportions at four panel sizes, including the 720 × 520 minimum. The script set the page size and did not resize the real window.

Afterwards, the artist checked the native Save As dialog and Photoshop's Cancel button by hand and saw no errors. They also found that Refresh kept the last document's interlaced preview. A second scripted run with a 1200 × 1800 and a 4000 × 3000 document confirmed that Refresh now clears it and that the new document shows its own result.

## Release 1.1.0 check on Photoshop 28.1.0

On December 29, 2026, a scripted run pressed the panel's controls in Photoshop 28.1.0 on macOS, on its own documents. The code matched this release except for the version number.

- **Stereo Align:** a 600 × 400 document with two pixel layers and a Smart Object took different translation, unequal scale, and rotation on each pair. The first pair's values were restored after switching pairs. After Apply, the reference had not moved, and the other layers' bounds were within 0.42 pixels of positions calculated in the script.
- **Lenticular workflow:** a pitch reading was passed from Pitch Test to Lenticulate. Four 4320 × 2880 views were reviewed and interlaced. Lens Preview showed Frame 4 from the left and Frame 1 from the right. PSD, TIFF, and PNG files reopened with identical pixels, resolution, and profile.
