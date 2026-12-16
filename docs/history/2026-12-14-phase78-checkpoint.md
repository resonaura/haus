# Phase 78 implementation checkpoint

Persistent recovery record for Phase 78 (unified native Hub). Update after each significant
step. Final report will be `docs/history/2026-12-14-phase78-unified-native-hub.md`.

- **Branch:** `main` (owner instruction: merge into main and work there). Started from `45fd98a8`;
  the early `phase78` work is merged. Every slice below is committed and pushed to `main`.
- **Owner instructions in force:** implement first, commit and push regularly (no force push,
  no history rewrite, no releases, no production deploy); no flashing, eFuse, production keys,
  live Hub restarts or live database migrations; Pi access read-only.

## Baseline (rev `45fd98a8`, before any Phase 78 edit)

| Check                     | Result                                                                   |
| ------------------------- | ------------------------------------------------------------------------ |
| `pnpm lint`               | PASS                                                                     |
| `pnpm rules:check`        | PASS                                                                     |
| `pnpm architecture:check` | PASS                                                                     |
| `pnpm format:check`       | PASS                                                                     |
| `pnpm typecheck`          | PASS                                                                     |
| `pnpm test`               | **FAIL** — 52/726 files, 60/3231 tests failed (3096 passed, 135 skipped) |

BASELINE_FAILURE root causes:

1. `HausGoveeService` constructor parameter typed by an interface → decorator metadata `Object`
   → Nest could not resolve it → every full-app composition test failed (dominant cause).
2. `packages/ha/test/catalog.test.ts` expectations predated commit `83926592`'s deliberate
   reclassification (native 9→15, kitsuneHacs 7→6, catalogOnly 1281→1276).
3. `apps/hub/test/.../monitoring.test.ts` needed a rebuilt Hub `dist`.
4. Intermittent temp-directory `ENOTEMPTY` races and `fetch failed` (to re-measure in the
   final full run).

Fixes: `HAUS_GOVEE_OPTIONS` injection token with `@Optional()`; catalog expectations aligned
with the reclassification (values measured from the built catalog). After the fixes, the 52
previously failing files re-ran: 50 PASS, then catalog 7/7 PASS and monitoring 1/1 PASS after
`pnpm --filter @haus/hub build`. The full suite has not been re-run yet.

## Slice 78.1a — canonical capability registry (§49–§50)

| Item                                                                                              | Status                                                            |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Registry, hardware limits, manifest, parser, masks, shared evaluation (`@haus/core/capabilities`) | IMPLEMENTED, UNIT_VERIFIED                                        |
| Generator `packages/native/tools/caps.ts` → `haus/caps.h`, `haus/caps.hpp`; `--check`             | IMPLEMENTED, CONTRACT_VERIFIED                                    |
| C11 + C++23 header tests with ASan/UBSan (`packages/native/tools/test.ts`)                        | HOST_VERIFIED                                                     |
| TS ↔ generated C header cross-check (`packages/core/test/capabilities/headers.test.ts`)           | CONTRACT_VERIFIED                                                 |
| Nano `haus.caps.v1` reports `capSchema` + design mask                                             | HOST_VERIFIED (fixture), BUILD_VERIFIED (`main esp32` only)       |
| Hub `GET /api/capabilities` (auth, ETag/304), identity revision, live `capabilities` topic        | IMPLEMENTED, CONTRACT_VERIFIED (full-app test)                    |
| `@RequireCapability` + `CapabilityGuard` (409 `capability_unavailable`)                           | IMPLEMENTED, UNIT_VERIFIED; not yet applied to domain controllers |
| Client consumption (host/mobile/desktop UI)                                                       | NOT_IMPLEMENTED                                                   |
| Nano/Mini on-device manifest endpoint                                                             | NOT_IMPLEMENTED (needs embedded HTTP API, 78.10)                  |

Checks run for this slice (observed):

- `pnpm exec vitest run packages/core/test/capabilities` — PASS, 3 files / 19 tests.
- `node packages/native/tools/caps.ts --check` — PASS (72 capabilities).
- `node packages/native/tools/test.ts` — PASS 2/2 (C11, C++23, ASan+UBSan, Apple clang 21).
- `cc -Wall -Wextra -Werror -std=c11 -fsanitize=address,undefined ... firmware/nano/fixtures/embedded.c` — PASS.
- `bash firmware/nano/tools/build.sh main esp32` — exit 0; `nano-main.bin` 706,320 B
  (+144 B vs Phase 77), 55% of the 0x180000 app slot free. Other targets NOT RUN.
