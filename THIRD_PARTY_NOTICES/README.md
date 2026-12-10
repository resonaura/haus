# Third-party notices

Haus-authored code is licensed under GPL-3.0-or-later except `packages/kitsune`, whose independently authored compatibility layer and extracted vendor adapters are GPL-3.0-only. These notices apply to the identified third-party code, assets, and adaptations; the root license does not replace their original licenses.

- **Home Assistant JavaScript WebSocket client** (`home-assistant-js-websocket` 9.8.1): Apache-2.0. Its complete upstream license is included as `HomeAssistant-JS-WebSocket-Apache-2.0.txt`. Haus uses the client to communicate with Home Assistant; Home Assistant Core itself is not copied into this repository.
- **OpenCV Zoo NanoDet** source and model: Apache-2.0. See `packages/ai/vision/LICENSE-OpenCV-Zoo` and `packages/ai/vision/NOTICE.md`.
- **Material Symbols**: Apache-2.0. See `Material-Symbols-Apache-2.0.txt`.
- **Haus custom brand icons**: MIT. See `Custom-Brand-Icons-MIT.txt`.
- **DuoBar usage arc geometry adaptation**: MIT. See `DuoBar.txt`.
- **Expo template material retained in the mobile app**: MIT. See `Expo-Template-MIT.txt`.
- **HAP-NodeJS** (`@homebridge/hap-nodejs` 2.3.0): Apache-2.0. The upstream license ships with Helper/NVR runtime dependencies. Haus uses the library directly, without a Homebridge server.
- **Ciao** (`@homebridge/ciao` 1.4.0): MIT. Its upstream license ships with the NVR runtime dependency.
- **Optional Miku server icon**: artwork by Granjita, CC0 1.0, with the character-use context recorded in `Miku-Server-Icon-Attribution.md`.
- **KazumiGX** (`@kgx/*`, `resonaura/kgx`): Haus's UI framework and native engine, installed from the KazumiGX registry. KazumiGX is GPL-3.0-or-later; its engine (`@kgx/native`) is Apache-2.0 and embeds the GPUI runtime (Apache-2.0 / GPL-3.0-or-later) with code derived from GPUIX, Zed's GPUI and Sonora GPUI. The licenses and notices ship inside the packages (`LICENSE`, `LICENSE-RUNTIME-APACHE`, `LICENSE-RUNTIME-GPL`, `THIRD_PARTY_NOTICES.md`), and the native desktop archives copy them into `THIRD_PARTY_NOTICES/`.

- **nospeaker** by Cody Collier (`os6/nospeaker`, reference `390da3e7cc395727fb02870267dc661ba08bd0f3`): MIT. Actuator discovery and waveform dictionary adapted in KazumiGX `@kgx/haptics` (`src/desktop/macos.ts`), which Haus ships. Complete license in `nospeaker-MIT.txt`. The full MIT text is also bundled in the shared settings.

- **KAIT2EN T2 actuator protocol research** by André Eikmeyer (`kaiT2en/KaiT2en-Fedora`, reference `ab16bebab2e0fd35cc3747ed1bebb8905de1c2d8`): protocol reference for the independently authored `src/desktop/{descriptor,hidraw}.ts` in KazumiGX `@kgx/haptics`. The upstream GPL-2.0-only kernel implementation and captured waveform arrays are not included. [Research source](https://github.com/kaiT2en/KaiT2en-Fedora/blob/ab16bebab2e0fd35cc3747ed1bebb8905de1c2d8/modules/t2_trackpad_actuator/t2_trackpad_actuator.c).
- **react-drm-for-touchbar** by Muhammad Adel (`dev-muhammad-adel/react-drm-for-touchbar`, reference `b9b1cae3f039dc1d64afefdc1a40955815902526`): GPL-3.0-or-later. Optional separately installed Linux T1/T2 Touch Bar renderer, consumed through its public API by KazumiGX `@kgx/touchbar` (`src/linux/index.ts`); no upstream implementation is copied into Haus. [Upstream license](https://github.com/dev-muhammad-adel/react-drm-for-touchbar/blob/b9b1cae3f039dc1d64afefdc1a40955815902526/LICENSE).
- **miniaudio** by David Reid (`mackron/miniaudio` 0.11.25): MIT-0 selected from the upstream dual license. Used only for native PCM output devices in `@haus/media`; media decoding remains in the shared FFmpeg pipeline. The build verifies the pinned archive's SHA-256. Complete upstream license in `miniaudio-MIT-0.txt`.
- **Glisse** by Kelvin Zhang (`0kzh/glisse` 1.0.2, reference `a692109f74b993beedf9168ed447d4084237d1dd`): MIT. Spring dynamics, control geometry, and interactive press/scrubbing behavior adapted into KazumiGX `@kgx/ui` (`src/primitives/{spinner.tsx,kit/}`) and Haus's `packages/ui/src/components/category.tsx` on top of Haus's `LiquidGlassMaterial` shader and `UiHostAdapter` renderer contract. Complete upstream license in `glisse-MIT.txt`.

Bundled npm and operating-system dependencies keep the license notices shipped by their respective upstream packages.
