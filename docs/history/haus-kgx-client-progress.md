# Universal clients and KazumiGX: progress ledger

One ledger for the client track in HAUS and KazumiGX (KGX). The brief itself is the owner's private
note and is not in Git. Numbers such as `07.2` are its sections. This file says what is done, how it
was checked and what comes next. It is updated with every milestone.

Statuses: `TODO`, `IN_PROGRESS`, `IMPLEMENTED_UNVERIFIED` (written, never run on its target), `PASS`
(checked as the evidence says, no more), `PARTIAL`, `FAIL`, `BLOCKED_EXTERNAL`, `HIL_REQUIRED`
(needs a real device), `NOT_APPLICABLE`.

## Revisions

| Repository | Branch                   | Based on             |
| ---------- | ------------------------ | -------------------- |
| HAUS       | `feat/universal-clients` | `main` at `9c12c5c7` |
| KGX        | `feat/adaptive-clients`  | `main` at `60007a5`  |

HAUS needs a KGX release after `0.1.0-alpha.1`: the branch uses APIs of the KGX branch. Until it is
published, HAUS is built here against packed KGX packages and does not install from a clean clone.

## Blockers outside of the work

| ID  | What is missing                                                      | What it stops                                   | Smallest unblock                                                                                     |
| --- | -------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| B1  | The environment has no right to push to GitHub                       | Push, CI, simulators on runners                 | Connect GitHub to the environment for both repositories, or push the two local branches from the Mac |
| B2  | KGX is not published after `0.1.0-alpha.1`                           | E14, a clean clone of HAUS                      | Run `release.yml` of KGX for the next alpha, then `pnpm -r up "@kgx/*@<version>"` in HAUS            |
| B3  | No Mac with Xcode, no Android SDK and no emulator in the environment | Any run on iOS, Android, tvOS, watchOS, Wear OS | B1, so that CI runs them, or a build on the Mac                                                      |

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

| ID     | Task                                                       | Status                                           | Evidence                                                                                                                                                |
| ------ | ---------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 04.1   | Adaptive environment, container queries, input, safe area  | PASS (browser, RN web)                           | KGX `715fd7c`, `packages/components/ui/test`                                                                                                            |
| 04.1   | Sheets for dialogs, bar of tabs, tab shell, wrapping grids | PASS (browser, RN web)                           | KGX `70a790e`, `8e9170c`, `66b7fce`, `5c04d66`                                                                                                          |
| 04.2   | Every component is drawn by a scene                        | PASS                                             | 818 of 823; the other five are data for the component around them (`apps/parity/exceptions.json`). A new export without a scene fails `pnpm parity`     |
| 04.2   | Studio previews with containers, insets, RTL, large text   | TODO                                             |                                                                                                                                                         |
| 05.1–5 | Browser, React Native and KGX Native compared              | PASS (RN over RN web; the engine as WebAssembly) | `pnpm parity`: 1536 comparisons, 1497 the same, 39 with a reason each in `apps/parity/known.json`, at 390 dark and 900 light, at rest and opened        |
| 04.1   | Components for a remote                                    | PASS (browser, RN web)                           | KGX `86a319d`: 18 tests, parity in all three renderers. On a TV the focus is the system's: `packages/renderers/mobile/test/tv.test.tsx` with a stand-in |
| 05.2   | The same on compiled iOS and Android apps                  | BLOCKED_EXTERNAL (B1, B3)                        |                                                                                                                                                         |
| 05.4   | High contrast, RTL, text scale, pressed and focused states | TODO                                             | The scenes have light, dark, rest and opened only                                                                                                       |
| 05.7   | IME, long press, remote on devices                         | HIL_REQUIRED                                     |                                                                                                                                                         |
| 02.1   | A sample that is not HAUS: phone, TV, watch                | TODO                                             |                                                                                                                                                         |

## M3. KGX Native

| ID   | Task                                                        | Status                     | Evidence                                                                                                                           |
| ---- | ----------------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 06.1 | Review of GPUI and Zed                                      | PARTIAL                    | KGX `docs/upstream/ledger.json`: gpui through `11259003`, zed through `98c6c140`. Newer commits are open                           |
| 06.2 | Heavy scenes measured before and after                      | TODO                       |                                                                                                                                    |
| 06.3 | Spring overscroll on every scroll surface                   | PASS (tests of the engine) | KGX `cc49e98`; replays at 30 to 144 Hz in `packages/renderers/native/test/overscroll.test.ts` and the Rust tests                   |
| 05   | Text, gradients, presses, shadows and glass as in a browser | PASS (Linux, WebGL)        | KGX `95307c9`, `c5111ca`, `c5c5165`. HLSL compiles with DXC and never ran on Windows. Metal is changed alike and not compiled here |

## M1 and M4. The client

