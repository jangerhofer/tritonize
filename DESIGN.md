# Tritonize desktop and mobile prototype

Open the bundled `index.html` in a browser. The single sample is the original 512 × 512 Lenna portrait in `public/sampleImage.png`, a nod to the inspiration for Tritonize. Files stay on the device. Append `?empty` to the URL to start with an empty workspace.

Each new photo opens on Original. Select Filtered, choose a variant, or adjust the palette or tone to see the effect. On the first visit, a dismissible tip offers an Apply effect button. The phone layout opens the Variants tab for that visit. The browser remembers the tip and filter settings when local storage is available.

The desktop keeps the image, tone controls, palette and six default orderings visible at once. On phones, switch between Palette, Tone and Variants under the image. The histogram uses sampled luminance from the open photo. The default Signal preset puts deep navy in the shadows, warm red in the midtones and cream in the highlights. These prototype defaults use midpoint 0.46 and strength 1.15. The settings have a separate browser storage key.

## Controls

- Drop a photo, use Open, or use Command/Ctrl + O. Choose Recent beside Open to switch to a saved photo. On narrow screens, tap the chevron beside the folder.
- Select a swatch to change the color. Edit hex values directly, drag the grips to reorder colors, or focus a grip and press Up or Down.
- Press Left or Right to move between variants. Variant settings control how many to show and which colors change places.
- Hold the eye button or backslash to see the other view. Release to return to your selection.
- Use + and − to zoom, 0 to fit, and F to hide the tools. Drag a zoomed image to pan.
- Press H or select History to see edits to the open photo. Select a step to restore the palette, tone and variant settings. Use Up and Down to move through the list, Home and End to jump to either end, and Escape to close the drawer.
- Editing from an earlier step starts a new branch. Each branch shows the number of its parent step. Latest returns to the most recently created step.
- Command/Ctrl + Z undoes an edit. Add Shift to redo along the last selected branch.
- Export downloads the filtered image. The batch option downloads each displayed variant separately. The browser may ask to allow multiple downloads.

## Local adjustments

Press **M** or choose **Tone → Add mask**. For a bright sky over a darker foreground, start with the orange handle above the horizon and the dark handle below. The adjustment fades from full strength at the orange handle to zero at the dark one. Drag across the image to draw a new gradient. Drag the middle handle to move it, or focus a handle and use the arrow keys to nudge it by one source pixel. Shift + Arrow moves ten pixels. **Feather** adjusts the width of the transition and **Flip** reverses it.

Lower **Exposure** until you see the sky in the midtones. Raise **Detail** to bring out local contrast in clouds and ridges. The source photo needs to contain those differences in brightness. Areas of uniform white will stay flat.

Turn on **Show mask** to tint the affected area. Choose **Brush → Protect** to keep the global look on people or other foreground objects. **Add** paints the local adjustment back in. Softness controls the fade around each stroke. **Brush only** hides the gradient and switches to Add so you can paint a small area. Turn it off to restore the gradient. **Clear strokes** removes only brush marks.

Type a width in **Brush size** or **Feather** for precision down to one source pixel. The bracket keys change the brush diameter by one pixel. Hold **Shift** during a brush stroke, gradient drag or pan to lock to the nearest horizontal or vertical axis. While editing a mask, scroll over a point on the photo to zoom in or out there. Choose the hand to pan and press **0** to fit the photo again.

Use the eye beside Mask to toggle the local adjustment. **Done** or Escape returns to Tone. Escape during a stroke cancels just that stroke. Each finished stroke or gradient drag creates one undoable step. The mask stays with this photo and its history branches. The guides and tint stay out of downloads.

## Resuming a photo

**Recent photos** keeps a separate history for each photo in this browser. Choose a thumbnail to reopen its original file, filename, mask, selected step, branches and redo path. With six or more photos, you can also search by filename. Reloading returns to the last saved photo. The editor restores the History drawer and the selected view for an edited photo. A completed slider drag counts as one edit. View controls and export options do not create entries.

The editor copies the original bytes to IndexedDB once. Moving or changing a file on disk leaves that copy intact. Opening the same bytes under a new name resumes the saved history and updates the filename. Different bytes start a new history, even if the filename and dimensions match. The sample reopens from the bundle. Opening with `?empty` skips automatic restoration.

Use the trash button in **Recent photos** to remove one saved copy and all its branches. Removing the open photo leaves it editable in this tab and keeps automatic saving on for the next photo. Turn off **History → Save in this browser** to remove the open copy and pause saving for subsequent photos. Other saved photos stay available. Turning saving back on saves the open photo and its full history.

The editor keeps photos until you remove them. It checks for changes from another tab before writing or deleting a photo. It never discards older photos to make room for a new one. Private browsing, storage limits or clearing site data can prevent recovery. Export images you want to keep.

## Rendering

The preview uses the existing WebGL2 worker with a Canvas 2D fallback. The editor publishes an image only after loading succeeds, releases the previous image, and keeps at most one main request in flight. A new input replaces the pending request. A fixed workspace avoids resizing the canvas on every frame as controls appear.

The worker applies the local adjustment to luminance before assigning palette colors. This keeps feathered regions within the palette. Both rendering backends use the same mask geometry and local brightness guide. The worker rasterizes the mask at the current preview resolution or the full source resolution for export. Brush paths and gradient endpoints use photo-relative coordinates so zoom and resizing leave their positions intact.

For the filmstrip, a single sampled luminance map, up to 288 px on its long edge, drives lightweight preview canvases. The filmstrip crops to its frames. Fine edges can differ from the main image because the thumbnails downsample before classifying tone levels. The export settings and supported formats depend on the browser. The standalone HTML embeds the bundle, worker, stylesheet and sample photo, and requires no server.

## Source

The patch is based on `webgl2` at `c564a8d06fdacbe836ddf80597a289ad1083376a`. The source archive already includes the changes. The prototype uses the existing SolidJS and TypeScript dependencies.

Run the following in the source directory for development and validation.

```sh
bun install --frozen-lockfile
bun run typecheck
bun run test
bun run build
bun run dev
```

To reproduce the standalone HTML and run the Chrome checks with Playwright, use the following commands. The UI checks require Node.js and the browser under test.

```sh
bunx --bun vite build --config vite.prototype.ts
node standalone.mjs
node qa.mjs standalone
node scripts/qa-recent.mjs standalone
node scripts/qa-mask.mjs standalone
QA_CPU=1 node scripts/qa-mask.mjs standalone
```

Run the same checks in WebKit to cover Safari's thumbnail sizing and offline image loading.

```sh
./node_modules/.bin/playwright install webkit
QA_BROWSER=webkit node qa.mjs standalone
QA_BROWSER=webkit node scripts/qa-recent.mjs standalone
QA_BROWSER=webkit node scripts/qa-mask.mjs standalone
```
