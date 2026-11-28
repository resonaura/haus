# Shared camera experience and feedback — 2026-11-27

P32/P33, macOS arm64, following P30's native transport work. Only isolated demo windows, synthetic video/audio and temporary input-device fixtures were used. No household camera, microphone, actuator, Hub or physical device command was exercised. Concurrent P31 compositor/window work was preserved and is not promoted by this review.

## Implemented

`@haus/ui` owns snapshot-backed loading, spinner, camera stage transitions, compact toolbar icons, floating panels, recording/light/HomeKit controls, talkback control and filmstrip layout/motion/clock/painting. Electron's duplicate filmstrip, thumbnail pool, talk waveform and haptic slider wrapper were removed; retired styles were removed as well. DOM and GPUIX filmstrips share their model and visible-thumbnail limits, with separate host rendering leaves.

Popups have backdrop blur. The timeline has backdrop blur underneath its gradient fill. The former bottom progressive blur is absent. Settings use the common scroll area with hidden scrollbars and no added scroll-edge blur.

Native playback retains source resolution/cadence and uses P30's authenticated continuous transport without WebRTC. Recording timestamps drive the timeline. Pause retains its texture and releases the decoder; seeking while paused presents one new frame and stops decoding again. Event selection reveals the selected recording, with seek, resume, auto-next, retry and return to live.

Talkback uses a common session port. Browser capture uses Opus/WebM; native capture lives in `@haus/media` with AVFoundation/Pulse input and an isolated synthetic-source option. Capture, upload, focus loss, cancellation, disconnection, timeout and client shutdown share bounded ownership. Upload now acknowledges stream backpressure, uses byte-sized queues and aborts a stalled write after 1.5 seconds instead of accumulating a long delayed conversation.

Shared stepped sliders emit detents. Optional extra control clicks have independent switches, relay/soft profiles, strength and post-click delay. Extra clicks default off; preferences are local, validated, serialized and saved atomically. macOS adapts nospeaker's actuator technique; Linux detects actual touchpad force-feedback capabilities and existing access. Native handles and queued pulses are released or cancelled on disable/close/focus loss. The full upstream MIT license is retained in notices and bundled in the settings license view.

## Checks

PASS — the following stages ran successfully inside the final `pnpm check`:

```sh
pnpm typecheck
pnpm lint
pnpm rules:check
```

FAIL — the complete `pnpm check` stopped at `pnpm format:check`, reporting 92 files outside this slice. Its `test` and `check:apps` stages were not reached. The explicitly selected camera/feedback files passed `pnpm exec prettier --check`; unrelated formatting was preserved.

PASS — 68 focused test files, 286 tests, no skips, with the native media engine explicitly supplied:

```sh
HAUS_CAMERA_MEDIA_BIN=/Users/resonaura/haus/.cache/media-native/haus-camera-media pnpm exec vitest run apps/desktop/src/gpui/camera/stream.test.ts apps/desktop/test/gpui/camera apps/desktop/test/gpui/startup.test.ts apps/desktop/src/main/helper.test.ts apps/desktop/src/main/media-body.test.ts apps/desktop/src/main/camera apps/desktop/src/main/recording-preparation.test.ts apps/desktop/src/platform/haptics apps/desktop/src/renderer/src/platform/talk.test.ts apps/desktop/src/renderer/src/components/ui/haptics.test.ts apps/desktop/src/renderer/src/model/filmstrip apps/desktop/src/renderer/src/model/camera-history.test.ts apps/desktop/src/renderer/src/features/cameras packages/media/test apps/hub/test/camera/talkback.test.ts apps/hub/test/camera/warm.test.ts apps/hub/test/nvr/camera/continuous.test.ts apps/hub/test/nest/streaming-events.test.ts
```