| ID     | Task                                                                   | Status                 | Evidence                                                                                                                                   |
| ------ | ---------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 02.1   | One home engine for the web, the phone and the desktop                 | PARTIAL                | `packages/client/src/session`, `packages/host/src/hub/home.ts`. The desktop shares `HubHome`, and still has a runtime of its own around it |
| 07.1   | Discovery, address, QR, code, saved session, sign-out                  | PASS (tests)           | `apps/mobile/test/runtime.test.ts`, `hub-session.test.ts`, `phone.test.ts`                                                                 |
| 07.1   | Several homes and accounts, switching between them                     | PASS (tests)           | `apps/mobile/src/home/homes.ts`, `homes.test.ts`: apart, restart, sign-out, revoked, moved. The desktop still has one                      |
| 07.2   | Pages follow the capabilities of the hub                               | PASS (tests)           | `packages/client/src/home/abilities.ts`, `packages/client/test/abilities.test.ts`                                                          |
| 07.2   | Actions follow the role of the person                                  | PASS (tests)           | `packages/client/src/session/rights.ts`, `session.test.ts`. Pages for administrators stay readable and say why they cannot be changed      |
| 07.3   | Every page of the desktop on a phone-sized window                      | PASS (browser, RN web) | `4b6fc81e`, `7e5d43b8`, `d328edfc`, pictures of the tour                                                                                   |
| 07.4   | Deep links                                                             | PARTIAL                | `packages/client/src/home/links` with tests; not run on a device                                                                           |
| 07.4   | Notifications, widgets, shortcuts                                      | TODO                   |                                                                                                                                            |
| 08.1–2 | Encrypted store per home, hub and session; nothing left after sign-out | PASS (tests)           | `phone.test.ts`, `mobile-persistence.test.ts`                                                                                              |
| 08.3   | Snapshot, cursor, replay, tombstones                                   | PASS (tests)           | `packages/core/test/sync`, `apps/hub/test/integration/replication.test.ts`                                                                 |
| 08.6   | Commands: told apart, never repeated, never kept for later             | PASS (tests)           | `packages/client/src/session/ledger.ts`, `packages/client/test/session.test.ts`                                                            |
| 08.7   | Replicas of history on a client                                        | TODO                   |                                                                                                                                            |

## M5 to M7

| ID   | Task                                     | Status                          | Evidence                                                                                                                                                      |
| ---- | ---------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 02   | View of a home for a TV                  | PASS (browser, RN web)          | `packages/client/src/tv`, `packages/client/test/tv.test.tsx`; walked with arrow keys in both renderers                                                        |
| 02   | tvOS and Android TV app                  | IMPLEMENTED_UNVERIFIED (B1, B3) | `EXPO_TV=1` in `apps/mobile`: Metro bundles and native projects are made here; `mobile.yml` builds and walks them once B1 is gone. No search for hubs on tvOS |
| 02   | watchOS app                              | TODO                            |                                                                                                                                                               |
| 02   | Wear OS app                              | TODO                            |                                                                                                                                                               |
| 07.4 | Continuation from TV or watch to a phone | PASS (tests)                    | `packages/client/src/home/links/handoff.ts`: five minutes, no rights and no commands in the link; `handoff.test.ts`                                           |
| 09   | Kitsune helper                           | TODO                            |                                                                                                                                                               |
| 10.3 | CI for simulators and emulators          | BLOCKED_EXTERNAL (B1)           | `.github/workflows/mobile.yml`, never run                                                                                                                     |

## Scenarios

| ID  | Status           | Evidence                                                                                                                                                                          |
| --- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E01 | PARTIAL          | NestJS hub: `phone.test.ts`. Nano as a host process: `packages/host/test/hub/nano-clients.test.ts` (approval, a wrong pin, a wrong code). A changed address: `mobile-persistence` |
| E02 | PARTIAL          | Conflicts and tombstones in `packages/core/test/sync`; no journey with two clients                                                                                                |
| E03 | PARTIAL          | `nano-concurrency.test.ts` on the hub; the screens are not asserted                                                                                                               |
| E04 | TODO             |                                                                                                                                                                                   |
| E05 | PARTIAL          | A changed manifest changes the pages: `abilities.test.ts`                                                                                                                         |
| E06 | PARTIAL          | Flows of the hub have tests; no journey through the client                                                                                                                        |
| E07 | PARTIAL          | `packages/client/test/cameras.test.ts`; switching hubs is not covered                                                                                                             |
| E08 | PARTIAL          | `packages/client/test/tv.test.tsx` walks it with a remote on the demo home and its real reducer; no TV                                                                            |
| E09 | TODO             |                                                                                                                                                                                   |
| E10 | TODO             |                                                                                                                                                                                   |
| E11 | PARTIAL          | A restart while the hub is away, a pending save at sign-out; no kill in the middle of a write                                                                                     |
| E12 | PARTIAL          | `pnpm parity` in KGX, without devices                                                                                                                                             |
| E13 | PARTIAL          | Overscroll replays; no complex layout with a trace                                                                                                                                |
| E14 | BLOCKED_EXTERNAL | B1, B2                                                                                                                                                                            |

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

## Failures that are not of this work

- `apps/desktop/test/media/controller-hub-e2e.test.ts` stops with "The audio output stopped" in the
  Linux container, on `main` as well.
- `node scripts/check-engineering-rules.ts` names `packages/native/src/esphome/esphome.cpp`, which
  has 501 lines since the Phase 78 work.
- KGX: `packages/components/ui/test/design/legacy.test.tsx` compares a button with a snapshot from
  before the button's motion layer, on `main` as well.

## Next

1. Notifications, widgets and shortcuts.
2. Watch apps, Kitsune helper, journeys E02 to E11.
3. Heavy scenes of the engine under a profiler, newer commits of GPUI.
