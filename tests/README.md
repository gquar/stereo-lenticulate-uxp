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