This covers real synthetic FFmpeg Opus/WebM capture and metering, process reaping, native stream forwarding, authentication/leases, cancellation, paused playback, filmstrip clocks/thumbnail bounds, stepped input, delayed haptic coalescing, preference persistence, disabled/denied/missing hardware and Linux ABI/device fixtures. Mocked actuators prove dispatch and ownership, not physical feel.

FAIL — expanded shared-package regression run:

```sh
pnpm exec vitest run packages/ui/test packages/core/test
```

82 files passed; 3 failed. There were 521 passing and 5 failing tests. All five failures also reproduced from an archived clean `HEAD` (`1af45f41`) with existing dependencies, using:

```sh
pnpm exec vitest run --root /tmp/haus-camera-baseline.9AkFIK packages/ui/test/host-adapter.test.ts packages/ui/test/modal-overlay.test.ts packages/core/test/transport/servers.test.ts
```

The existing failures concern switch layout expectations, the raw-SVG source scanner, two modal static-markup expectations and demo server disk counts. Those implementations/tests are unchanged by P32/P33. They were not weakened or suppressed.

PASS — affected builds, architecture and native interaction checks:

```sh
pnpm --filter @haus/media build
pnpm --filter @haus/ui build
pnpm --filter @haus/gpui fork:build
pnpm --filter @haus/desktop build
pnpm --filter @haus/desktop build:gpui
pnpm architecture:check
pnpm --filter @haus/desktop check:gpui
pnpm --filter @haus/desktop check:gpui:packed out/gpui/haus-preview /tmp/haus-camera-p32-packed.png
pnpm --filter @haus/desktop exec bun --conditions=development scripts/gpui/checks/camera-playback.tsx
pnpm --filter @haus/desktop exec bun scripts/checks/camera-dom.ts /tmp/haus-camera-p32-final-electron
git diff --check
```

The packaged executable loaded its native addon from an isolated directory and accepted real native window input. The native timeline check exercised event selection, pause retention, timestamp resume, auto-next, paused seek preview and return to live. Electron used the production renderer in a temporary profile, denied permissions and blocked non-loopback requests; snapshot load, settings/calendar visibility, computed popup/timeline backdrop filters and Escape passed. Screenshots of both hosts were inspected.

## Frame delivery

```sh
pnpm --filter @haus/desktop exec bun --conditions=development scripts/gpui/check-camera-modal.tsx /var/folders/wr/d88nf4yd05zcyclj_fj1cby00000gn/T/haus-camera-p32-f4nFPN /tmp/haus-camera-p32-final-isolated --native
```

The 1280×720, 30 fps synthetic source retained its dimensions and one camera lease during repeated Home updates; close released the lease. The isolated steady interval measured 30.1 frame uploads/s, 33.6 ms median interval, 41.0 ms p95, 44.5 ms maximum and 2.6 ms p95 upload cost. With the blurred settings popup open it measured 30.0 uploads/s. A concurrent-load run also averaged 30.0, with a 160.1 ms maximum gap, so the result does not promise stall-free scheduling under arbitrary system load.

Synchronous GPU screenshots are taken after timing and can visibly pause the final captured frames. They are not normal playback pacing. These figures measure uploads, not every physical display presentation or real camera-to-display latency. Captures/logs in `/tmp` are disposable verification artifacts.

## Limits

NOT VERIFIED — household camera latency/quality, real talkback protocols and microphone permissions, physical haptic feel, Intel macOS, Linux/Windows hardware, and installers. Linux requires a driver exposing programmable touchpad feedback; ordinary Apple trackpad clicks alone do not establish support. macOS actuator symbols are private and may vary by OS release.

Native incoming audio output remains unavailable; the native mute control is disabled with an explanation. Talkback is outgoing microphone audio. Native video still uploads CPU pixel buffers rather than a zero-copy decoder texture. Hardware acceleration is requested automatically, but the fixture does not prove a specific hardware decoder was selected. Installed media tools remain a runtime requirement. No deployment, release installation, commit or push was performed.
