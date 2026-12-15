# Capability registry, manifest and negotiation

Phase 78 §49–§50. Decision record: [ADR 0003](../../adr/0003-capability-registry-and-native-core.md).

## Where things live

| Concern                                                     | Path                                          |
| ----------------------------------------------------------- | --------------------------------------------- |
| Registry (codes, ids, weights, dependencies)                | `packages/core/src/capabilities/registry.ts`  |
| Hardware limits, design sets per target                     | `packages/core/src/capabilities/hardware.ts`  |
| Manifest build and revision                                 | `packages/core/src/capabilities/manifest.ts`  |
| Untrusted manifest parsing                                  | `packages/core/src/capabilities/parse.ts`     |
| Extensible bitmasks                                         | `packages/core/src/capabilities/mask.ts`      |
| Shared client evaluation (presentation, workload admission) | `packages/core/src/capabilities/evaluate.ts`  |
| C / C++23 headers (generated, committed)                    | `packages/native/generated/haus/caps.{h,hpp}` |
| Generator and `--check`                                     | `packages/native/tools/caps.ts`               |
| Hub guard and tokens (importable by every domain)           | `apps/hub/src/capabilities/`                  |
| Hub manifest service, probes, endpoint (composition only)   | `apps/hub/src/manifest/`                      |
| Nano/Mini firmware report (`haus.caps.v1` + design mask)    | `firmware/nano/components/capabilities.h`     |

## Rules

- Codes are append-only `uint16`; a removed capability's code goes to `RETIRED_CAPABILITY_CODES`
  and is never reused. Tests, the generator and a C++ `static_assert` enforce this.
- Clients never derive features from `productModel`, hardware names or HA mode. They read the
  manifest and use `viewCapability` / `isCapabilityUsable` from `@haus/core/capabilities`.
- A state outside `available`, `delegated`, `client-assisted` is not usable. `not-compiled`,
  `hardware-missing` and `unsupported` hide the feature; `unconfigured` shows setup;
  `unavailable` shows the feature as temporarily unavailable.
- The Hub enforces: routes that run a capability locally carry `@RequireCapability(...)` and the
  global `CapabilityGuard` answers `409 capability_unavailable` with `missing` and, when one
  cluster Hub serves all of them, `delegateTo`.
- Delegation is only recorded from authenticated cluster state. Client-assisted capabilities
  name a `client` provider; they never become autonomous Hub behaviour.

## Wire contract

- `GET /api/auth/identity` → `capabilities: { schema, schemaVersion, revision }` (no manifest).
- `GET /api/capabilities` (auth required) → manifest; `ETag: "<revision>"`; `If-None-Match`
  with that tag → `304`.
- Live channel topic `capabilities` when the revision changes (Hub recomputes every 60 s and on
  demand). Clients refetch on that topic, on reconnect, app foreground, Hub update and cluster
  membership change.
- Nano/Mini `haus.caps.v1` JSON adds `"capSchema":1` and `"design":"<hex mask>"`.

## Full Hub probe mapping (OS Hubs)

A capability is reported from the providers mounted in the Nest composition and their
configuration (`apps/hub/src/manifest/probes.ts`). Absent probe → `not-compiled`.

| Capability                                                                                                             | Evidence used                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `hub.storage`, `hub.history`, `home.*` (except groups), `automation.*`, `media.playback.control`, `remote.ir.transmit` | Standalone home service mounted                                                                              |
| `protocol.matter.controller`                                                                                           | Matter service: `unconfigured` without `HAUS_MATTER_URL`, `unavailable` while the server is offline          |
| `protocol.homekit.ip/ble`, `protocol.homekit.bridge`                                                                   | HomeKit controller / publication services (BLE also needs a Bluetooth radio)                                 |
| `camera.*`                                                                                                             | Camera, stream and events services (HomeKit camera also needs publication)                                   |
| `media.*`                                                                                                              | Media service; Bluetooth audio needs the Bluetooth service and radio; system capture needs the native uplink |
| `remote.ir.receive`                                                                                                    | `client-assisted` (connected clients dispatch physical presses today)                                        |
| radios                                                                                                                 | `HAUS_HUB_RADIOS` override, else Linux sysfs; Zigbee/Thread only when configured                             |

Not yet built into the Hub process (reported `not-compiled`): `home.groups`,
`protocol.matter.bridge`, `protocol.zigbee`, `protocol.thread*`, `integration.esphome`,
`integration.kitsune.lite/wasm`, `integration.clientAssisted`, `system.ota`, `system.recovery`,
`security.pqPairing`, `hub.cluster.storageProvider`.

