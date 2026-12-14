# HAUS Phase 77 Evidence — Global Network Scheduler, Delta Sync, Recovery & Emulator Validation (2026-12-14)

## 1. Repository & Live Hub Baseline Audit (`LIVE_DEVICE_VERIFIED` on Hub `192.168.4.44` / Code Audit)

### Live Hub Read-Only Baseline (`192.168.4.44`)

- Host: `Linux haus 6.18.50+rpt-rpi-v8 #1 SMP PREEMPT ... aarch64`, load avg `4.72, 4.07, 3.92`.
- Processes: `haus-hub` (`node`) `147,028 KiB` RSS / `6.0%` CPU; `MainThread` (HA Core) `705,436 KiB` RSS / `30.5%` CPU; `ffmpeg` `84.8%` CPU; `aqara-streamer` `6.1%` CPU.
- Persisted `haus.sqlite` (`standalone_home_entries`): `115` devices, `552` endpoint_states, `382` endpoint_history, `39` `ha_entry_runtime` entries, `21` automations, `8` scenes, `7` rooms, `6` apps, `56` device aliases.
- Network Sockets (`503` total): `196` TCP (`101` established, `54` `TIME_WAIT`), `43` UDP, redundant multicast listeners (`10× 0.0.0.0:5353`, `3× *:5353`, `2× IPv6 :5353`, `2× 192.168.4.44:5353`, `2× 0.0.0.0:1900`), `8+` parallel TCP sockets from `MainThread` to `192.168.5.117`.
- `eth0` 5s rate: RX `4,765` pkts (`953 pkt/s`, `741 KB/s`), TX `7,930` pkts (`1,586 pkt/s`, `1.34 MB/s`, includes camera/NVR streams).

### Codebase Bottlenecks Identified & Fixed (Unified in ADR 0002)

1. **Uncoordinated Polling Loops:** 8+ independent `setInterval` timers across Hub commissioning (`HaIntegrationEntities`, `HubTuyaService`, `HubNetworkDeviceService`, `LanDiscoveryService`, `LanReconcileService`, `DiscoverySyncService`, `HubLiveService`) and `@haus/homekit` (`HomeKitController` 2 s tick).
2. **Full-State Over-Transmission:** `LiveDevicePublisher.publishState(endpointId, fullState)` (`apps/hub/src/home/readings.ts`) copied & transmitted full endpoint objects on every single property write instead of changed-field deltas with monotonic revisions & gap replay.
3. **Coarse Automation Index:** `LocalAutomationEngine` (`packages/core/src/automation/engine.ts`) indexed `stateIndex` / `numericIndex` only by `endpointId`, evaluating unrelated rules on multi-capability endpoints during noisy attribute updates.
4. **Embedded Recovery & Sync Gaps:** Missing unified C11 scheduler, binary delta codec, and autonomous infinite-retry Wi-Fi recovery FSM in `firmware/nano`.

## 2. Emulator Comparative Matrix (`MCU_EMULATION_VERIFIED` · `espressif/esp-emulator` v1.5.0 vs QEMU)

Installed & SHA-256 verified `esp-emulator` v1.5.0 (`aarch64-apple-darwin`, Apache-2.0):

