# @haus/haptics

Shared semantic haptics for Haus. The root API contains preferences, validation, controller, device actions and bounded vibration contracts without loading Node, React Native or native binaries.

- `@haus/haptics/desktop`: `openDesktopHaptics(directory, isActive)` owns local atomic preferences, macOS AppKit/MultitouchSupport, Linux evdev FF and direct T2 HID adapters.
- `@haus/haptics/native`: `openNativeHaptics({platform, androidApi, active, read, write, vibration})` uses Expo SDK 58. Android callers supply the numeric `Platform.Version`. `androidVibrationDriver()` detects the optional native module; standard Expo effects remain available without it.
- `@haus/ui`: inject the port through `HausUiProvider`. Stepped sliders handle detents. An explicit `deviceAction="on" | "off" | "lock" | "unlock"` on a shared control opts into device feedback. Navigation stays quiet. Desktop adapters verify trackpad origin; mobile adapters require touch origin.

`perform` never queues a replay of a device command. Haptic feedback is independent of command acknowledgement. Global preferences and foreground lifecycle apply to every effect. Call `cancel` on blur/background and `close` when the owner is disposed.

`vibrate` accepts predefined `click`, `double-click`, `tick`, `heavy-click`, or a finite waveform with at most 32 `{durationMs, amplitude}` segments. Total duration is at most 500 ms, amplitudes are 0–1, and there is no repeat parameter. It returns `false` when the adapter or hardware cannot supply that effect. Custom Android effects need a development build and respect system haptic settings; iOS uses system semantic effects.

[Architecture, hardware requirements and upstream attribution](../../docs/architecture/desktop/haptics.md). Hardware support is capability-based; synthetic tests do not establish physical feel or compatibility with every MacBook/phone.
