# Phase 78 — Unified Native Hub Final Verification Report

Date: 2026-12-16
Branch: `main` (pushed to `origin/main`)
Scope: Full implementation and verification of Phase 78 (stages 78.0–78.14, addendum §48–§59, and Phase 78 Continuation Stages A–L).

## 1. Revisions & Preservation

| Milestone                          | Revision                                            | Notes                                                                           |
| ---------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------- |
| Phase 77 baseline                  | `45fd98a8f6c24c87461b6faf4c10455594e11c53`          | Pre-Phase-78 baseline                                                           |
| Second independent audit           | `67540c0d1419e32f8915e1894fa34b89c7d597d8`          | Prior agent's last committed revision                                           |
| Stage A remote WIP backup          | `45f012a0` (`origin/wip/phase78-hap-checkpoint`)    | Preserved all 66 uncommitted pairing/HAP files                                  |
| Stage B — Pairing & HAP-IP         | `f439bae6`                                          | Completed `src/hap/hap.cpp`, bounded `slice`, caller migrations                 |
| Stages C–E — Autonomous Nano       | `3a7f9de8`                                          | Domain store, journal, SoftAP auth, `haus_hub_t`, unified API, `nano-main`      |
| Stage F — Matter & ESPHome         | `bb9c2d5c`                                          | `esp_matter@1.6.1` adapter, ESPHome/FoxyIR, commissioning routes                |
| Stage G — Node-API & Full Hub      | `84f1dbf4`                                          | Node-API v8 addon + NestJS `NativeCoreBridge`                                   |
| Stage H — Cluster & History Sync   | `49c43f95`                                          | Native cluster engine + Hub `history` stream & `/api/sync/ack`                  |
| Stage I — Capabilities & Clients   | `b3426138`                                          | Cluster delegation, fail-closed guard, persistent Mobile/Desktop sync           |
| Stage J — PQ, OTA & Assisted Jobs  | `4ac0ba0e`                                          | Hybrid ML-KEM-768/ML-DSA-65 pairing, native OTA verifier, GitHub catalog        |
| Stage K — Security CI & Benchmarks | `09e4f4c4`                                          | Dependabot/CVE/SBOM CI, ARM64 fixes, Fair Benchmark Virtual Device Lab          |
| Stage L — Verification & Fixes     | Final commit on `main` (pushed without `[skip ci]`) | Static/native/QEMU/Vitest verification, stack & newlib-nano fixes, final report |

All remote pushes were incremental fast-forwards on `main` (and `wip/phase78-hap-checkpoint`). No history rewrite, force push, release publication, live Hub deploy, board flashing, or eFuse write occurred.

## 2. Requirements Coverage & Honest Verification Status