| Target                                      | QEMU 9.2.2 Status             | `esp-emu` v1.5.0 Result                                         | Live Boot & Heap Metrics                                                                                  |
| ------------------------------------------- | ----------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `nano-main-esp32` (WROOM, NO-BT)            | PHY stops at `esp_wifi_start` | **PASS** (`230 ms`, Wi-Fi `CONNECTING`)                         | `free=214,876 B`, `min=214,728 B`, `largest=110,580 B`, `frag=48%`, `boot=48 ms`, `state_gen=1`           |
| `esp32-0m-combined` (Matter+HAP+12 LAN)     | Stops at PHY clocks           | **PASS** (`3.65 s`, `matter_ctrl=ESP_OK`, `matter_comm=ESP_OK`) | `free_int=120,288 B`, `min_int=112,264 B`, `largest_int=110,592 B`, `frag=8%`                             |
| `nano-main-esp32s3` (8 MiB Octal PSRAM)     | **Hangs on Octal PSRAM**      | **PASS** (`277 ms`, full 8 MiB PSRAM)                           | `free=225,327 B`, `min=225,207 B`, `largest=147,444 B`, `frag=34%`, `psram=8,385,944 B`, `boot=175 ms`    |
| `esp32s3-8m-combined` (Matter+HAP+12 LAN)   | Blocked on Octal PSRAM        | **PASS** (`3.80 s`, `matter_ctrl=ESP_OK`)                       | `free_int=158,207 B`, `min_int=153,607 B`, `largest_int=81,920 B`, `free_psram=8,288,276 B`               |
| `mini-p4+c5` (P4+C5 SDIO `--hosted bridge`) | Not supported                 | **PASS** (`3.32 s`, GPIO54 reset over virtual SDIO)             | `free=431,451 B`, `min=424,483 B`, `largest=352,244 B`, `frag=18%`, `psram=16,774,420 B`, `boot=2,798 ms` |
| `mini-p4+c6` (P4+C6 SDIO `--hosted bridge`) | Not supported                 | **PASS** (`2.82 s`, GPIO54 reset over virtual SDIO)             | `free=431,447 B`, `min=429,091 B`, `largest=352,244 B`, `frag=18%`, `psram=16,774,420 B`, `boot=2,382 ms` |
| `rcp-esp32h2` (IEEE 802.15.4 RCP)           | Not supported                 | **PASS** (`71 ms`, Spinel HDLC `~...~`)                         | `ESP-ROM:esp32h2` booted -> Spinel HDLC frame on UART0                                                    |

- **Recommendation:** Retain `espressif/qemu` for bootloader/flash corruption fallback (`qemu.ts` 9/9 PASS) and standardize `esp-emu` v1.5.0 (`pnpm nano:emu`) for Wi-Fi, Octal PSRAM, combined Matter, Multi-MCU SDIO, and Thread RCP CI. Wokwi CI requires commercial plan; Renode lacks ESP32-P4/C5/Wi-Fi.

## 3. Firmware Resource Impact (`BEFORE` -> `AFTER`, `budgets.json` 10/10 PASS)

| Target                | BEFORE `.bin` | AFTER `.bin`  | Delta                           | Static DRAM / BSS (Budget)                                       |
| --------------------- | ------------- | ------------- | ------------------------------- | ---------------------------------------------------------------- |
| `main-esp32`          | `703,392 B`   | `706,176 B`   | `+2,784 B` (55.1% OTA free)     | DRAM `58,124 B` / `62,000 B`, `.bss` `41,224 B` / `42,000 B`     |
| `main-esp32s3`        | `702,848 B`   | `705,632 B`   | `+2,784 B` (83.2% OTA free)     | D/IRAM `153,907 B` / `170,000 B`, `.bss` `64,096 B` / `68,000 B` |
| `main-esp32p4`        | `593,216 B`   | `596,064 B`   | `+2,848 B` (90.5% OTA free)     | D/IRAM `140,094 B` / `160,000 B`, `.bss` `60,612 B` / `66,000 B` |
| `main-c6-esp32p4`     | `593,216 B`   | `596,064 B`   | `+2,848 B` (90.5% OTA free)     | D/IRAM `140,094 B` / `160,000 B`, `.bss` `60,612 B` / `66,000 B` |
| `esp32-0m-combined`   | `1,195,200 B` | `1,195,392 B` | `+192 B` (24.0% / 369 KiB free) | Dual-OTA + Matter + HAP + 12 LAN + Scheduler + Recovery          |
| `esp32s3-8m-combined` | `1,198,768 B` | `1,198,976 B` | `+208 B` (71% OTA free)         | `.bss` `82,440 B` + Octal PSRAM `.ext_ram.bss`                   |

