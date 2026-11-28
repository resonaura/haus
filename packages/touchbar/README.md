# @haus/touchbar

Contextual Touch Bar controls shared by desktop hosts.

- Root: bounded models, validation and `TouchBarController`. One active scope owns the bar; modals supersede navigation and closing them restores the parent. Stale, disabled and background actions are rejected.
- `./react`: `TouchBarProvider` and `useTouchBar`, also re-exported by `@haus/ui/primitives`. Callbacks stay local; only models and action IDs cross native IPC. Use a stable `context` key when a scope targets a particular device. Native button tokens stay unique across panel replacements.
- `./desktop`: `openTouchBar` selects AppKit on macOS and the private compositor bridge on Linux. Native code and Koffi are absent from the root entry.
- `./linux`: renderer/runtime loader and panel for an independently installed compatible react-drm Touch Bar compositor. It uses that renderer's own React/native ABI and reconnects without replaying actions. Embed the panel in the compositor content region with its normal content passed as `fallback`, retaining Escape/Fn/system controls when Haus is inactive.

Electron's IPC bridge and GPUIX's composition root use the same package. Camera and device components contribute their scopes from `@haus/ui`. Desktop Touch Bar commands do not impersonate trackpad input, so they cannot trigger trackpad-only relay feedback.

[Linux setup and hardware prerequisites](../../docs/architecture/desktop/linux.md), [architecture and attribution](../../docs/architecture/desktop/haptics.md). No drivers, root services or compositor configuration are installed automatically. Linux transport and physical Touch Bar behavior require validation on supported hardware.