## Design matrix

Generated from `designCapabilities` (hardware ceiling, before runtime). `●` can be hosted
locally, `·` cannot (it may still be `delegated` to a cluster Hub). Nano has no Bluetooth.

| Code | Capability                     | Weight  | Nano WROOM | Nano S3 | Mini C6 | Mini C6+H2 | Air/Pro/Max |
| ---: | ------------------------------ | ------- | :--------: | :-----: | :-----: | :--------: | :---------: |
|    1 | `hub.core`                     | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|    2 | `hub.storage`                  | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|    3 | `hub.history`                  | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|    4 | `hub.statistics`               | compute |     ·      |    ·    |    ·    |     ·      |      ●      |
|    5 | `hub.backup`                   | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|    6 | `hub.cluster`                  | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|    7 | `hub.cluster.coordinator`      | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|    8 | `hub.cluster.storageProvider`  | compute |     ·      |    ·    |    ·    |     ·      |      ●      |
|    9 | `hub.live`                     | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   10 | `hub.preferences`              | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   11 | `home.rooms`                   | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   12 | `home.groups`                  | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   13 | `home.scenes`                  | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   14 | `home.scripts`                 | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   15 | `home.adaptiveLighting`        | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   16 | `automation.execute`           | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   17 | `automation.schedule`          | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   18 | `device.discovery`             | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   19 | `device.commissioning`         | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   20 | `protocol.matter.controller`   | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   21 | `protocol.matter.bridge`       | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   22 | `protocol.homekit.ip`          | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   23 | `protocol.homekit.ble`         | control |     ·      |    ·    |    ●    |     ●      |      ●      |
|   24 | `protocol.homekit.bridge`      | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   25 | `protocol.zigbee`              | control |     ·      |    ·    |    ·    |     ●      |      ●      |
|   26 | `protocol.thread`              | control |     ·      |    ·    |    ·    |     ●      |      ●      |
|   27 | `protocol.thread.borderRouter` | control |     ·      |    ·    |    ·    |     ●      |      ●      |
|   28 | `protocol.mqtt.client`         | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   29 | `protocol.mqtt.broker`         | compute |     ·      |    ·    |    ·    |     ·      |      ●      |
|   30 | `integration.esphome`          | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   31 | `integration.native`           | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   32 | `integration.kitsune.lite`     | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   33 | `integration.kitsune.wasm`     | control |     ·      |    ●    |    ●    |     ●      |      ●      |
|   34 | `integration.kitsune.full`     | compute |     ·      |    ·    |    ·    |     ·      |      ●      |
|   35 | `integration.clientAssisted`   | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   36 | `integration.apps`             | compute |     ·      |    ·    |    ·    |     ·      |      ●      |
|   37 | `radio.wifi`                   | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   38 | `radio.bluetooth`              | control |     ·      |    ·    |    ●    |     ●      |      ●      |
|   39 | `radio.zigbee`                 | control |     ·      |    ·    |    ·    |     ●      |      ●      |
|   40 | `radio.thread`                 | control |     ·      |    ·    |    ·    |     ●      |      ●      |
|   41 | `remote.ir.receive`            | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   42 | `remote.ir.transmit`           | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   43 | `remote.ir.learn`              | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   44 | `media.playback.control`       | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   45 | `media.airplay.sender`         | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   46 | `media.airplay.receiver`       | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   47 | `media.chromecast.sender`      | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   48 | `media.chromecast.receiver`    | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   49 | `media.audio.stream`           | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   50 | `media.audio.route`            | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   51 | `media.audio.calibration`      | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   52 | `media.multiroom`              | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   53 | `media.intercom`               | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   54 | `camera.discovery`             | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   55 | `camera.live`                  | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   56 | `camera.recording`             | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   57 | `camera.nvr`                   | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   58 | `camera.ai`                    | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   59 | `system.ota`                   | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   60 | `system.recovery`              | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   61 | `system.diagnostics`           | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   62 | `system.terminal`              | compute |     ·      |    ·    |    ·    |     ·      |      ●      |
|   63 | `system.telemetry`             | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   64 | `security.clientPairing`       | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   65 | `security.pqPairing`           | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   66 | `camera.talkback`              | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   67 | `camera.homekit`               | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   68 | `media.bluetoothAudio`         | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   69 | `media.systemAudioCapture`     | media   |     ·      |    ·    |    ·    |     ·      |      ●      |
|   70 | `system.repairs`               | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   71 | `system.updates`               | control |     ●      |    ●    |    ●    |     ●      |      ●      |
|   72 | `home.import`                  | control |     ●      |    ●    |    ●    |     ●      |      ●      |