| Requirement                                                              | Status                                                                  | Primary Evidence                                                                                    |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Shared C++23 Native Core (32 units + 3 platform adapters)                | `DIFFERENTIAL_VERIFIED`, `HOST_VERIFIED`, `BUILD_VERIFIED`              | `packages/native/src/*`, 42/42 ASan+UBSan suites, 12/12 C11 fixtures                                |
| Node-API v8 bindings & Full Hub consumption                              | `HOST_VERIFIED`, `UNIT_VERIFIED`                                        | `packages/native/bindings/node/`, `apps/hub/src/platform/native.ts`, `home-wiring.ts`               |
| Embedded persistent domain store & bounded history journal               | `HOST_VERIFIED`, `MCU_EMULATION_VERIFIED`                               | `src/domain`, `src/journal`, `partitions/*.csv`, QEMU cold→warm boot persistence                    |
| Autonomous Nano runtime, SoftAP (NO-BT), local HTTP/WS API               | `HOST_VERIFIED`, `BUILD_VERIFIED`, `MCU_EMULATION_VERIFIED`             | `src/auth`, `src/hub`, `src/api`, `targets/nano-main/{main.c,server.h,mdns.h}`                      |
| End-to-end Nano vertical slice (Shelly Gen2 + WLED + reboot + outage)    | `HOST_VERIFIED`                                                         | `packages/native/tests/hub/vertical.cpp` (12/12 loopback checks under ASan+UBSan)                   |
| Production Matter (`esp_matter@1.6.1`, NO-BT on-network)                 | `IMPLEMENTED`, `BUILD_VERIFIED` (adapter compiled), `HIL_REQUIRED` (RF) | `firmware/nano/targets/nano-main/matter.{h,cpp}`, `handlers.hpp`                                    |
| HomeKit HAP-IP persistent pairings & ESPHome/FoxyIR Native API           | `DIFFERENTIAL_VERIFIED`, `HOST_VERIFIED`, `BUILD_VERIFIED`              | `src/hap`, `src/esphome` (plaintext + Noise_NNpsk0), `src/hub`                                      |
| Dynamic capability registry, cluster delegation, fail-closed guard       | `CONTRACT_VERIFIED`, `UNIT_VERIFIED`                                    | `packages/core/src/capabilities/client.ts`, `apps/hub/src/{manifest/service,capabilities/guard}.ts` |
| Heterogeneous clustering (Nano/Mini/Air/DIY, fencing, split-brain)       | `HOST_VERIFIED`, `UNIT_VERIFIED`                                        | `src/cluster/cluster.cpp`, `/api/cluster/nodes`, `apps/hub/test/cluster/`                           |
| Durable distributed history stream, `/api/sync/ack`, hysteresis          | `CONTRACT_VERIFIED`, `UNIT_VERIFIED`                                    | `apps/hub/src/sync/history.ts`, `sync.controller.ts`, `apps/hub/test/sync/`                         |
| Persistent Mobile & Desktop/Web replicas + opportunistic background sync | `UNIT_VERIFIED` (device background scheduling `HIL_REQUIRED`)           | `packages/core/src/sync/{store,cloud-reference}.ts`, `hub-feed.ts`, `hub-sync.ts`                   |
| Hybrid post-quantum pairing (X25519+ML-KEM-768, Ed25519+ML-DSA-65)       | `UNIT_VERIFIED` (Full Hub), `CLASSICAL_ONLY` (MCU)                      | `apps/hub/src/auth/pq-pairing.ts` (OpenSSL 3.5.9 FIPS 203/204)                                      |
| Signed native OTA verifier & GitHub Releases catalog                     | `HOST_VERIFIED`, `UNIT_VERIFIED`                                        | `src/ota/ota.cpp`, `packages/core/src/protocol/ota-catalog.ts`                                      |
| Client-assisted scoped jobs                                              | `UNIT_VERIFIED`                                                         | `packages/core/src/hub/assisted-jobs.ts`                                                            |
| Continuous CVE/supply-chain CI & firmware CI matrix                      | `IMPLEMENTED`, `CONTRACT_VERIFIED`                                      | `.github/dependabot.yml`, `security.yml`, `firmware.yml`, `nvr.yml`, `coverage.ts` (84/84)          |
| Fair HAUS vs Home Assistant Virtual Device Lab                           | `HOST_VERIFIED` (HA comparison `NOT_MEASURED` without isolated HA)      | `benchmarks/{virtual-lab,fair-bench,virtual-lab.test}.ts`                                           |
| Physical RF, Wi-Fi roaming, board power-cut & 24–168 h soak              | `HIL_REQUIRED`                                                          | No physical boards flashed; live Pi untouched                                                       |

## 3. Native Core Migration Map

`packages/native` ships **32 C++23 C-ABI units** and **3 platform adapters** (`platform/{openssl,mbedtls,posix}/{crypto,entropy,net}.cpp`), compiled into one pure-C-linkable static archive (`libhaus-native.a`, zero `libstdc++`/`__cxa_*` symbols) and directly into ESP-IDF `nano-main`:

