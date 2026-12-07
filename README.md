# Stereo Lenticulate

Stereo Lenticulate is an Adobe Photoshop UXP panel for **quickly aligning image layer pairs** without manually adjusting layer opacities. Compare adjacent frames in a color-coded edge preview, adjust translation, scale, and rotation, then apply the accumulated alignment to the Photoshop document.

The current workflow is **Stereo Align**. Lenticular interlacing and output-layer generation are planned.

| Before alignment | After alignment |
| --- | --- |
| <img src="docs/alignment-before.png" width="380" alt="Before alignment, the blue and red edges of the car are visibly offset around the roof and wheels."> | <img src="docs/alignment-after.png" width="380" alt="After manual alignment, the blue and red edges sit closer together around the roof, body, and wheels."> |

*Stereo Lenticulate previews of a car photographed from two viewpoints. Blue marks the reference layer, red marks the moving layer, and charcoal marks overlapping edges.*

## Where it helps

Stereo artists and photographers can use the panel to correct framing offsets or tilt in left and right drawings or photos before making side-by-side stereograms, stereoscope prints, or red/cyan anaglyphs. The same pairwise workflow helps prepare a sequence of viewpoints for a lenticular print before interlacing, or refine the alignment of digitized stereographs.

## Try it in Photoshop

You need Adobe Photoshop and the [UXP Developer Tool](https://developer.adobe.com/photoshop/uxp/guides/devtool/). The [manifest](manifest.json) requires Photoshop 27.2.0 or later. The current release-candidate checks ran in Photoshop 28.0.0 on macOS. The panel loads directly from source without a build or package install.

1. Open Photoshop and enable Developer Mode using [Adobe’s Photoshop walkthrough](https://developer.adobe.com/photoshop/uxp/2022/guides/devtool/udt-walkthrough/).
2. In UXP Developer Tool, choose **Add Plugin**, select this checkout’s `manifest.json`, and click **Load**.
3. In Photoshop, open **Plugins → Stereo Lenticulate → Stereo Lenticulate**.
4. Open a document with at least two visible image layers. Start with a copy of the document, deselect any active pixel selection, and hide unrelated visible artwork.
5. In **Source Layers**, select the frames and click **Load Frames**. For each pair, align the red edges to the blue reference. Use the offset sliders or hold the arrow buttons to nudge. Use the link icon to switch between uniform and independent scale controls. **Reset Pair** clears the current pair’s preview adjustments. **Reset All** clears the adjustments for every loaded pair.
6. Click **Apply to Document** to transform the layers. The bottom reference stays fixed. Reload frames before applying another alignment.

If UXP Developer Tool already has an entry for the same plugin from a different checkout, switch that entry to the intended manifest before reloading. [Adobe’s plugin management instructions](https://developer.adobe.com/uxp/guides/how-to/udt-deep-dive/plugin-management)

## How alignment works

- **Build a shared edge grid.** Photoshop's Imaging API samples the composite while the plugin toggles and restores the selected layers’ visibility. The plugin places trimmed samples back into document coordinates, then caches thresholded Sobel masks on a grid capped at 512 pixels on its long side. [Pixel placement](src/features/document-pixels.js) · [Edge detection](src/features/edges.js)
- **Render during interaction.** Inverse nearest-neighbor sampling maps the moving mask through the current transform. The presenter keeps the last complete frame visible while the next loads and retains only the latest pending update. [Frame rendering](src/preview/draw.js) · [Frame presentation](src/preview/image-presenter.js)
- **Carry the geometry through Apply.** Each pair scales about the preview center, rotates, then translates. Positive angles turn clockwise. The plugin composes pair transforms back to the bottom reference and converts them into Photoshop document pixels. For scale or rotation, it maps four corners and submits one transform per affected layer, retaining the geometry when unequal scales and rotations interact. [Transform math](src/transform.js) · [Photoshop Apply](src/apply.js)

The preview emphasizes edge overlap. Fine details can disappear when the edge grid is downsampled, and visible artwork outside the loaded set can affect the sampled composite.

## Verification

Run the JavaScript suite from the repository root with Node.js. The recorded run used Node.js 24.

```sh
npm test
```

The suite covers mask geometry, transform composition, slider state, and frame scheduling. A Photoshop 28.0.0 run on a synthetic three-layer document applied mixed transforms to a raster layer and a Smart Object. The reference stayed fixed, and the resulting bounds were within one pixel of the independently calculated bounds. Use the [test and Photoshop retest guide](tests/README.md) to check interactive presentation and Apply on your host.

## Attribution

The plugin started from Adobe Inc.’s Photoshop UXP starter template. The four starter icons are unchanged. See [NOTICE](NOTICE) for provenance and [LICENSE](LICENSE) for the Apache-2.0 text.
