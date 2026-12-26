# Tritonizer Editor

A type-safe, local-first photo editor rebuilt around a worker-driven render engine.

## What is implemented

- Responsive SolidJS workspace with a photo preview, palette and tone controls, and a filmstrip of variants.
- Press M or choose **Tone → Add mask** to adjust exposure and detail in part of a photo. Shape the transition with a feathered gradient and refine it with the Protect and Add brushes.
- Branching history with thumbnails, undo and redo. Press H or select History to restore a step. Editing from an earlier step preserves its other branches.
- Typed command/history system (`applyOperation`, `undo`, `redo`, `checkout`, `resetToRoot`).
- Worker render pipeline with WebGL2-first Tritonizer backend and Canvas2D fallback.
- Runtime boundary validation via `Schema` from `effect`.
- **Recent photos** keeps a separate original, mask, selected edit, branches and undo/redo path for each photo. Reloading returns to the last one.
- Export pipeline with capability detection and sequential export queue.

## Architecture

- `src/editor/types`: schemas, inferred domain types, decode helpers.
- `src/editor/domain`: immutable graph model and command system.
- `src/editor/engine`: protocol, orchestrator, worker client/entry, render backends.
- `src/editor/storage`: IndexedDB adapter, migrations, repository.
- `src/editor/export`: format capability detection and queue primitives.
- `src/editor/ui`: editor interface and interaction wiring.

## Commands

```bash
bun install
bun run dev
bun run typecheck
bun run test
bun run build
bun run test:perf
```

## Cloudflare Deployment

This repo is configured for Cloudflare Workers static asset hosting.

1. Authenticate once:
    - `bunx wrangler login`
2. Deploy:
    - `bun run cf:deploy`
3. Route target:
    - `https://tritonize.whatmay.be`

Config lives in `wrangler.toml`, with static assets served from `dist/` and a Worker fallback to `index.html` for clean URLs.

## Performance Gate

- `bun run test:perf` builds production assets, serves `perf.html`, and runs a Playwright benchmark.
- The harness benchmarks a 48MP synthetic source (`8000x6000`) with Tritonizer preview and export.
- Default SLO gates:
    - Preview p95 <= `120ms`
    - Export p95 <= `8000ms`
    - Max long task <= `50ms`
- Runtime overrides are supported through env vars:
    - `PERF_SOURCE_WIDTH`, `PERF_SOURCE_HEIGHT`
    - `PERF_PREVIEW_WIDTH`, `PERF_PREVIEW_HEIGHT`
    - `PERF_WARMUP_ITERATIONS`, `PERF_PREVIEW_ITERATIONS`, `PERF_EXPORT_ITERATIONS`
    - `PERF_PREVIEW_P95_MS`, `PERF_EXPORT_P95_MS`, `PERF_MAX_LONG_TASK_MS`
- Latest benchmark output is written to `perf-results/latest.json`.

## Notes

- The editor keeps originals and histories locally in IndexedDB. Reopening identical bytes resumes a photo even if you renamed it. Changing the bytes starts a separate history. Files are never uploaded. Filter and export preferences use local storage.
- Use **Recent** beside **Open** to switch photos or remove one saved copy. **History → Save in this browser** turns off automatic saving and removes only the open photo from this browser. The current tab stays editable. Clearing site data or reaching the browser’s storage limit can prevent recovery. Export images you want to keep.
- See [the controls and standalone build instructions](DESIGN.md) for keyboard navigation and browser tests.
- AVIF/TIFF export support is capability-based and browser-dependent.
