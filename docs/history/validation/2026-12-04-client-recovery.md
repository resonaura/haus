# Client controls, terminal and camera recovery — 2026-12-04

## Implemented behavior

- P61: HTTPS terminal tickets and raw upgrades use the same verified hybrid TLS channel and certificate pin. IP addresses are no longer passed as SNI names. Trust stays in the main process. A read-only live terminal command completed with exit 0; four isolated TLS regressions cover successful IP transport, wrong pins and refusal of weaker/untrusted TLS.
- P62: Select and Combobox share the latest picker surface, placement-aware spring and exit lifecycle. Parent rerenders and placement changes no longer restart the spring. Native paint caches invalidate recorded glyphs when inherited opacity changes; otherwise letters retained their initial fade alpha. The user's new picker design was preserved.
- Kit Card supplies the neutral Servers surface. HausCard and ServerGlassPanel delegate to it. `style.glassRim` accepts independently composable optical settings, coexists with an ordinary border, supports interaction overrides and respects reduced transparency. Existing Select entry points delegate to kit Select, retaining form value and keyboard/accessibility behavior.
- P63: offline previews request the last persisted picture without waking a source. Cached pictures retain their capture time and stale status through the worker and native UI. Missing providers retain configured camera descriptors during startup. Live polling cannot overlap itself.
- Native playback retries both initial negotiation failures and repeated decoder exits with bounded backoff until its view is cancelled. Native and Electron retain one server-authorized warm owner for at most 30 seconds after a tab closes; no decoder is retained. Battery/legacy denial, explicit shutdown, home changes and uncertain release retain their existing safeguards.
- P64: the native Eufy WebSocket bridge now has a catalog entry with an immutable multi-architecture image reference and a private configuration bootstrap. Installation can transactionally adopt the recognized legacy container, retaining its observed data bind, with no parallel Eufy cloud owner. Modified manifests, ambiguous containers and missing credentials are rejected before migration.

## Observed local checks

- PASS — `pnpm exec vitest run packages/ui/test/controls/picker-gpui.test.tsx packages/apps/test/mounts.test.ts apps/hub/test/camera/composition.test.ts apps/hub/test/camera/reconcile.test.ts`: 4 files, 13 tests. The native picker test checks actual opaque glyph pixels after entry and parent rerenders, click/exit behavior and top/bottom placement during scrolling. Its explicit 20-second test budget accommodates the existing 15-second native child process; no assertions were removed.
- PASS — `pnpm exec vitest run packages/apps/test/eufy.test.ts packages/apps/test/lifecycle.test.ts apps/hub/test/standalone/eufy-app.test.ts apps/hub/test/camera/eufy.test.ts`: 4 files, 19 tests after building `@haus/apps`.
- PASS — `pnpm exec vitest run apps/desktop/test/camera/warm.test.ts apps/desktop/src/gpui/camera/test/warm.test.ts apps/desktop/src/gpui/camera/stream.test.ts`: 3 files, 24 tests. Includes recovery beyond the former three-exit limit, initial failure, ownership barriers and bounded tab retention.
- PASS — `pnpm --filter @haus/desktop exec bun --conditions=development scripts/gpui/checks/camera/preview.tsx`: actual native pixels contain the offline/stale pictures; only the fresh picture updates the capture-time callback, using its original timestamp.
- PASS — isolated Chrome fixture: keyboard navigation, disabled options, typeahead, Escape/Tab, native form value, resizing and dark/light presentation.
- PASS — `pnpm --filter @haus/gpui fork:build`, `pnpm --filter @haus/ui build`, `pnpm --filter @haus/apps build`, `pnpm --filter @haus/hub build`, and final affected desktop typechecking.
- Full repository validation is recorded separately in [repository checks](2026-12-04.md).

## Authorized rollout and live observations

Only the camera/App slice was deployed: 12 JavaScript files on each Hub, with checksums, syntax verification and recoverable file backups. Miku was healthy after 22.3 seconds. The first Pi attempt exceeded its former 90-second startup budget and automatically rolled back. The focused retry allowed cold startup and was healthy after 114.8 seconds. Unrelated pending HA update code was not deployed.

The Eufy service was backed up privately before adoption (`eufy-before-app-20261204`, data archive SHA-256 `18bfb80a8d80e106ab9cbf8beac301c1c9bd239892ae22937bb119538ffa331f`). The API installed the catalog entry successfully. Apps lists Eufy Security Bridge as running. Exactly one managed Eufy container runs; the legacy data bind and `persistent.json` remain intact. Managed options are read-only inside the bridge and mode 0600 on disk. The camera retained `camera.outdoor_side_camera` and produced changing fresh snapshots and advancing HLS after migration.

A sustained live check held and renewed one warm owner for more than two minutes. All seven samples returned a newer fresh picture and a readable video segment (162–168 kB); the HLS media sequence advanced from 0 to 62. The same owner was explicitly released successfully. App inspection redacted the configured password. No Eufy container runs on Miku.

Outdoor Camera also had a physical network outage. It returned fresh changing snapshots after the user's initial repair and a later source reconnect, then lost connectivity again. The user confirmed it was also offline in Aqara and is investigating the physical failure; no further Outdoor operations are being performed. A growing playlist alone is not accepted as proof of camera recovery because provider fallback video can also produce segments. No factory reset, new pairing, recording deletion or household light control was performed.

The PTY subprocess helper was updated separately on both Hubs, with exact file backups and Python syntax verification, without restarting either Hub. A new verified hybrid terminal connection then executed the read-only command successfully with exit 0.

## Limits

Network recovery is bounded and retryable; these observations do not guarantee uninterrupted physical Wi-Fi or cloud service. Native renderer changes require restarting an already running desktop process to load the rebuilt addon. Microphone consent and phone browser HTTPS calibration are separate from the completed [driver transport repair](2026-12-04-driver.md).
