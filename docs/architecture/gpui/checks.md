# Checks of the native desktop

`pnpm --filter @haus/desktop check:gpui:headless [name…]` runs every check below `apps/desktop/scripts/gpui` in windows that are not on the screen. It needs `KGX_TEST_ENGINE`, an engine of the installed KazumiGX version built with its test windows as `.github/actions/headless` does, and FFmpeg and `build:audio` for the camera checks. `apps/desktop/scripts/checks/headless.ts` holds the lists; checks that measure time run alone, after the others.

## Waiting for KazumiGX

These checks fail through a fault of KazumiGX 0.1.0-alpha.5. Each fault has a small program in `apps/desktop/scripts/gpui/faults` that exits with 1 while the fault is there: `bun --preload ./scripts/checks/engine.ts --conditions=development scripts/gpui/faults/<fault>.ts`. A waiting check still runs; any other failure, or a pass, fails the run.

| Fault    | What happens                                                                         | In Haus               | Waiting                                    |
| -------- | ------------------------------------------------------------------------------------ | --------------------- | ------------------------------------------ |
| `opengl` | A WebGL canvas asks macOS for a graphics card, and a virtual Mac has none for OpenGL | Nothing on a real Mac | `check-canvas-and-xterm`, on a virtual Mac |
