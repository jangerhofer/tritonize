# Tritonize desktop and mobile prototype

Open the bundled `index.html` in a browser. The single sample is the original 512 × 512 Lenna portrait in `public/sampleImage.png`, a nod to the inspiration for Tritonize. Files stay on the device. Append `?empty` to the URL to start with an empty workspace.

Each new photo opens on Original. Select Filtered, choose a variant, or adjust the palette or tone to see the effect. On the first visit, a dismissible tip offers an Apply effect button. The phone layout opens the Variants tab for that visit. The browser remembers the tip and filter settings when local storage is available.

The desktop keeps the image, tone controls, palette and six default orderings visible at once. On phones, switch between Palette, Tone and Variants under the image. The histogram uses sampled luminance from the open photo. The default Signal preset puts deep navy in the shadows, warm red in the midtones and cream in the highlights. These prototype defaults use midpoint 0.46 and strength 1.15. The settings have a separate browser storage key.

## Controls

- Drop a photo, use Open, or use Command/Ctrl + O.
- Select a swatch to change the color. Edit hex values directly, drag the grips to reorder colors, or focus a grip and press Up or Down.
- Press Left or Right to move between variants. Variant settings control how many to show and which colors change places.
- Hold the eye button or backslash to see the other view. Release to return to your selection.
- Use + and − to zoom, 0 to fit, and F to hide the tools. Drag a zoomed image to pan.
- Press H or select History to see edits to the open photo. Select a step to restore the palette, tone and variant settings. Use Up and Down to move through the list, Home and End to jump to either end, and Escape to close the drawer.
- Editing from an earlier step starts a new branch. Each branch shows the number of its parent step. Latest returns to the most recently created step.
- Command/Ctrl + Z undoes an edit. Add Shift to redo along the last selected branch.
- Export downloads the filtered image. The batch option downloads each displayed variant separately. The browser may ask to allow multiple downloads.

## Resuming a photo

By default, the editor keeps one session in this browser on this device. Reloading restores the original file, filename, selected step, branches and redo path. The editor also restores the open drawer and the selected view for an edited photo. A completed slider drag counts as one edit. View controls and export options do not create entries.

The original bytes are copied into IndexedDB once. Moving or changing the disk file has no effect on that copy. The sample is reopened from the bundle. A successful new import replaces the saved photo and begins a fresh history. A failed import leaves the previous session intact. Opening with `?empty` skips restoration until you choose a photo or the sample.

Turn off **History → Save in this browser** to remove the saved copy and history. The current tab stays editable. Turning saving back on saves the open photo and its full history. If another tab has changed the saved session, the older tab warns before its edits can overwrite it. Export any images you want to keep. Private browsing, storage limits or clearing site data can prevent recovery.

## Rendering

The preview uses the existing WebGL2 worker with a Canvas 2D fallback. The editor publishes an image only after loading succeeds, releases the previous image, and keeps at most one main request in flight. A new input replaces the pending request. A fixed workspace avoids resizing the canvas on every frame as controls appear.

For the filmstrip, a single sampled luminance map, up to 288 px on its long edge, drives lightweight preview canvases. The filmstrip crops to its frames. Fine edges can differ from the main image because the thumbnails downsample before classifying tone levels. The main image and final exports retain the worker's original filter. The export settings and supported formats depend on the browser. The standalone HTML embeds the bundle, worker, stylesheet and sample photo, and requires no server.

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
```

Run the same checks in WebKit to cover Safari's thumbnail sizing and offline image loading.

```sh
./node_modules/.bin/playwright install webkit
QA_BROWSER=webkit node qa.mjs standalone
```