## 4. Multi-Scale Benchmark, Chaos, `APOCALYPSE` & Torture Verification (`HOST_VERIFIED` / `PROTOCOL_SIMULATION_VERIFIED` / `NETWORK_SIMULATION_VERIFIED`)

Measured via `packages/core/test/hub/network-recovery-torture.test.ts` (80% push / 20% non-push steady idle profile vs naive 15 s polling + full-state JSON):

| Devices | Naive JSON / Tick       | Delta JSON / Tick | Naive Polls/h | Optimized Req/h (Reduction) | Dispatch p99 (ms) |
| ------- | ----------------------- | ----------------- | ------------- | --------------------------- | ----------------- |
| 10      | `1,720 B`               | `910 B`           | `2,400`       | `480` (**-80.0%**)          | `0.391`           |
| 25      | `4,315 B`               | `2,290 B`         | `6,000`       | `1,200` (**-80.0%**)        | `0.073`           |
| 50      | `8,640 B`               | `4,590 B`         | `12,000`      | `2,400` (**-80.0%**)        | `0.014`           |
| 100     | `17,290 B`              | `9,190 B`         | `24,000`      | `4,800` (**-80.0%**)        | `0.021`           |
| 200     | `34,690 B`              | `18,490 B`        | `48,000`      | `9,600` (**-80.0%**)        | `0.237`           |
| 500     | `34,690 B` (200-sample) | `18,490 B`        | `120,000`     | `24,000` (**-80.0%**)       | `0.016`           |
| 1,000   | `34,690 B` (200-sample) | `18,490 B`        | `240,000`     | `48,000` (**-80.0%**)       | `0.011`           |
| 2,000   | `34,690 B` (200-sample) | `18,490 B`        | `480,000`     | `96,000` (**-80.0%**)       | `0.021`           |
| 5,000   | `34,690 B` (200-sample) | `18,490 B`        | `1,200,000`   | `240,000` (**-80.0%**)      | `0.034`           |

- **C11 Binary Delta Codec (`state_sync.h`):** Single-field state delta encodes in **9 bytes** (vs ~110–150 B JSON, **>90% reduction**); `10,000` adversarial/random fuzz inputs under ASan + UBSan passed with 0 UB/OOB faults.
- **Autonomous Wi-Fi Recovery Torture (`WIFI_EVENT_SIMULATION_VERIFIED`):**
  - C11 ASan/UBSan: `10,001` consecutive failure attempts + `>168h` virtual AP outage (never gives up; caps at `<=60s` with `±15%` jitter; L4 reboot blocked while OTA active & reboot-storm budgeted; WAN down isolates to `INTERNET_DOWN` while `LAN_READY` stays `true`; expired stale command pruned while pending state sync executes).
  - TypeScript: `1,000` sequential disconnect/reconnects + `10,080` continuous outage steps (`168h`) + WAN/LAN split drain verified in `network-recovery-torture.test.ts`.
- **`APOCALYPSE` (20 Concurrent Faults) & Soak (`24h`/`72h`/`168h` accelerated virtual time):**
  - `chaos-apocalypse.test.ts`: 500 endpoints + 25 rules + WAN down + OTA lock + 200-command slider storm + 200 OOO/duplicate updates + critical leak safety shutoff + 45s Wi-Fi drop + stale command TTL eviction PASS.
  - `soak.ts`: 24h (`64 ms`), 72h (`130 ms`), and 168h/500-device (`576 ms`, `252,000` state ticks, `13` reconnect cycles, `27` WAN outages) PASS cleanly.

## 5. Remaining Limitations (`HIL_REQUIRED` / `NOT_VERIFIED`)

- Physical RF packet loss, RSSI roaming, SDIO electrical integrity, physical AP reboot timing, and real-time unaccelerated `24h`/`72h`/`168h` hardware endurance remain `HIL_REQUIRED` until physical Nano/Mini boards are connected.
- `APOCALYPSE` & multi-device Hub runtime tests measure software/virtual transport lanes, not live RF congestion or commercial Wi-Fi AP driver quirks.
