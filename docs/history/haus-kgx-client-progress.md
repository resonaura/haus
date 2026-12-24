# Universal clients and KazumiGX: progress ledger

One ledger for the client track in HAUS and KazumiGX (KGX). The brief itself is the owner's private
note and is not in Git. Numbers such as `07.2` are its sections. This file says what is done, how it
was checked and what comes next. It is updated with every milestone.

Statuses: `TODO`, `IN_PROGRESS`, `IMPLEMENTED_UNVERIFIED` (written, never run on its target), `PASS`
(checked as the evidence says, no more), `PARTIAL`, `FAIL`, `BLOCKED_EXTERNAL`, `HIL_REQUIRED`
(needs a real device), `NOT_APPLICABLE`.

## Revisions

| Repository | Branch                   | State                            |
| ---------- | ------------------------ | -------------------------------- |
| HAUS       | `feat/universal-clients` | Merged into `main` on 2026-12-23 |
| KGX        | `feat/adaptive-clients`  | Merged into `main` on 2026-12-23 |

HAUS uses KGX `0.1.0-alpha.4`, which was published from `8530522` on 2026-12-24 with all 44 packages,
after a green CI of `main`. It installs from the lockfile, without packed packages. It brings the
fixes for a phone that alpha.3 lacked, hover and targets of 48 dp on Android, the mouse of filled
children, text that follows the size a person has set in the browser, and pictures of a window.
Checks that drive a window off the screen need an engine that is not published:
`.github/actions/headless` builds it from the tag once for each version.

## Blockers outside of the work

| ID  | What is missing                                      | What it stops                      | Smallest unblock                                                                                                 |
| --- | ---------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| B3  | No real phone, tablet, TV, watch, console or headset | Every row that says `HIL_REQUIRED` | The owner tries a build on a device. Simulators and emulators are in `mobile.yml`, `watch.yml` and `screens.yml` |

## Rules that came later than the brief

- Every component that the phone uses is in KGX. The bar at the bottom is a floating capsule of our
  glass, with our rim and motion; on the page of a server it shows the tabs of that server.
- One outline on anything: never a border and a rim, and never a surface in a surface.
- Pictures are compared with KGX Native as well, and not only between a browser and React Native.

## M0. Inventory

