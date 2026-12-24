# Checks of the native desktop

`pnpm --filter @haus/desktop check:gpui:headless [name…]` runs every check below `apps/desktop/scripts/gpui` in windows that are not on the screen. It needs `KGX_TEST_ENGINE`, an engine of the installed KazumiGX version built with its test windows as `.github/actions/headless` does, and FFmpeg and `build:audio` for the camera checks. `apps/desktop/scripts/checks/headless.ts` holds the lists; checks that measure time run alone, after the others.

## Waiting for KazumiGX

These checks fail through a fault of KazumiGX 0.1.0-alpha.4. Each fault has a small program in `apps/desktop/scripts/gpui/faults` that exits with 1 while the fault is there: `bun --preload ./scripts/checks/engine.ts --conditions=development scripts/gpui/faults/<fault>.ts`. A waiting check still runs; any other failure, or a pass, fails the run.

| Fault       | What happens                                                                                                         | In Haus                                                    | Waiting                                       |
| ----------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------- |
| `width`     | `aspectRatio` with `minHeight` overrides an explicit width: 220.5 px in a column of 167 px                           | Camera cards overlap in a window about 740 px wide         | `camera/width`                                |
| `percent`   | A scrolling `Box` applies a percentage `maxHeight` to its frame and again to its viewport: 50 % becomes 25 %         | The events of the camera window are cut off                | `camera-playback`                             |
| `segments`  | A `SegmentedControl` that is as wide as its labels remounts its segments and stops hearing presses                   | The tabs of Audio & Intercom freeze after Intercom         | `media-and-intercom`                          |
| `scrollbar` | A scrolling `Box` always listens to `scrollChange`, which stops the replay of its layer and moves the bar with React | The page behind a dialog is built again on every key press | `incremental-rendering`, `scroll-incremental` |