- `pnpm --filter @haus/hub typecheck` — PASS.
- `pnpm exec vitest run test/capabilities` (apps/hub) — PASS, 2 files / 9 tests.
- Identity-adjacent Hub suites (onboarding, rooms, hybrid, migration, fastify, enroll-and-proxy,
  standalone-appliance, foundation, cluster-servers) — PASS 43/43.

## Decisions

- Registry rows are data-only and imported by Node directly for codegen (type stripping), so
  `registry.ts` and `hardware.ts` keep only type imports.
- MCU Hubs (Nano, Mini) host `control` weight only; `compute` and `media` are delegated or
  unsupported. Nano has no Bluetooth; WASM drivers need ≥4 MiB PSRAM (S3 yes, WROOM no).
- A dependant of a permanently absent capability inherits the permanent state
  (`hardware-missing`, `unsupported`, `not-compiled`); transient blockers give `unavailable`.
- The identity handshake is unauthenticated, so it carries only schema and revision.
- New architecture docs go under `docs/architecture/native/` because `docs/architecture/`
  already exceeds 25 direct files.

## Disk

- Start 9.6 GiB free; after builds/tests 3.6 GiB.
- Cleanup (reproducible Cargo intermediates in `~/kgx/target`, `CACHEDIR.TAG` present,
  git-ignored, no tracked files, no cargo process running): removed `release/{deps,build,
incremental,.fingerprint}` and `wasm32-unknown-unknown/{release,debug}/{deps,build,
incremental,.fingerprint}`; final libraries kept. Freed ≈11 GiB → 14 GiB free.

## Slice 78.2 — client/Hub route drift

Shared table `HUB_ROUTES` + `hubRoutePath` in `@haus/core/hub` (`packages/core/src/hub/routes.ts`);
`apps/hub/test/api/routes.test.ts` asserts every entry is registered on the composed Hub
(CONTRACT_VERIFIED) and that the old mobile `/apply` path is not.

| Drift                                                                                        | Fix                                                                                        | Status                         |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------ |
| Mobile scene activation posted `/api/scenes/:id/apply` (404)                                 | Uses `HUB_ROUTES.sceneActivate` (`/activate`)                                              | IMPLEMENTED, CONTRACT_VERIFIED |
| Mobile preference PATCH sent `revision` and local-only keys (400 in Hub and HA helper modes) | `baseRevision` + `sharedPreferencePatch(patch, next)`                                      | IMPLEMENTED, UNIT_VERIFIED     |
| Host forwarded POST credential writes with no Hub route                                      | Removed; forwards the routes the Hub serves (system network, Wi-Fi delete, Thread resolve) | IMPLEMENTED, UNIT_VERIFIED     |
| Web camera history called `GET /api/availability` (404 on Hub)                               | Hub serves `/api/availability` (same answer the desktop host gives for a Hub)              | IMPLEMENTED, CONTRACT_VERIFIED |
| Media receiver rename via host fell through to `{}`                                          | `forwardHubManagement` forwards `PATCH cluster/nodes/:id` (name/enabled only)              | IMPLEMENTED, typecheck only    |
| Desktop→Hub camera spotlight rejected by the service allowlist                               | Dedicated spotlight validator mirroring `CameraSpotlightDto`                               | IMPLEMENTED, UNIT_VERIFIED     |
| `HttpHubTransport` `POST /api/rpc`                                                           | Used only by tests; left as is                                                             | NOT_IMPLEMENTED (no consumer)  |

Not verified: mobile flows on a device or simulator; desktop media rename end to end.

Checks (observed): `pnpm typecheck` PASS; `pnpm lint` PASS; `pnpm rules:check` PASS;
`pnpm architecture:check` PASS; `pnpm format:check` PASS; mobile lint/typecheck PASS;
core hub tests 7 files / 19 PASS; host commissioning/connection/helper + core hub 9 files / 46
PASS; Hub api/capabilities/foundation/cluster-servers 11 files / 48 PASS; mobile 6 files / 26 PASS.

## Slices committed on main after 78.2

