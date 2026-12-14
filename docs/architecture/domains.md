# Hub domains and ports (Phase 78 §9)

`apps/hub/src` is split into domains, one per top-level directory. Their runtime import graph is
acyclic: `apps/hub/test/runtime/domains.test.ts` builds it from the sources and fails on any
strongly connected component, and on any domain other than the process layers importing the
composition root. Type-only imports are erased and not counted.

Cycles are not hidden behind additional `@Global()`, `forwardRef()` or `@Optional()`. A domain that
needs something from a domain above it declares a **port**: a token plus a narrow interface in its
own `ports.ts`. The implementing domain binds it with `useExisting`, so both names resolve to one
instance. `apps/hub/test/providers/ports.test.ts` boots the executable composition and proves every
port is bound to the implementing instance, because consumers inject ports optionally and a missing
binding would otherwise silently disable persistence or recording.

## Layers

| Layer          | Domains                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------ |
| Process        | `main.ts` (entry), `runtime/` (bootstrap, NVR process), `cli/`                                   |
| Composition    | `app.module.ts`, `nest.ts`, `manifest/` (capability manifest, probes, endpoint)                  |
| Recording      | `events/` (recording runtime, archives, NVR replication), `stream/`, `nvr/`                      |
| Features       | `camera/`, `media/`, `commissioning/`, `kitsune/`, `ha/` (HA appliance adapter)                  |
| Protocols      | `homekit/`, `matter/`, `mqtt/`, `providers/`                                                     |
| Core           | `home/`, `preferences/`, `cluster/`, `servers/`, `backup/`, `status/`, `stats/`, ...             |
| Platform       | `platform/` (data directory token, master key, at-rest cipher, logger, options, mDNS)            |
| Contracts/data | `capabilities/` (guard and tokens), `storage/` (catalog, entities, migrations), `auth/`, `http/` |

Arrows point downwards only. `platform/` and `capabilities/` import no other domain.

## Ports

| Port (owner)                                                           | Bound by                           | Replaces                                  |
| ---------------------------------------------------------------------- | ---------------------------------- | ----------------------------------------- |
| `CAMERA_SETTINGS_STORE` (camera)                                       | `RecordingModule`                  | camera → `RecordingStore` class injection |
| `CAMERA_RECORDER`, `CAMERA_RECORDING_SYNC`, `CAMERA_HOMEKIT` (camera)  | `RecordingRuntimeModule`           | camera → events/homekit classes           |
| `RECORDING_BACKUPS`, `RECORDING_SESSIONS`, `RECORDING_CONFIG` (camera) | `RecordingRuntimeModule`           | tokens previously owned by events         |
| `NATIVE_CAMERA_SOURCES` (providers)                                    | `CamerasModule`                    | providers → camera module import          |
| `NATIVE_ENTITIES`, `NATIVE_MIGRATION` (providers)                      | `HaCamerasModule`                  | providers → ha tokens                     |
| `RECORDING_CLUSTER`, `CLUSTER_PEER_TERMINAL` (cluster)                 | recording runtime, `ServersModule` | cluster → events, cluster → servers       |

`ProvidersModule.forRoot(service, { imports, controllers })` receives the module that binds the
native provider graph and the camera-specific provider routes from the composition root, so the
generic provider domain never imports the camera domain.

## Moves that removed the original SCCs

| SCC (§9)                | Resolution                                                                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Storage ↔ Cluster       | Master key and `HUB_DATA_DIRECTORY` moved to `platform/`                                                                   |
| Storage ↔ Events        | Recording and activity entities/migrations moved to `storage/events/`, `storage/activity/` (§9.2)                          |
| Camera ↔ Events         | Camera-owned ports for settings, recorder and recording sync                                                               |
| Camera ↔ HomeKit        | `HomeKitCameras` (camera publication) moved to `camera/homekit.ts`; `CAMERA_HOMEKIT` port                                  |
| Providers ↔ Camera      | Native identities moved to `providers/`; reconnect route moved to `camera/`; root wiring                                   |
| Providers ↔ HA          | Native entity tokens owned by providers                                                                                    |
| Cluster ↔ Commissioning | At-rest credential cipher moved to `platform/cipher.ts`                                                                    |
| Cluster ↔ Servers       | `CLUSTER_PEER_TERMINAL` port                                                                                               |
| Cluster ↔ Events        | NVR replication engine (`Cluster`, replication, playback) moved to `events/replication/` (§9.1 generic vs NVR replication) |

The capability probe table imports every domain's tokens, so it moved with the manifest service to
`manifest/`, which only the composition root imports. Leaf helpers that domains reached through
`runtime/` (logger, Hub options, WSL probe, mDNS) moved to `platform/`; the local camera node
resolver moved to `camera/sessions/local.ts`.

Persistent names are unchanged: TypeORM entity names, table names, migration class names and
timestamps, DI token strings and HTTP routes are the same, so existing catalogs open in place.

## Runtime profiles (§9.1)

`HAUS_HUB_PROFILE` (or `createNestApp({ profile })`) selects which feature domains the
composition root mounts. It takes a comma- or plus-separated list of profile and feature names;
unknown names are rejected. Empty means `full`, the existing Full Hub.

| Profile      | Features                    | Mounts in addition to core                                         |
| ------------ | --------------------------- | ------------------------------------------------------------------ |
| `core`       | none                        | nothing                                                            |
| `smart-home` | smart-home                  | MQTT, Matter, HomeKit controller, commissioning, brands, providers |
| `kitsune`    | smart-home, kitsune         | the above plus Kitsune (HA/HACS compatibility)                     |
| `media`      | media                       | media (audio routing, AirPlay, calibration, uplink)                |
| `nvr`        | camera, nvr, smart-home     | cameras, streams, events, recording runtime                        |
| `ai`         | camera, nvr, ai, smart-home | the above; serves activity intelligence                            |
| `cluster`    | cluster                     | serves cluster membership and the peer API                         |
| `full`       | all                         | everything (default)                                               |

Core always mounts auth, capabilities, storage, stats, home, preferences, live, status, servers,
backups and the local cluster coordination (leases, sync state), which other domains inject.
A feature left out never initializes its runtime: no recorder, camera sessions or media
directory without `nvr`, no Python bridge without `kitsune`. Its capabilities are reported
`not-compiled` with reason `profile`, and the capability guard refuses its routes even where a
module stays mounted for another feature (the cluster API with local coordination, AI routes
inside the events module).

Current couplings, recorded as limitations rather than hidden:

- `camera` and `nvr` imply each other: live sessions, snapshots, talkback and warm streams run on
  the recording runtime.
- `camera` requires `smart-home`: camera discovery requires device discovery, and the LAN scanner
  lives in commissioning.

`apps/hub/test/runtime/profiles.test.ts` boots the core, smart-home, media and nvr profiles.
