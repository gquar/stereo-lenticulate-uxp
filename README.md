# Stereo Lenticulate

Stereo Lenticulate is an Adobe Photoshop UXP panel for preparing stereoscopic and lenticular prints. Align the views, measure your lens sheet, interlace the frames, and preview the tilt without leaving Photoshop.

- **Stereo Align** lines up image layers in pairs with a color-coded edge preview, so users can quickly transform the layers in the plugin window without needing to manually adjust layer opacities.
- **Lenticulate** crops the frames together, interlaces them into a new document at your sheet's measured pitch, and simulates the print under its lenses.
- **Pitch Test** makes a printable target for measuring that pitch.

| Interlaced | Lens Preview, left of center | Lens Preview, from the right |
| --- | --- | --- |
| <img src="docs/interlaced.png" width="270" alt="The Interlaced view, with thin vertical strips of four car artworks mixed together."> | <img src="docs/lens-preview-left.png" width="270" alt="Lens Preview with the tilt slider left of center, showing Frame 3: a blue sports car under slanted Vice City lettering."> | <img src="docs/lens-preview-right.png" width="270" alt="Lens Preview with the tilt slider near the right, showing Frame 1: the car from another angle under straight Vice City lettering."> |

*Four frames interlaced at 49.71 lenses per inch. Tilting the simulated print fades from one frame to the next.*

| Before alignment | After alignment |
| --- | --- |
| <img src="docs/alignment-before.png" width="380" alt="Before alignment, the blue and red edges of the car are visibly offset around the roof and wheels."> | <img src="docs/alignment-after.png" width="380" alt="After manual alignment, the blue and red edges sit closer together around the roof, body, and wheels."> |

*Stereo Lenticulate previews of a car photographed from two viewpoints. Blue marks the reference layer, red marks the moving layer, and charcoal marks overlapping edges.*

## Where it helps

Stereo and lenticular print artists and photographers can use Stereo Align to correct framing offsets or tilt in left and right drawings or photos before making side-by-side stereograms, stereoscope prints, or red/cyan anaglyphs. The same pairwise workflow helps prepare a sequence of viewpoints for a lenticular print before interlacing, or refine the alignment of digitized stereographs.

## Try it in Photoshop