| ID   | Task                                             | Status  | Evidence                                                                                                      |
| ---- | ------------------------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------- |
| 01.1 | HAUS inventory: clients, routes, hub API         | PASS    | The matrix below; pages from `packages/ui/src/components/management/views/navigation.ts`                      |
| 01.2 | Feature matrix                                   | PARTIAL | [Features](#features). Rows without a test of their own say so                                                |
| 01.3 | KGX inventory of components                      | PASS    | `docs/architecture/catalogue.md` in KGX, generated; `apps/parity/src/coverage.ts` reads it                    |
| 01.4 | Decisions                                        | PASS    | [ADR 0004](../adr/0004-client-rendering-and-shared-logic.md)                                                  |
| 01.4 | First slice: pair, room, light, scene, reconnect | PASS    | `apps/hub/test/integration/phone.test.ts` against the real NestJS hub; `packages/client/test/session.test.ts` |
| 01.5 | Baseline pictures and traces                     | PARTIAL | Pictures of the parity run. No performance traces yet, see 06.2                                               |

## M2. KGX: adaptivity and React Native

| ID     | Task                                                                 | Status                                                 | Evidence                                                                                                                                                                                                                                                                                                                                                 |
| ------ | -------------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 04.1   | Adaptive environment, container queries, input, safe area            | PASS (browser, RN web)                                 | KGX `715fd7c`, `packages/components/ui/test`                                                                                                                                                                                                                                                                                                             |
| 04.1   | Sheets for dialogs, bar of tabs, tab shell, wrapping grids           | PASS (browser, RN web)                                 | KGX `70a790e`, `8e9170c`, `66b7fce`, `5c04d66`                                                                                                                                                                                                                                                                                                           |
| 04.2   | Every component is drawn by a scene                                  | PASS                                                   | 818 of 823; the other five are data for the component around them (`apps/parity/exceptions.json`). A new export without a scene fails `pnpm parity`                                                                                                                                                                                                      |
| 04.2   | Studio previews with containers, insets, RTL, a keyboard and devices | PASS (browser)                                         | KGX `apps/studio/src/device.tsx`: ten windows from a small phone to a round watch. Large text is in `pnpm parity --conditions` and not in Studio                                                                                                                                                                                                         |
| 05.1–5 | Browser, React Native and KGX Native compared                        | PASS (RN over RN web; the engine as WebAssembly)       | `pnpm parity`: 1536 comparisons, 1485 the same, 51 with a reason each in `apps/parity/known.json`, at 390 dark and 900 light, at rest and opened. Measured before the new themes were merged                                                                                                                                                             |
| 04.1   | Components for a remote                                              | PASS (browser, RN web)                                 | KGX `86a319d`: 18 tests, parity in all three renderers. On a TV the focus is the system's: `packages/renderers/mobile/test/tv.test.tsx` with a stand-in                                                                                                                                                                                                  |
| 05.2   | The same on compiled iOS and Android apps                            | PASS (simulators); HIL_REQUIRED                        | `mobile.yml`, run 51517053828 with alpha.4: the release app walked on Android phone, Android TV and the panel of a Quest, and started on iPhone, Apple TV and Vision Pro                                                                                                                                                                                 |
| 05.4   | High contrast, text scale, pressed and focused states, right to left | PASS (browser, RN web; the engine as WebAssembly)      | `pnpm parity --conditions` in KGX, recorded on Linux from CI run 51442472607: 5409 comparisons, 5248 the same, 161 not. Those that rest does not explain, 54, have a reason each in `apps/parity/conditions.json` (KGX `67540d1`). Six of them are one fault of the engine: a child with a painted background keeps the mouse from the wrapper around it |
| 05.7   | IME, long press, remote on devices                                   | HIL_REQUIRED                                           |                                                                                                                                                                                                                                                                                                                                                          |
| 02.1   | A sample that is not HAUS: phone, TV, watch                          | PASS (browser, RN web); watches IMPLEMENTED_UNVERIFIED | KGX `examples/timers`: one controller, a screen for touch, one for a remote, Swift and Kotlin held to shared vectors and never compiled                                                                                                                                                                                                                  |

## M3. KGX Native

| ID   | Task                                                        | Status                     | Evidence                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---- | ----------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 06.1 | Review of GPUI and Zed                                      | PARTIAL                    | KGX `docs/upstream/ledger.json`: 46 entries. After the first 36 came the inner edge of borders, fallback fonts, NUL in clipboard text, the blur of macOS 27 and running out of memory in wgpu (`ae7b963`, `adf86e0`). They are on `main` of KGX since `1ad6254` and come after alpha.4, with the compositor. About 600 newer commits are open                                                                       |
| 06.2 | Heavy scenes measured before and after                      | PARTIAL                    | KGX `c24275a`: a window of 400 focusable rows redrawn in 2.0 ms and not 3.5 ms (Linux x64). `pnpm bench:scenes` on `main` opens seven heavy scenes in a real window and gives p50, p95 and p99: a fast scroll over 10,000 rows took 8.9 / 11.1 / 13.8 ms and takes 2.5 / 2.9 / 3.1 ms (M-series MacBook with other work, release), and none draws at rest. The engine does not measure GPU time or missed refreshes |
| 06.3 | Spring overscroll on every scroll surface                   | PASS (tests of the engine) | KGX `cc49e98`; replays at 30 to 144 Hz in `packages/renderers/native/test/overscroll.test.ts` and the Rust tests                                                                                                                                                                                                                                                                                                    |
| 05   | Text, gradients, presses, shadows and glass as in a browser | PASS (Linux, WebGL)        | KGX `95307c9`, `c5111ca`, `c5c5165`. HLSL compiles with DXC and never ran on Windows. Metal is changed alike and not compiled here                                                                                                                                                                                                                                                                                  |

## M1 and M4. The client

| ID     | Task                                                                      | Status                        | Evidence                                                                                                                                                                                                                                                                                                                                                                                  |
| ------ | ------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 02.1   | One home engine for the web, the phone and the desktop                    | PARTIAL                       | `packages/client/src/session`, `packages/host/src/hub/home.ts`. The desktop shares `HubHome`, rights, commands and notices (`packages/host/src/home`), and has a runtime of its own only for pairing, Home Assistant and the system                                                                                                                                                       |
| 07.1   | Discovery, address, QR, code, saved session, sign-out                     | PASS (tests)                  | `apps/mobile/test/runtime.test.ts`, `hub-session.test.ts`, `phone.test.ts`                                                                                                                                                                                                                                                                                                                |
| 07.1   | Several homes and accounts, switching between them                        | PASS (tests)                  | `apps/mobile/src/home/homes.ts`, `homes.test.ts`: apart, restart, sign-out, revoked, moved. The desktop still has one                                                                                                                                                                                                                                                                     |
| 07.1   | People: list, invite by QR with a role, change a role, remove             | PASS (tests)                  | `apps/hub/src/auth/people.ts`, `packages/ui/src/components/settings/people`, `packages/client/test/people.test.tsx`. NestJS hub only: Nano has no contract for it. Opening the link from a camera was not tried on a device                                                                                                                                                               |
| 07.2   | Pages follow the capabilities of the hub                                  | PASS (tests)                  | `packages/client/src/home/abilities.ts`, `packages/client/test/abilities.test.ts`                                                                                                                                                                                                                                                                                                         |
| 07.2   | Actions follow the role of the person                                     | PASS (tests)                  | `packages/client/src/session/rights.ts`, `session.test.ts`. Pages for administrators stay readable and say why they cannot be changed                                                                                                                                                                                                                                                     |
| 07.3   | Every page of the desktop on a phone-sized window                         | PASS (browser, RN web)        | `4b6fc81e`, `7e5d43b8`, `d328edfc`, pictures of the tour                                                                                                                                                                                                                                                                                                                                  |
| 07.3   | How a scene, a script or an automation went, and what did not follow      | PASS (tests)                  | `packages/core/src/automation/outcome.ts`, `packages/client/src/management/runs.tsx`. Said after a run and kept in a history. Nano says it after a run and keeps none; Home Assistant has its own page                                                                                                                                                                                    |
| 07.4   | Deep links                                                                | PASS (emulator); HIL_REQUIRED | `packages/client/src/home/links` with tests. The walk of the Android phone opens a page by `haus://remotes`, and an address that is no page changes nothing. A simulator of an iPhone cannot be walked                                                                                                                                                                                    |
| 07.4   | Notifications, widgets, shortcuts                                         | IMPLEMENTED_UNVERIFIED        | `packages/client/src/surface`, `apps/mobile/modules/haus-surface`, `apps/mobile/targets/HausWidget`: [surface.md](../architecture/clients/surface.md). `surface.test.tsx`, `apps/mobile/test/surface.test.ts`. The app with the Android half was built (`assembleDebug`, 2026-12-23); the iOS half with `HausWidget` is built by `mobile.yml` with Xcode, and neither was seen on a phone |
| 08.1–2 | Encrypted store per home, hub and session; nothing left after sign-out    | PASS (tests)                  | `phone.test.ts`, `mobile-persistence.test.ts`                                                                                                                                                                                                                                                                                                                                             |
| 08.6   | Edits of rules are conditional, conflicts are shown and merged where safe | PASS (tests)                  | `ifRevision` of scenes, scripts and automations, `packages/core/src/transport/config`; E02                                                                                                                                                                                                                                                                                                |
| 08.3   | Snapshot, cursor, replay, tombstones                                      | PASS (tests)                  | `packages/core/test/sync`, `apps/hub/test/integration/replication.test.ts`                                                                                                                                                                                                                                                                                                                |
| 08.6   | Commands: told apart, never repeated, never kept for later                | PASS (tests)                  | `packages/client/src/session/ledger.ts`, `packages/client/test/session.test.ts`                                                                                                                                                                                                                                                                                                           |
| 08.7   | Replicas of history on a client                                           | PASS (tests)                  | `packages/client/src/session/history.ts`: what was opened, for a week, within limits; asks for the end only; away from the hub it says until when it knows. `history.test.ts`. The `history` stream of sync is not pulled                                                                                                                                                                 |

## M5 to M7

| ID   | Task                                     | Status                                | Evidence                                                                                                                                                                                                                                                                                 |
| ---- | ---------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 02   | View of a home for a TV                  | PASS (browser, RN web)                | `packages/client/src/tv`, `packages/client/test/tv.test.tsx`; walked with arrow keys in both renderers                                                                                                                                                                                   |
| 02   | tvOS and Android TV app                  | PASS (simulators); HIL_REQUIRED       | `EXPO_TV=1` in `apps/mobile`. `mobile.yml`, run 51517053828: Android TV is walked with the arrows of a remote, Apple TV starts and stays up. No search for hubs on tvOS                                                                                                                  |
| 02   | watchOS app                              | PASS (simulator); HIL_REQUIRED        | `apps/watch/apple`, components from `@kgx/watch`. Started and walked in the simulator by `watch.yml`, run 51472584619: [watch.md](../architecture/watch.md). The walk showed that a long word broke in the middle on a small watch; fixed in KGX `b64e1cc`, after alpha.4. No real watch |
| 02   | Wear OS app                              | PASS (emulator); HIL_REQUIRED         | `apps/watch/wear` with a Tile and a complication. Started and walked on an emulator, with a turned crown, by `watch.yml`, run 51472584619. No real watch                                                                                                                                 |
| 07.4 | Continuation from TV or watch to a phone | PASS (tests)                          | `packages/client/src/home/links/handoff.ts`: five minutes, no rights and no commands in the link; `handoff.test.ts`                                                                                                                                                                      |
| 09   | Kitsune helper                           | PASS (tests); HIL_REQUIRED for phones | A phone finds devices for a hub that cannot hear them: [helpers.md](../architecture/helpers.md), real hub in `apps/hub/test/integration/helper.test.ts`, cost measured. Nano has no routes for it. Not run on a phone, no energy numbers                                                 |
| 10.3 | CI for simulators and emulators          | PASS                                  | `mobile.yml`: six targets, all green in run 51517053828. `watch.yml`: run 51472584619. `screens.yml`: 14 browsers of TVs                                                                                                                                                                 |

## Scenarios

| ID  | Status                          | Evidence                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E01 | PASS (tests)                    | NestJS hub: `phone.test.ts`. A hub that moved, with a stranger at its old address: `moved.test.ts`. Being sent out: `roles.test.ts`. Nano as a host process: `packages/host/test/hub/nano-clients.test.ts` (approval, a wrong pin, a wrong code). It found that a phone gave its session to whoever had the old address                                                                                         |
| E02 | PASS (tests)                    | `apps/hub/test/integration/people.test.ts`: two phones, one NestJS hub, one of them offline. The screen: `packages/client/test/conflict.test.tsx`. Nano has one revision for its whole configuration: `nano-clients.test.ts`                                                                                                                                                                                    |
| E03 | PASS (tests)                    | `apps/hub/test/integration/scene.test.ts`: four lamps on a real NestJS hub, a report, an automation, a scene, one lamp gone, two phones. The screen: `packages/client/test/runs.test.tsx`. On Nano: `nano-concurrency.test.ts`                                                                                                                                                                                  |
| E04 | PASS (tests)                    | The screen: `packages/client/test/gesture.test.tsx` (brightness, colour, a thermostat; reports, a turned phone, a lost hub, a cancelled finger). The lamp: `apps/hub/test/integration/dimming.test.ts` on a real NestJS hub                                                                                                                                                                                     |
| E05 | PASS (tests)                    | A role: `apps/hub/test/integration/roles.test.ts` on a real NestJS hub, with an open app that gains and loses rights and is sent out. A changed manifest changes the pages: `abilities.test.ts`. Widgets and shortcuts are emptied when a session ends: `surface.test.tsx`                                                                                                                                      |
| E06 | PASS (tests)                    | `apps/hub/test/integration/setup.test.ts`: two phones on a real NestJS hub with the network device: a mistake, a change of mind, a device added, added twice, moved, refused to a member, removed. It found that a refused removal was shown as done, that one address could be added twice, that an expired setup asked for a HomeKit code, and that the NestJS hub let members set up and remove integrations |
| E07 | PASS (tests)                    | `packages/client/test/cameras.test.ts`; switching homes while a picture is on its way: `apps/mobile/test/cameras.test.ts`. It found a picture of the old home in the new one                                                                                                                                                                                                                                    |
| E08 | PASS (emulators); HIL_REQUIRED  | `packages/client/test/tv.test.tsx` walks it with a remote on the demo home and its real reducer; `mobile.yml` does so on Android TV, and `screens.yml` in the browsers of TVs from 2014 on, with a hub. No real TV                                                                                                                                                                                              |
| E09 | PASS (simulators); HIL_REQUIRED | `apps/hub/test/integration/wrist.test.ts` and `packages/core/test/wrist`: a favourite, a lost companion, no second command, stale complications. Both watch apps are walked in `watch.yml`: a round display, a crown, a home that is not there. No real watch                                                                                                                                                   |
| E10 | PASS (tests)                    | `apps/hub/test/integration/helper.test.ts`: two helpers, a lease that ran out, late output refused, switched off, the hub goes on alone                                                                                                                                                                                                                                                                         |
| E11 | PASS (tests)                    | A restart while the hub is away, a pending save at sign-out, and the app killed at every single write of pairing, switching and signing out: `apps/mobile/test/homes.test.ts`. The storage is a model of the phone's, not a phone                                                                                                                                                                               |
| E12 | PARTIAL                         | `pnpm parity` in KGX with the themes of today: 1552 scenes at rest, 1501 the same, 51 known with a reason in `apps/parity/known.json`, 0 broken. Without devices                                                                                                                                                                                                                                                |
| E13 | PARTIAL                         | Overscroll replays, and the seven scenes of `bench:scenes` with times for each frame (06.2). No GPU times                                                                                                                                                                                                                                                                                                       |
| E14 | IN_PROGRESS                     | KGX comes from the registry; a clean clone installs and bundles the phone for Android. CI of `main` passes except for the sizes of the Nano firmware (`nano-images`), which wait for the owner                                                                                                                                                                                                                  |

## Features

Pages of the client and where they were seen to work. "Web" is the browser app, "RN" the phone app
drawn by React Native Web, "Desktop" the app in Electron and in the engine. Nothing here was run on
a phone.

| Page or flow                 | Needs of the hub                                 | Web | RN                   | Desktop | Tests of its own                                                |
| ---------------------------- | ------------------------------------------------ | --- | -------------------- | ------- | --------------------------------------------------------------- |
| Home, favorites, search      | none                                             | yes | yes                  | yes     | `packages/client/test`, `packages/ui/test`                      |
| Rooms and a room             | `home.rooms`                                     | yes | yes                  | yes     | `phone.test.ts`                                                 |
| Devices, groups, a device    | none                                             | yes | yes                  | yes     | `packages/ha/test`                                              |
| Scenes and their editor      | `home.scenes`                                    | yes | yes                  | yes     | `phone.test.ts`, `packages/ui/test`                             |
| Automations and their editor | `automation.execute`                             | yes | yes                  | yes     | `nano-automation-parity.test.ts`, `packages/ui/test`            |
| Remotes                      | `remote.ir.transmit` or `media.playback.control` | yes | yes                  | yes     | `packages/ui/test`                                              |
| Audio and intercom           | `media.audio.route` and others                   | yes | yes, no system audio | yes     | `apps/desktop/test/media`                                       |
| Cameras, recordings          | `camera.live`, `camera.recording`                | yes | yes                  | yes     | `cameras.test.ts`, `apps/hub/test/integration/playback.test.ts` |
| Integrations, add a device   | one of the protocols                             | yes | yes                  | yes     | `packages/host/test/hub`                                        |
| Apps and HACS                | `integration.apps`, `integration.kitsune.full`   | yes | yes                  | yes     | `packages/host/test/hub/apps.test.ts`                           |
| Servers, disks, services     | none                                             | yes | yes                  | yes     | `packages/servers/test`                                         |
| Statistics                   | `hub.history`                                    | yes | yes                  | yes     | `packages/ui/test`                                              |
| Settings, hidden, attention  | none                                             | yes | yes                  | yes     | `packages/ui/test`                                              |

## Found on the way, for the owner to decide

- The NestJS hub checks the role on rooms, apps and pairing, but not on `DELETE /api/devices/:id`,
  `POST /api/devices`, scenes and rules: any signed-in member or guest can call them. Clients do
  not offer it to them. Changing what a hub accepts is not part of this track.
- A Nano lets a client in by the fingerprint in its code, which a TV cannot scan or type. A TV works
  with full hubs only.

- **Closed:** `POST /api/auth/pair` of the NestJS hub took any grant that a stranger had written
  himself with the public IDs of the hub, and made him an administrator without a code. Since
  `54b47296` a grant is known to the hub, lasts five minutes and works once. Hubs that run an older
  build still have it.

- **Closed:** a command for an MQTT device whose broker says that it is offline was accepted, shown as
  done, and left with the broker for the day it comes back. The hub answers `mqtt_endpoint_offline`
  (409) now.
- **Closed:** a run whose parallel branch or whose scene lost a device was called complete.
- **Closed:** the desktop dropped its live connection at every topic that it did not know, such as
  each run of an automation, and never got the levels of what is playing (`media-meters`).
- Added to the contract of the NestJS hub: `api/auth/people` for administrators, with
  `invitations`, and the live topic `people`. An older desktop reconnects when it hears the topic.
- For the owner: somebody who joins without an invitation still gets the role that the app asks for,
  which is administrator. That is how the pairing contract was, and it was not changed.
- Added to the contract of the NestJS hub: `target` in a step result, which older clients ignore.
- **Closed:** a hub pushes the fields that changed, and clients took them for the whole state. A lamp
  that was dimmed looked switched off until the next full read, on the desktop as well.

## The release for Android on an emulator, 2026-12-23

Walked with `apps/mobile/e2e/android.ts` on Android 11, arm64: it starts, opens the demo home and
reaches the devices. Faults that only the layout engine of a phone shows, and where they are fixed:

- **Haus:** the start crashed (R8 took a constructor away); the welcome screen lay under the status bar.
- **KGX, published with alpha.4:** the rail of categories was 16 757 px high; both halves of the choice of a
  hub took the whole width; camera tiles lay over each other; the picture of a scene did not cover
  its card. With alpha.3 the walk
  failed; `mobile.yml` shows it with alpha.4.

## Failures that are not of this work

- `apps/desktop/test/media/controller-hub-e2e.test.ts` stops with "The audio output stopped" in the
  Linux container, on `main` as well.
- `node scripts/check-engineering-rules.ts` names `packages/native/src/esphome/esphome.cpp`, which
  has 501 lines since the Phase 78 work.
- Tests that start real Home Assistant code (`packages/ha/test/flow-bridge.test.ts` and others) need the
  Python package `homeassistant`, which the container does not have.
- KGX: `packages/components/ui/test/design/legacy.test.tsx` compares a button with a snapshot from
  before the button's motion layer, on `main` as well.

## Next

In this order.

1. Real devices: everything that is `HIL_REQUIRED` (B3).
2. The baseline has no pictures and traces from before the work (01.5), and cannot get them now.
3. Five checks of the native desktop wait for KGX: `WAITING` in `apps/desktop/scripts/checks/headless.ts`.
4. A release of KGX after alpha.4 for what is on its `main`: long lists, the writing direction of KGX
   Native, ports from GPUI, the compositor. It should also take over what Haus draws by itself on phones
   for now (`apps/mobile/modules/haus-glass`): lists that fade at their ends, blur that grows, the
   lens on Android, the tint above the blur, and the place of the tab bar over Android's own bar.

Done since the last list: alpha.4; TVs and consoles
([screens.md](../architecture/clients/screens.md), [older.md](../architecture/clients/older.md)); a
clean clone in CI (E14); a hub that is set up without `HAUS_HUB_ID` and `HAUS_HOME_ID` gets names of
its own, and an old one keeps its own (`4141813a`); one home engine in the desktop as well
(`4287f661`); pictures of the native desktop on macOS. "Connect to save" in the demo home is right:
nothing can be saved there.