| Commit     | Slice                                                                                                                                            | Status                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `95d5bc5d` | §55.4 firmware CI: `firmware.yml` (Matter profiles, sandbox modes × chips, ESPHome), `coverage.ts` fails on uncovered items                      | IMPLEMENTED; coverage 42/42 locally; CI runs not yet observed                                              |
| `6e3ff610` | §25 sync contract `@haus/core/sync` (cursors, pages, resync reasons, history gaps, acks, idempotent replica)                                     | IMPLEMENTED, UNIT_VERIFIED (11 tests); Hub endpoints not yet built                                         |
| `0907de97` | §10.2 Kitsune lifecycle from the live audit: lazy worker, queued passive discovery, idle stop, orphan-worker race fix                            | IMPLEMENTED, UNIT_VERIFIED; live effect NOT VERIFIED (no deploy authority)                                 |
| `f5393615` | §50.2 `ServesCapability` on 21 domain controllers, auth before capability, typed 409                                                             | IMPLEMENTED, CONTRACT_VERIFIED (full-app test); 176 Hub files PASS                                         |
| `102d56ae` | §51 camera admission: shared TS/C classifier + vectors, Nano registry gate, Hub discovery policy, typed 409                                      | HOST_VERIFIED (ASan/UBSan), BUILD_VERIFIED (`main esp32`), CONTRACT_VERIFIED                               |
| `ef483435` | §9 domain cycles removed: ports owned by the consumer, `platform/`, NVR replication in `events/`, §9.2 schemas in `storage/`                     | ARCHITECTURE_VERIFIED (`domains.test.ts`, no SCC); 308 Hub files PASS                                      |
| `8427941a` | §9.1 runtime profiles `HAUS_HUB_PROFILE` (core, smart-home, kitsune, media, nvr, ai, cluster, full); commissioning without Kitsune               | CONTRACT_VERIFIED (`profiles.test.ts` boots 4 profiles)                                                    |
| `8cf171e1` | §25 Hub sync origin: trigger-journaled `config` stream, `state` stream, epochs, `/api/sync/*`, live heads                                        | CONTRACT_VERIFIED on SQLite and a disposable PostgreSQL 17 (journal 7, HTTP 3)                             |
| `576fa54c` | §26.1 Mobile on live sync deltas: `SyncEngine` replicas, live socket in the foreground, polling only while it is down                            | UNIT_VERIFIED (fake Hub + socket); NOT VERIFIED on a device                                                |
| `c12def69` | §27 Desktop/Web: heads probe, state deltas, registry refresh on config change, REST fallback                                                     | UNIT_VERIFIED (fake Hub, 3 tests); host/web/desktop 299 tests PASS                                         |
| `d7fac79d` | CI fixes: rules check (docs split, 489-line controller), nano-dev generated include path, legacy Windows `HAUS_YY_THUNKS_DIR`                    | rules check PASS locally; CI re-run below                                                                  |
| `b5a12604` | §55.1–§55.3 portability check on six hosts, `esp-emu` pinned per host with SHA-256, Windows Python layout, OpenSSL 4 fixture                     | HOST_VERIFIED (macOS); negative cases on a throwaway repo; six-host CI pending                             |
| `8a3dddf2` | nano-dev: trust the container checkout (`safe.directory`) for firmware builds                                                                    | CI fix; observed in the next run                                                                           |
| `0e9ad689` | §5.1 C++23 toolchain probe (`probe.ts --require`) in nano-dev; matrix in `native/toolchains.md`                                                  | HOST_VERIFIED (Apple clang 21, ESP GCC 14.2 × 6 targets)                                                   |
| `10204c3e` | §5.2–§5.4 network scheduler in C++23 (`packages/native`), C ABI kept, host profile, C11 oracle differential test                                 | DIFFERENTIAL_VERIFIED (3 capacity sets, ASan/UBSan), BUILD_VERIFIED `main-esp32`                           |
| `e5578536` | §5.2 Wi-Fi recovery in C++23 with host profile; outage seeds and a directed boundary script vs the C11 oracle; UBSan made fatal                  | DIFFERENTIAL_VERIFIED (8 mutations caught), BUILD_VERIFIED `main-esp32`/`-s3`/`-p4`                        |
| `ca65f9d6` | §5.2/§7.2 state cache and delta codec in C++23: bounded reader/writer, `std::expected` errors, atomic encode (fixes lost dirty bits on overflow) | DIFFERENTIAL_VERIFIED (2 layouts, golden vectors, truncation/bit-flip sweep), BUILD_VERIFIED 3 main images |
| `a7bb19c7` | §5.2 clock in C++23 (constexpr calendar/DST proofs); one native archive (`tools/lib.ts`) for fixtures, IDF images glob the units                 | DIFFERENTIAL_VERIFIED (8 mutations caught), BUILD_VERIFIED `main-esp32` (+272 B)                           |
| `8a5cee15` | CI: LTTB latency judged on warm runs (Intel macOS runner failed one cold 194 ms timing)                                                          | Test PASS locally; next CI run                                                                             |
| `95c99da0` | §5.2 rule engine and diagnostics ring in C++23, host profile, re-entrant differential vs the C11 engine                                          | DIFFERENTIAL_VERIFIED (2 layouts), BUILD_VERIFIED `main-esp32` (−176 B), all host fixtures PASS            |
| `457771cf` | Queued mode keeps arrival order; a refused trigger no longer stalls the queue                                                                    | Regression tests (C engine fails them), 29/32 mutations (3 unreachable), host fixtures PASS                |
| `6fbd5996` | CI fixes: LTTB test type (TS4104), GCC range-loop warning                                                                                        | Root `tsc` and ESP GCC syntax check reproduce and pass                                                     |
| `2b201e08` | §5.2 bounded resources in C++23, host profile                                                                                                    | DIFFERENTIAL_VERIFIED (32/32 mutations), BUILD_VERIFIED 3 main images, budgets PASS                        |
| `39d7fbac` | §5.2 network policy and local protocols in C++23                                                                                                 | DIFFERENTIAL_VERIFIED (39/40 mutations, 1 equivalent)                                                      |
| `f34ef748` | ESP32 layout fix through `haus/target.h`, CI layout check                                                                                        | Layouts agree in 3 images, budgets PASS                                                                    |
| `083ff0e2` | GCC mixed enum conditional warning in the protocols test                                                                                         | ESP GCC syntax check PASS                                                                                  |
| `431ceb15` | §5.2 SHA-256/HMAC/HKDF and HBus v2 in C++23; two HBus bugs fixed                                                                                 | DIFFERENTIAL_VERIFIED (51/52 mutations, 1 equivalent), fixtures PASS                                       |
| `8f04769d` | §5.2 snapshot store in C++23; read-error zeroization                                                                                             | DIFFERENTIAL_VERIFIED (42/42 mutations), fixtures PASS                                                     |
| `07321bfe` | §5.2 capability descriptor and runtime metrics in C++23                                                                                          | DIFFERENTIAL_VERIFIED (39/42 mutations, 3 equivalent), fixtures PASS                                       |
| `9c8a0585` | CI: capability checks constant under GCC 13 (nano-dev host compiler)                                                                             | CI_FIX (host GCC 15, ESP GCC 14 PASS; GCC 13 via CI)                                                       |
| `c3869130` | §5.2 camera classifier and admission gate in C++23                                                                                               | DIFFERENTIAL_VERIFIED (32/36 mutations, 4 equivalent), fixtures PASS                                       |
| `7529579c` | §5.2 health frames in C++23; schema moved to packages/native                                                                                     | DIFFERENTIAL_VERIFIED (18/18 mutations), fixtures PASS                                                     |
| `185fd032` | CI: camera classifier free of libstdc++ calls (C-driver links)                                                                                   | CI_FIX (34/38 mutations, 4 equivalent)                                                                     |
| `aaff98af` | §5.2 mDNS / DNS-SD in C++23 with a host profile; two parser fixes                                                                                | DIFFERENTIAL_VERIFIED (35/38 mutations, 3 equivalent), fixtures PASS                                       |
| `e3d864ed` | §5.2/§6.1 HTTP client, WLED and Shelly in C++23; network I/O platform interface with a POSIX adapter; two fixes                                  | DIFFERENTIAL_VERIFIED over loopback sockets (39/44 mutations, 5 equivalent), fixtures PASS                 |
| `fde54f5b` | §5.2 MQTT client in C++23 with a host session; held messages, oversize packets skipped, protocol violations end the connection                   | DIFFERENTIAL_VERIFIED over TLS and plain sockets (55/55 mutations), fixtures PASS                          |
| `ed63c8a6` | §5.2 Kitsune Lite haus.driver.v1 runtime in C++23 over views; four fixes                                                                         | DIFFERENTIAL_VERIFIED over loopback HTTP, fixtures PASS                                                    |
| `186e282d` | CI: retry apt index downloads in the firmware containers (mirror sync failure)                                                                   | CONFIG_VERIFIED (loop simulated under sh and bash)                                                         |
| `e0b3e586` | §5.2 Govee and regional LAN drivers in C++23; UDP platform interface; four fixes                                                                 | DIFFERENTIAL_VERIFIED over loopback UDP/TCP/HTTP, 88/92 mutations                                          |
| `97c1cd70` | §7.2 audit of first-party cryptography; seven findings open for the HAP slice                                                                    | AUDITED from sources and generated code; timing NOT_VERIFIED (HIL)                                         |
| `b5aaa947` | §5.2 Tuya LAN 3.3/3.4 in C++23; §6.1 AES interface with OpenSSL and mbedTLS adapters; four fixes                                                 | DIFFERENTIAL_VERIFIED over loopback TCP, 79/84 mutations; adapters vs FIPS-197/SP 800-38A and each other   |
| `67540c0d` | CI: vision worker objects no longer tracked (stale Mach-O objects broke the Linux build)                                                         | CI_FIX (clean make PASS locally; CI `check` PASS)                                                          |
| `45f012a0` | Stage A WIP remote backup on `wip/phase78-hap-checkpoint` preserving interrupted pairing + HAP-IP migration (66 files)                           | REMOTE_BACKUP_VERIFIED (`origin/wip/phase78-hap-checkpoint`)                                               |
| `f439bae6` | Stage B: completed §5.2/§6.1/§7.2 HomeKit pairing crypto + HAP-IP C++23 controller (`src/hap/hap.cpp`, bounded `slice`, `wait_readable`, callers) | DIFFERENTIAL_VERIFIED (`crypto`, `pairing`, `hap` ASan+UBSan PASS), `hap_matter_e2e` PASS, `main-esp32` BUILD_VERIFIED (795,456 B, .bss 41,160 B, timing PASS) |
| `3a7f9de8` | Stages C–E: embedded domain store (`src/domain`), compact history journal (`src/journal`), SoftAP/NO-BT auth & sessions (`src/auth`), autonomous `haus_hub_t` (`src/hub`), unified `HUB_ROUTES` API + `/api/live` WS (`src/api`), `nano-main` production wiring + mDNS + `domain`/`journal` partitions | HOST_VERIFIED (`domain`, `hub` 12/12 vertical slice ASan+UBSan PASS), BUILD_VERIFIED (`main-esp32`: 889,936 B, 43% OTA free, static DRAM 34,252 B, .bss 17,336 B [-23.8 KB], 0 BT symbols, timing PASS) |
| `bb9c2d5c` | Stage F: production `esp_matter@1.6.1` adapter (`nano-main/matter.cpp`, `HAUS_ENABLE_MATTER=1`), commissioning API (`/api/commissioning/{matter,hap}`, `/api/integrations/mqtt`), ESPHome Native API + FoxyIR (`src/esphome`, Noise_NNpsk0 + Protobuf), removed zero-key Tuya fallback in `combined_main.cpp` | HOST_VERIFIED (`esphome`, `protocols` 464,352 ops, `hub` 3/3 ASan+UBSan PASS); `HAUS_ENABLE_MATTER=1` ESP-IDF build queued for Stage L |
| `84f1dbf4` | Stage G: Node-API v8 C++23 bindings (`packages/native/bindings/node/` — host StateCache, NetworkScheduler, RecoveryFSM, CameraClassifier, mDNS, non-blocking libuv async HTTP probe) + NestJS `NativeCoreBridge` wired into `StandaloneHomeService`/`HomeNetworkRuntime` | HOST_VERIFIED (`native.test.ts`: ABI v1, 300-device scheduler, 17 async ticks, 100k delta batch 16.42 ms; `apps/hub/test/platform/native-core.test.ts` PASS) |
| `49c43f95` | Stage H: native heterogeneous cluster engine (`src/cluster` — capability placement, monotonic persisted epochs/fencing, split-brain-safe failover, hysteresis storage selection, `/api/cluster/nodes` wired in `haus_hub_t`) + Full Hub `history` sync stream, `POST /api/sync/ack`, corrupted watermark recovery | HOST_VERIFIED (`cluster`, `hub` ASan+UBSan PASS), CONTRACT_VERIFIED (`apps/hub/test/sync/` 3 files / 9 tests PASS) |
| `b3426138` | Stage I: `HubCapabilitiesService` cluster peer delegation, `CapabilityGuard` fail-closed (503) in production, shared `CapabilityNegotiator` (ETag/304 + cache), `KvSyncReplicaStore`, `CloudSyncReferenceService`, wired into Mobile (`hub-feed.ts` + `runBackgroundSync`) and Desktop/Web (`hub-sync.ts`) | UNIT_VERIFIED (`core` capabilities+sync 3/3, `host` hub-sync 3/3, `hub` delegation+guard 2/2 PASS) |
| `4ac0ba0e` | Stage J: Hybrid Post-Quantum pairing (`apps/hub/src/auth/pq-pairing.ts`: X25519+ML-KEM-768 + Ed25519+ML-DSA-65 via OpenSSL 3.5.9), native Ed25519+SHA-256 streaming OTA verifier (`src/ota`), GitHub Releases signed OTA catalog (`ota-catalog.ts`), client-assisted scoped jobs (`assisted-jobs.ts`) | HOST_VERIFIED (`ota` ASan+UBSan PASS), UNIT_VERIFIED (`pq-pairing.test.ts` 1/1, `assisted-jobs.test.ts` 2/2 PASS); MCU PQ explicitly documented as `classical-only` pending ESP-IDF FIPS 203/204 |
| _next_     | Stage K: continuous CVE/supply-chain CI (`.github/dependabot.yml`, `.github/workflows/security.yml`), ARM64 apt-retry & `@haus/native` Docker/CI fixes (`nvr.yml`, `Dockerfile`, `firmware.yml`, `coverage.ts` 84/84), Fair HAUS vs HA Benchmark Framework + Virtual Device Lab (`benchmarks/`) | HOST_VERIFIED (`virtual-lab.test.ts`: 25 devs, p50 0.53 ms, p95 1.76 ms, 12.4M delta ops/s, treeRSS 104 MiB), `coverage.ts` 84/84 PASS |