You need Adobe Photoshop and the [UXP Developer Tool](https://developer.adobe.com/photoshop/uxp/guides/devtool/). The [manifest](manifest.json) requires Photoshop 27.2.0 or later. This release was checked in Photoshop 28.1.0 on macOS. Lenticulate and Pitch Test have not been tried in earlier versions or on Windows. The panel loads directly from source without a build or package install.

1. Open Photoshop and enable Developer Mode using [Adobe’s Photoshop walkthrough](https://developer.adobe.com/photoshop/uxp/2022/guides/devtool/udt-walkthrough/).
2. In UXP Developer Tool, choose **Add Plugin**, select this checkout’s `manifest.json`, and click **Load**.
3. In Photoshop, open **Plugins → Stereo Lenticulate → Stereo Lenticulate**.

If UXP Developer Tool already has an entry for the same plugin from a different checkout, switch that entry to the intended manifest before reloading. [Adobe’s plugin management instructions](https://developer.adobe.com/uxp/guides/how-to/udt-deep-dive/plugin-management)

### Align image layers

1. Open a document with at least two visible image layers. Start with a copy of the document, deselect any active pixel selection, and hide unrelated visible artwork.
2. In **Source Layers**, select the frames and click **Load Frames**. For each pair, align the red edges to the blue reference. Use the offset sliders or hold the arrow buttons to nudge. Use the link icon to switch between uniform and independent scale controls. **Reset Pair** clears the current pair’s preview adjustments. **Reset All** clears the adjustments for every loaded pair.
3. Click **Apply to Document** to transform the layers. The bottom reference stays fixed. Reload frames before applying another alignment.

### Make a lenticular image

1. **Measure the sheet.** In **Pitch Test**, click **Create Target** and print the new document from Photoshop at 100% scale. Check the printed ruler with a real one. Lay the lens sheet on the print with its lenses upright and tilt it. The band that changes from light to dark all at once is closest to the sheet's pitch. Enter it as **Best band**, print a fine test around it, then choose **Use in Lenticulate**. If you already know the measured pitch, enter it in Lenticulate directly.
2. **Prepare the frames.** Use one 8-bit RGB pixel layer per view, aligned and fully opaque where they will print. Frame 1 is the bottom layer.
3. **Check the order.** A lens reverses the strip beneath it, so the last frame is seen from the left and Frame 1 from the right. For a 3D image, put the view from the right-hand camera at the bottom. **Reverse Order** flips the sequence.
4. **Interlace.** In **Lenticulate**, choose the frames and click **Review Frames**. Check the shared crop on each frame, set the print size and resolution, then click **Interlace**. The result is a new unsaved document. The source is never changed.
5. **Check the tilt.** Choose **Lens Preview** and drag the slider. It is calculated from the interlaced pixels, so a wrong order or too few pixels per view shows up. It assumes an ideal lens sheet and cannot predict ghosting on paper.
6. **Save or print.** **Save As** writes PSD, TIFF, or PNG. Print from Photoshop at 100% scale.

After switching documents, click **Refresh**. The panel stays with the document named at the top until you do.

<img src="docs/pitch-test.png" width="600" alt="The Pitch Test tab with nine striped bands labeled 49.55 to 49.95 lenses per inch, a three-inch ruler, and settings for the bands and print size.">

*A fine pitch test around 49.75 lenses per inch.*

## How alignment works

- **Build a shared edge grid.** Photoshop's Imaging API samples the composite while the plugin toggles and restores the selected layers’ visibility. The plugin places trimmed samples back into document coordinates, then caches thresholded Sobel masks on a grid capped at 512 pixels on its long side. [Pixel placement](src/features/document-pixels.js) · [Edge detection](src/features/edges.js)
- **Render during interaction.** Inverse nearest-neighbor sampling maps the moving mask through the current transform. The presenter keeps the last complete frame visible while the next loads and retains only the latest pending update. [Frame rendering](src/preview/draw.js) · [Frame presentation](src/preview/image-presenter.js)
- **Carry the geometry through Apply.** Each pair scales about the preview center, rotates, then translates. Positive angles turn clockwise. The plugin composes pair transforms back to the bottom reference and converts them into Photoshop document pixels. For scale or rotation, it maps four corners and submits one transform per affected layer, retaining the geometry when unequal scales and rotations interact. [Transform math](src/transform.js) · [Photoshop Apply](src/apply.js)

The preview emphasizes edge overlap. Fine details can disappear when the edge grid is downsampled, and visible artwork outside the loaded set can affect the sampled composite.

## How interlacing works

- **Choose a frame for each pixel column.** Column positions use whole-number arithmetic, so a pitch such as 49.71 does not drift across the print. [Frame lookup](src/lenticulate/axis.js)
- **Suggest one crop for every frame.** The largest area of the print's shape that is opaque in all frames is found from full-resolution opacity. [Shared crop](src/lenticulate/crop.js)
- **Resize first, then interlace.** Each frame is resized with Catmull-Rom sampling, or copied exactly at 100%. The finished stripes are never resampled. [Resizing](src/lenticulate/resample.js) · [Interlacing](src/lenticulate/interlace.js)
- **Check what Photoshop stored.** The new document is read back and closed if any pixel differs. [Photoshop connection](src/lenticulate/photoshop.js)
- **Simulate the lenses.** For each viewing angle, the preview reads the colors under every lens in the finished image, then smooths between lenses. Neighboring frames fade into each other as the angle changes. [Lens preview](src/lenticulate/lens.js)

### Current limits

- Vertical lenses, 8-bit RGB, and pixel layers only. Rasterize a copy of any Smart Object, masked, or styled layer first.
- Lens Preview does not simulate printer blur, lens quality, or a misplaced sheet.

## Verification

Run the JavaScript suite from the repository root with Node.js. The recorded run used Node.js 24.

```sh
npm test
```

The suite covers mask geometry, transform composition, slider state, frame scheduling, interlacing, the lens preview, and the pitch test. In Photoshop 28.1.0, a synthetic three-layer document took mixed transforms on a raster layer and a Smart Object. The reference stayed fixed, and the resulting bounds were within one pixel of independently calculated bounds. Four synthetic views were also interlaced, previewed, and saved as PSD, TIFF, and PNG files that reopened with identical pixels. Use the [test and Photoshop retest guide](tests/README.md) to repeat these checks on your host. Release history is in the [changelog](CHANGELOG.md).

## Attribution

The plugin started from Adobe Inc.’s Photoshop UXP starter template. The four starter icons are unchanged. See [NOTICE](NOTICE) for provenance and [LICENSE](LICENSE) for the Apache-2.0 text.