## Feature-to-capability map (product inventory)

| Product feature                                                                         | Capabilities                                                                                        |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Home, rooms, devices, history, preferences                                              | `hub.core`, `hub.storage`, `hub.history`, `home.rooms`, `hub.preferences`                           |
| Scenes, scripts, automations, adaptive lighting                                         | `home.scenes`, `home.scripts`, `automation.execute`, `automation.schedule`, `home.adaptiveLighting` |
| HA import                                                                               | `home.import`                                                                                       |
| Statistics                                                                              | `hub.statistics`                                                                                    |
| IR remotes (FoxyIR)                                                                     | `remote.ir.transmit`, `remote.ir.receive`, `remote.ir.learn`                                        |
| Discovery and commissioning                                                             | `device.discovery`, `device.commissioning`                                                          |
| Matter, HomeKit, Zigbee, Thread, MQTT                                                   | `protocol.*`                                                                                        |
| Vendor bridges, native LAN integrations, ESPHome                                        | `integration.native`, `integration.esphome`                                                         |
| Kitsune / HACS runtime, Docker Apps                                                     | `integration.kitsune.*`, `integration.apps`                                                         |
| Cameras, live, NVR, talkback, HomeKit camera, AI                                        | `camera.*`                                                                                          |
| Media routing, AirPlay, Cast, receivers, BT audio, capture, sync, calibration, intercom | `media.*`                                                                                           |
| Servers telemetry, terminal, logs, repairs, updates                                     | `system.telemetry`, `system.terminal`, `system.diagnostics`, `system.repairs`, `system.updates`     |
| Cluster, backups                                                                        | `hub.cluster`, `hub.cluster.coordinator`, `hub.cluster.storageProvider`, `hub.backup`               |
| Client pairing and approval prompts                                                     | `security.clientPairing`, `security.pqPairing`                                                      |
| Live updates                                                                            | `hub.live`                                                                                          |

## Server enforcement (§50.2)

`ServesCapability(...)` (apps/hub/src/capabilities/guard.ts) declares what a controller or handler
serves and runs `CapabilityGuard` after `AuthGuard`. Anonymous callers still get 401; an
authenticated request for a capability this Hub cannot serve gets `409 capability_unavailable`
with `missing`, the manifest `revision` and `delegateTo` when exactly one cluster Hub serves it.
Status reads stay ungated where they only report state (for example `GET /api/media/bluetooth`).

## Camera admission (§51)

Nano and Mini never own camera workloads. One source,
`packages/core/src/capabilities/camera.ts`, lists the protocol facts that identify a camera:
Matter device types `0x0140`–`0x0145` and clusters `0x0550`–`0x0553`, `0x0555` (checked against
connectedhomeip in esp_matter 1.6.1), HomeKit categories 17/18, HAP services `110`/`204`/`21A`,
the `_rtsp._tcp` / `_axis-video._tcp` service types and the `camera` entity platform. Names are
never evidence; a doorbell (`0x0148`) or chime is not a camera.

- `packages/native/tools/camera.ts` generates `haus/camera_ids.h` and `haus/camera_vectors.h`;
  `packages/native/include/haus/camera.hpp` is the C++23 classifier (C ABI `haus/camera.h`). The
  TS and C++ classifiers run the same vectors (`packages/core/test/capabilities/camera-vectors.json`);
  the native unit proves them at compile time.
- Firmware: the admission gate (`haus/runtime/admission.hpp`, included by
  `firmware/nano/components/admission.h`) refuses camera evidence for every embedded design mask
  before a device enters the registry (`haus_local_registry_admit`) and at discovery
  (`haus_advert_admissible`). nano-main records the design mask at boot; it has no device-add
  path yet, so the gate is host-verified and build-verified, not exercised on hardware.
- Hub: `CameraAdmissionService` installs the policy on the discovery registry. A Hub that cannot
  serve `camera.live` (for example `HAUS_HUB_MEDIA=0`) marks the candidate refused, keeps the
  refusal when the device re-advertises different metadata, never hands it to the Kitsune Python
  worker, and answers flows or commissioning sessions for it with `409
camera_workload_unsupported` plus `delegateTo` when one cluster Hub serves cameras.
- Not covered yet: setup-code HomeKit/Matter commissioning on a non-media OS Hub inspects the
  device only through discovery evidence; post-pairing service inspection lands with §14.