Live audit (read-only, `docs/history/2026-12-14-phase78-live-audit.md`): the busy "MainThread" is
the Hub itself (≈770 MB RSS); two identical idle Kitsune Python workers held ≈408 MB PSS — the
root cause of the second one is the restart race fixed in `0907de97`.

Parallel subagents: four worktree agents were started once and all stopped on the usage limit
before committing anything; one locked worktree `.claude/worktrees/agent-ae14bcf342d0755e6`
(no changes) is left in place because deleting branches is not authorised. Work continues
sequentially on `main` (8 GiB RAM, usage limits).

## Next actions

1. Stage F — Real `esp_matter@1.6.1` integration in production Nano/Mini runtime, HomeKit persistent pairings, MQTT lifecycle, registry-driven native drivers (removing hardcoded zero Tuya key), ESPHome Native API, FoxyIR.
2. Stage G — Node-API bindings (`packages/native/bindings/node/`) and NestJS Full Hub native consumption (scheduler, state cache, automation, recovery, command coalescing, protocols).
3. Stage H — Embedded heterogeneous cluster participation (membership, leases, fencing, placement, transfer) + distributed history stream & `/api/sync/ack` storage delegation.
4. Stage I — Capability-aware Mobile/Desktop/Web clients (`HubCapabilitiesService` cluster delegation + `CapabilityGuard` fail-closed fix) + persistent client replicas & background sync.
5. Stage J & K — Hybrid PQ pairing (X25519 + ML-KEM-768 + ML-DSA), signed OTA distribution catalog, client-assisted scoped jobs, continuous CVE/supply-chain CI, NVR ARM64/CI fixes, fair HAUS vs HA benchmark framework & Virtual Device Lab.
6. Stage L — Comprehensive final verification (`pnpm check`, native tests, firmware matrix, budgets, emulators, chaos/soak, final report `docs/history/2026-12-14-phase78-unified-native-hub.md`).

Open blockers / owner decisions preserved:
- `main-esp32` production binary budget: wiring real SoftAP/STA provisioning, `esp_http_server` + WebSocket, domain store, journal, auth, hub runtime, API router, and mDNS moved `main-esp32` from 795,456 B (skeleton) to 889,936 B (43% of 1.5 MiB OTA slot still free; static DRAM dropped 23.8 KB to 34,252 B and `.bss` dropped 23.8 KB to 17,336 B). Proposed budget update to 950,000 B (minOtaHeadroomPct 38%) documented pending owner approval; `budgets.json` untouched.
- `main-esp32p4` / `main-c6-esp32p4`: libsodium (+69 KB) pushed the binary to 668,784 B (+8,784 B over the 660,000 B CI budget, while 89% of the 6 MiB OTA slot remains free); budget untouched pending owner decision.
- KazumiGX external pin: macOS GPUIX screenshot check requires a `test-support` build of `@kgx/native` and legacy Linux host shader path fixes live in newer KGX commits outside HAUS scope.