- **Core & Scheduling**: `clock`, `scheduler`, `recovery`, `state`, `pool`, `diag`, `runtime`, `health`, `camera`, `admission`.
- **Automation & Rules**: `automation` (with arrival-order queued fix), `rules`.
- **Persistence & Security**: `sha256`, `hbus`, `snapshot`, `domain` (log-structured AEAD+HMAC NOR store with `ScratchBuf` off-stack buffers), `journal` (44-byte CRC-32 ring), `auth` (CSPRNG UUID/Ed25519/PoP, SoftAP, hashed sessions), `pairing` (SRP-6a + X25519 + Ed25519 over OpenSSL / mbedTLS+libsodium), `ota` (Ed25519 + streaming SHA-256).
- **Networking & Drivers**: `policy`, `protocols`, `mdns`, `http` (WLED/Shelly), `mqtt`, `driver` (Kitsune Lite `haus.driver.v1`), `lan` (Govee + 10 regional LAN drivers), `tuya` (LAN 3.3/3.4, no zero-key fallback), `hap` (HAP-IP controller), `esphome` (plaintext + Noise_NNpsk0 + FoxyIR).
- **Hub Runtime & Cluster**: `hub` (autonomous runtime orchestrator), `api` (`HUB_ROUTES` + `/api/live` WS envelope), `cluster` (capability placement, monotonic epochs, split-brain guard, hysteresis storage selection).
- **Retained Oracles & Firmware Adapters**: C11 differential oracles remain under `packages/native/tests/reference/`; ESP-IDF hardware glue stays in `firmware/nano/components/partition.h` and `firmware/nano/targets/nano-main/{main.c,server.h,mdns.h,matter.cpp}`. Obsolete `net/matter.c` simulation is retired from production `nano-main` and retained only in test fixture `hap_matter_e2e.c`.

## 4. Embedded Feature Matrix

| Capability / Policy                                   | Nano WROOM-32                                | Nano S3                                | Mini (P4 + C5/C6 + H2)             | Air / DIY Hub (Linux/macOS/Win)                          |
| ----------------------------------------------------- | -------------------------------------------- | -------------------------------------- | ---------------------------------- | -------------------------------------------------------- |
| Flash / RAM                                           | 4 MiB / 0 PSRAM                              | 16 MiB / 8 MiB PSRAM                   | 32 MiB / 32 MiB PSRAM              | Host storage / RAM                                       |
| Bluetooth / BLE                                       | **Strictly disabled** (`0` BT symbols)       | **Strictly disabled** (`0` BT symbols) | Enabled via C5/C6                  | Hardware-derived (no artificial locks)                   |
| Provisioning                                          | SoftAP + LAN (`NO Bluetooth`)                | SoftAP + LAN (`NO Bluetooth`)          | SoftAP / BLE                       | Local web / mDNS / pairing                               |
| Persistent Domain Store + Journal                     | `domain` 384 KiB + `journal` 256 KiB         | `domain` 512 KiB + `journal` 512 KiB   | `domain` 2 MiB + `journal` 1 MiB   | TypeORM SQLite / PostgreSQL                              |
| Local HTTP + WS API (`HUB_ROUTES`)                    | Yes (`/api/capabilities`, `/api/live`, CRUD) | Yes                                    | Yes                                | Yes (NestJS + `NativeCoreBridge`)                        |
| Native Drivers (12 LAN + MQTT + HAP + ESPHome/FoxyIR) | Yes (compact `haus.driver.v1`)               | Yes (+ optional WAMR)                  | Yes (+ Thread/Zigbee via H2)       | Yes (+ Full Kitsune lazy workers)                        |
| Matter Controller                                     | On-network NO-BT (`HAUS_ENABLE_MATTER`)      | On-network NO-BT                       | On-network + Thread BR             | Full Matter controller                                   |
| Camera / NVR / Media                                  | **Refused** (409 + admission gate)           | **Refused** (409 + admission gate)     | **Refused** (409 + admission gate) | Hardware-derived (delegable provider)                    |
| Pairing Crypto Posture                                | Classical (Ed25519 + X25519 + SRP-6a)        | Classical                              | Classical                          | **Hybrid PQ** (`X25519+ML-KEM-768`, `Ed25519+ML-DSA-65`) |

## 5. Cluster Compatibility Matrix

Supported autonomous and heterogeneous topologies verified in `packages/native/tests/cluster/cluster.cpp` and `apps/hub/test/{cluster,sync}/`:

- **Standalone Nano / Mini**: full local control, automation, encrypted storage, and bounded history journal without Air, Mobile, or Cloud.
- **Nano + Nano / Multi-Nano / Nano + Mini**: peer health tracking, deterministic placement (cameras rejected on MCU nodes), monotonic persisted epochs/fencing tokens, unilateral takeover blocked on minority or 2-node partitions while preserving local lease renewal.
- **Nano/Mini + Air/DIY Hub**: `HubCapabilitiesService` surfaces healthy authenticated peers as `delegated` providers (`camera.live`, `camera.nvr`); Nano/Mini prefer stronger storage providers for history delegation via `/api/sync/ack` with generation fencing and hysteresis (cooldown + 20% score margin) preventing ping-pong migrations.

