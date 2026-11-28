# Linux Apple feedback setup

The application needs normal session access to pointer input and to the selected actuator. It never runs as root, changes permissions, unbinds drivers or takes over input automatically. `denied` and `unsupported` appear in Feedback settings.

For T2 MacBooks, the direct backend does not need `t2_trackpad_actuator` or a force-feedback driver. It does need the normal USB/BCE transport and a `hidraw` node for the actuator collection. Supported product IDs and descriptor validation are documented in [haptics](haptics.md). Permissions should be granted to the active seat for that actuator interface and pointer event nodes through the distribution's udev/logind policy. Do not grant world-writable access to all HID/input devices. SPI/Asahi transport support must be established per model; Haus does not send T2 packets to unknown hardware.

## Touch Bar

Linux needs an existing working Touch Bar display/input transport. The optional Haus companion uses [react-drm-for-touchbar](https://github.com/dev-muhammad-adel/react-drm-for-touchbar/tree/b9b1cae3f039dc1d64afefdc1a40955815902526), by Muhammad Adel (GPL-3.0-or-later), with its T1/T2 hardware profile. It uses the renderer's own React and native ABI, rather than mixing React versions with Haus.

Build and configure that renderer following its upstream instructions. The preferred integration mounts `createTouchBarPanel` inside its application-content region and supplies the compositor's normal content as the panel's `fallback` prop. The compositor retains Escape, Fn layers and system controls; when Haus is inactive the panel returns that fallback. `@haus/touchbar/linux` uses the renderer's React/native ABI.

A standalone app-panel runner is also built for isolated verification or a dedicated panel setup. It provides Haus controls rather than a complete system Touch Bar shell. Stop the other display owner before using it. From the Haus checkout, with Electron or GPUIX running:

```sh
pnpm --filter @haus/desktop exec node out/touchbar/haus-touchbar.mjs --renderer /absolute/path/to/built/react-drm-for-touchbar
```

The companion uses the renderer's configured `REACT_DRM_*` hardware environment. It does not reset USB or change driver bindings. No model/action traffic leaves the private Unix socket (`$XDG_RUNTIME_DIR/haus-touchbar-UID/control.sock`, with a private temporary-directory fallback). It reconnects after Haus restarts, hides device controls while Haus lacks focus, rejects stale actions and renders only on state changes. The renderer handles touches, idle dim/off and OLED pixel shifting, with flushes capped at 30 Hz. `@haus/touchbar/linux` also exports its runtime loader and panel for integration into an existing compositor UI instead of starting a second display owner.

The stock tiny-dfr configuration protocol does not expose arbitrary application panels. Haus does not silently overwrite `/etc/tiny-dfr/config.toml`. The standalone companion is an optional integration; its Linux native display/input behavior still needs verification on actual T1/T2 hardware.
