# Node Unit Tests

Run from the plugin directory with `npm test` (requires Node.js with the built-in `node:test` module).

These tests exercise only pure JavaScript paths:

- `edges.test.js` checks that flat RGB pixels produce no edges and a hard brightness boundary produces a binary Sobel edge mask.
- `preview-draw.test.js` gives the renderers a mocked canvas context and checks fill commands, class counts, and that a moving-layer redraw clears only its overlay while leaving the reference canvas untouched.
- `preview-frame.test.js` checks that the pure RGB frame builder matches the canvas renderer across transforms, clipping, overlap, and missing inputs, and that returned buffers remain independent.
- `preview-presenter.test.js` uses mocked animation frames, images, and object URLs to check coalesced requests, a bounded queue retaining only the latest pending state, double buffering, load failures, reset/dispose behavior, and resource cleanup.
- `image-blob-frame.test.js` checks the ImageBlob byte adapter's opaque `[A,R,G,B]` conversion, including a multi-row frame backed by a nonzero-offset view.

They do **not** load Photoshop, call UXP APIs, test `imaging.getPixels()`, reproduce slider event timing, inspect pixels actually presented by the UXP canvas, or detect flicker/near-blank presentation. Passing `npm test` is not evidence that the Photoshop preview is visually stable. That still requires a Photoshop/UXP run.

## Photoshop/UXP visual retest

The pure preview builder remains packed RGB. The ImageBlob handoff currently expands each pixel to opaque `[A,R,G,B]` bytes while declaring `pixelFormat: "RGBA"`, `components: 4`, and `hasAlpha: true`. This empirical adapter matches a visual calibration in Photoshop 27.11 on macOS; it does not establish documented ARGB support, and Adobe's ImageBlob reference documents RGB/RGBA formats. Retest this byte order when changing Photoshop/UXP host versions or platforms.

The preview now swaps loaded image frames live during slider interaction without the previous 300 ms debounce. Retest in Photoshop with a real pair loaded:

1. Drag each slider continuously, then make a large jump and release. Check for blank frames, doubled edges, or a visible flash, and confirm the final image matches the exact slider transform after release.
2. Confirm blue stationary edges and red moving edges appear on white, with dark overlap pixels.
3. Exercise reset, load/switch pair, refresh, and panel close/reopen; verify the preview recovers and stale frames do not reappear.
4. If inspecting `window.__getPreviewDiagnostics()`, use it to inspect queue state and `lastLoadedFrame`. Callback timings describe work completion; they do not establish when or whether the screen presented those pixels.

### Latest host result (2026-11-06)

In Photoshop 27.11 on macOS, the user visually confirmed the alpha-first calibration, then confirmed the reloaded real preview has correct colors and geometry and smooth scale dragging/large jumps. This is a manual result for that host, not automated presentation coverage. Host console counters also recorded intermittent load-error events during rapid updates; their cause remains unresolved. A read-only review identified delayed errors from `img.src = ""` as a hypothesis to test separately. No source-clearing change was made as part of the byte-order correction.