## 6. Resource & Firmware Measurements (Observed Post-Stage-L)

### 6.1 Production Firmware Sizes (`esp_idf_size` & `nano-main.bin`)

| Target                      | Actual `.bin` |  OTA Slot |  OTA Free | Legacy CI Budget |          Proposed Budget |                              Static DRAM / D/IRAM |                             `.bss` (vs Budget) | BT Symbols |
| --------------------------- | ------------: | --------: | --------: | ---------------: | -----------------------: | ------------------------------------------------: | ---------------------------------------------: | ---------: |
| `main-esp32` (WROOM)        | **905,408 B** | 1,536 KiB | **42.4%** |        800,000 B | 950,000 B (`>=38%` free) | **34,252 B** DRAM (146.5 KB free) / 91,455 B IRAM | **17,336 B** / 42,000 B (**-23.9 KB vs P77!**) |      **0** |
| `main-esp32s3` (Nano S3)    | **903,328 B** | 4,096 KiB | **78.5%** |        800,000 B | 950,000 B (`>=75%` free) |              **106,283 B** D/IRAM (235.5 KB free) |                        **15,912 B** / 68,000 B |      **0** |
| `main-esp32p4` (Mini C5)    | **806,928 B** | 6,144 KiB | **87.2%** |        660,000 B | 860,000 B (`>=85%` free) |               **92,072 B** D/IRAM (755.7 KB free) |                        **12,436 B** / 66,000 B |        N/A |
| `main-c6-esp32p4` (Mini C6) | **806,928 B** | 6,144 KiB | **87.2%** |        660,000 B | 860,000 B (`>=85%` free) |               **92,072 B** D/IRAM (755.7 KB free) |                        **12,436 B** / 66,000 B |        N/A |
| `recovery-esp32`            | **141,296 B** | 1,536 KiB | **91.0%** |                — |                        — |                                                 — |                                              — |          0 |
| `recovery-esp32s3`          | **164,016 B** | 4,096 KiB | **96.1%** |                — |                        — |                                                 — |                                              — |          0 |

Per §7, `firmware/nano/budgets.json` was **not** silently modified. The `.bin` growth (+105 KB on WROOM/S3, +147 KB on P4 vs pre-HTTP skeleton images) is directly accounted for by wiring the real SoftAP/STA provisioning, `esp_http_server` + WebSocket server, encrypted domain store, history journal, auth/session layer, unified API router, mDNS responder, ESPHome/FoxyIR, cluster engine, signed OTA verifier, and libsodium Ed25519/X25519, while internal `.bss` on WROOM **shrank by 23,888 B** (`41,224 B` → `17,336 B`) via heap/PSRAM runtime allocation.

### 6.2 Real Espressif QEMU Emulation (`node firmware/nano/tools/qemu.ts`, `MCU_EMULATION_VERIFIED`)

QEMU caught and verified fixes for two real embedded defects missed by host compilation: (1) an `app_main` stack overflow under `CONFIG_ESP_MAIN_TASK_STACK_SIZE=4096` (resolved via auto-zeroizing off-stack `ScratchBuf` in `domain.{hpp,cpp}`, heap `caps_json` in `main.c`, and `8192 B` main stack), and (2) ESP-IDF `newlib-nano` `%llu` formatting bugs in `main.c` and `handlers.hpp`.

- **ESP32-WROOM Cold Boot**: `hub=4840dae9-cae7-4be1-a5f4-ffd4caa9161e`, `free=193,784 B`, `min=193,744 B`, `largest=110,580 B`, `hwm=2,324 B`, `boot_ms=1,924`, `boots=1`, `state_gen=1`, `wifi=PROVISIONING_REQUIRED`, `ble=false`.
- **ESP32-WROOM Warm Reboot (same SPI flash)**: identical `hub=4840dae9-cae7-4be1-a5f4-ffd4caa9161e`, `free=193,784 B` (zero leak), `hwm=2,436 B`, `boot_ms=1,833`, **`boots=2`**, **`state_gen=2`**.
- **Dual A/B OTA Verification**: `intact`, `changed` (tampered `ota_1` rejected with `ESP_ERR_IMAGE_INVALID`), and `fallback` (corrupted `ota_0` auto-falls back to `ota_1` recovery) all PASS on both ESP32 (`905,408 B`) and ESP32-S3 (`903,328 B`).
- **Known QEMU Limit**: QEMU stops during ESP32-S3 Octal PSRAM init before `app_main`, and does not emulate ESP32 Wi-Fi RF PHY clocks (`esp_phy_enable`). Physical Wi-Fi/SoftAP/HTTP traffic remains `HIL_REQUIRED`.

### 6.3 Node-API & Fair Benchmark Virtual Device Lab (`darwin-arm64`, Node `v26.13.1`)

- **Node-API Addon (`haus_native.node`)**: `native.test.ts` PASS — ABI v1, 300-device scheduler, 18 non-blocking event-loop ticks during libuv worker HTTP probe, **100,000 batched state updates + 100 binary delta encodes in `28.67 ms`** (`16.42 ms` best run).
- **Virtual Device Lab `small-25`** (25 protocol devices — Shelly Gen2, WLED, Govee UDP, MQTT 3.1.1): command latency p50 **`0.36 ms`**, p95 **`1.56 ms`**, p99 `62.92 ms`, delta throughput **`9,489,917 ops/s`**, full process-tree RSS **`106,768 KiB`** (2 processes).
- **Virtual Device Lab `medium-100`** (100 protocol devices): command latency p50 **`0.26 ms`**, p95 **`0.60 ms`**, p99 **`1.19 ms`**, delta throughput **`15,490,367 ops/s`**, full process-tree RSS **`104,176 KiB`** (2 processes).
- **Home Assistant Side-by-Side**: `haTarget: "not_configured"` (no isolated HA container launched; live Raspberry Pi untouched).

## 7. Security Findings & Posture

- **Closed in Phase 78**: C2/C4/C5/C6 cryptographic audit findings closed via vetted OpenSSL / mbedTLS + pinned libsodium 1.0.22; Tuya zero-key production fallback removed (`hub.cpp`, `combined_main.cpp`); Wi-Fi recovery backoff seeded from CSPRNG (`hub.cpp`); `CapabilityGuard` fails closed (`503`) in production when capability source is missing; corrupted sync watermark recovery implemented (`apps/hub/src/sync/{origin,config}.ts`); HAP pairings persisted encrypted in `domain` store; continuous CVE/SBOM/gitleaks/Dependabot workflows added.
- **Open Security Items (Preserved Honestly)**:
  - **C1 (Xtensa carry/borrow branches)**: `timing.ts` measures `1,030` compiler-emitted carry/borrow branches across 22 secret-path functions on Xtensa (`main-esp32`, `main-esp32s3`); RISC-V `main-esp32p4` emits **`0` conditional branches**. Physical side-channel evaluation is `HIL_REQUIRED` (C7).
  - **MCU Post-Quantum Pairing**: Full Hub executes genuine hybrid `X25519+ML-KEM-768` + `Ed25519+ML-DSA-65` via OpenSSL 3.5.9 (`apps/hub/src/auth/pq-pairing.ts`); ESP-IDF 5.5.4 / mbedTLS 3.6 lacks FIPS 203/204, so MCU targets honestly advertise `classical-only` until vetted embedded PQ libraries land.
  - **Dev vs Prod Flash/NVS Encryption**: `main-esp32` Dev images build with `nvs_enc=0` and `HAUS_DOMAIN_DEV` trust domain; production eFuse / Secure Boot v2 / NVS encryption key provisioning remains `SECURITY_REVIEW_REQUIRED` & `HIL_REQUIRED`.

## 8. Observed Verification Matrix

| Check Command                                                                                  | Result           | Observed Evidence                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`                                                                               | **PASS**         | All 23 workspace packages + root `tsc --noEmit` exit 0                                                                                                                                                      |
| `pnpm lint`                                                                                    | **PASS**         | `oxlint --deny-warnings`: 0 warnings, 0 errors across 5,905 files                                                                                                                                           |
| `pnpm architecture:check`                                                                      | **PASS**         | 44 source files verified                                                                                                                                                                                    |
| `node scripts/check-license-provenance.ts`                                                     | **PASS**         | 24 workspace packages, 3,031 authored files, 0 forbidden deps                                                                                                                                               |
| `node scripts/check-portability.ts`                                                            | **PASS**         | 3,852 tracked files verified                                                                                                                                                                                |
| `prettier --check` (all Phase 78 files `67540c0d..HEAD`)                                       | **PASS**         | All modified/added files formatted; note local `pnpm rules:check` / `format:check` walk pre-existing untracked locked worktree `.claude/worktrees/agent-ae14bcf342d0755e6/` (0 violations in tracked files) |
| `node packages/native/tools/caps.ts --check` & `health.ts --check`                             | **PASS**         | 72 capabilities + health headers up to date                                                                                                                                                                 |
| `node firmware/nano/tools/coverage.ts`                                                         | **PASS**         | 84/84 firmware artifacts covered by CI                                                                                                                                                                      |
| `node packages/native/tools/test.ts`                                                           | **PASS**         | 42/42 native C++23 & differential suites under ASan+UBSan                                                                                                                                                   |
| 12 C11 fixtures vs static `libhaus-native.a` (ASan+UBSan)                                      | **PASS**         | 12/12 PASS with pure C11 link, zero `libstdc++`                                                                                                                                                             |
| `node packages/native/bindings/node/{build,native.test}.ts`                                    | **PASS**         | `haus_native.node` darwin-arm64 ABI v1 PASS                                                                                                                                                                 |
| `bash firmware/nano/tools/build.sh` (`main` × 4, `recovery` × 2)                               | **PASS**         | `main-{esp32,esp32s3,esp32p4,c6-esp32p4}`, `recovery-{esp32,esp32s3}` built                                                                                                                                 |
| `node firmware/nano/tools/qemu.ts`                                                             | **PASS**         | ESP32 cold/warm persistence + ESP32/S3 A/B OTA intact/changed/fallback                                                                                                                                      |
| `pnpm exec vitest run packages/core/test/ packages/host/test/`                                 | **PASS**         | 160/160 test files, 873/873 tests PASS                                                                                                                                                                      |
| `pnpm --filter @haus/hub exec vitest run test/{platform,sync,capabilities,auth,cluster,home}/` | **PASS**         | 18/18 test files, 114/114 tests PASS                                                                                                                                                                        |
| `node benchmarks/virtual-lab.test.ts` & `fair-bench.ts`                                        | **PASS**         | `small-25` & `medium-100` verified                                                                                                                                                                          |
| Full `apps/desktop` GPUIX Intel macOS screenshot test                                          | **BLOCKED**      | External `@kgx/native` pin lacks `test-support` build (outside HAUS scope)                                                                                                                                  |
| `esp-matter` combined `HAUS_ENABLE_MATTER=1` RF commissioning                                  | **HIL_REQUIRED** | Adapter implemented & compiled; RF commissioning requires physical board                                                                                                                                    |
| Full 24h/72h/168h hardware soak & side-channel timing (C7)                                     | **HIL_REQUIRED** | Physical ESP32 / S3 / P4+C5/C6+H2 boards required                                                                                                                                                           |

## 9. Remaining External Blockers & Owner Decisions

1. **Firmware CI Budget Approval**: Owner review required to update `firmware/nano/budgets.json` `maxBinBytes` to `950,000 B` (WROOM/S3) and `860,000 B` (P4/P4+C6) reflecting the complete production runtime (42–87% physical OTA headroom remains free; `.bss` is 24 KB under budget).
2. **KazumiGX External Pin**: macOS GPUIX screenshot checks and legacy Linux host shader fixes reside in `~/kgx` outside HAUS scope.
3. **Commercial Vendor Authorization**: Production Tuya and Xiaomi commercial OAuth Client IDs remain `AUTHORIZATION_REQUIRED`; clean-room local protocols and development providers remain functional.
4. **Hardware-in-the-Loop (HIL)**: Physical board Wi-Fi RF, SoftAP onboarding, Matter/HAP commissioning, multi-MCU SDIO/Spinel traffic, power-cut durability, 168 h soak, and physical Xtensa timing (C1/C7) remain `HIL_REQUIRED`.
