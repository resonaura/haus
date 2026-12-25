# Haus Embedded (Nano & Mini) development firmware

Dev-only shared embedded firmware and tooling for Haus Nano (`wroom`, `s3`) and Haus Mini (`p4-c5-h2`, `p4-c6`) under P74 (see `PLAN.md`). Nothing here writes to a board, burns eFuses, enables Secure Boot or flash encryption, or holds a production key. Every board, radio, RF PHY, timing and recovery behaviour is `HIL_REQUIRED` until measured on hardware.

## Product profiles

- **Haus Nano (`wroom`)**: ESP32-WROOM-32 (4 MiB flash, 0 PSRAM, dual 1536 KiB A/B OTA, 64 KiB HMAC-authenticated `state`, variable-complexity compact automation arena up to 96 simple rules / 24 devices). Local HTTP/HTTPS (WLED/Shelly Gen1 & Gen2), HAP IP Controller, MQTT/MQTTS, declarative `haus.driver.v1`, A/B OTA, external Thread Border Router IPv6 reachability, and empirically verified **client-only operational Matter Controller** (`esp32-0m-ctrlonly`, `1,022,064 B` `.bin`, 35.0% OTA headroom, `188,072 B` free internal heap live in QEMU; split commissioning via Mobile/Desktop because `esp_matter@1.6.1` static `s_instance` `.bss` is `130,536 B`).
- **Haus Nano (`s3`)**: ESP32-S3 N16R8 serial candidate (16 MiB flash, 8 MiB Octal PSRAM, dual 4096 KiB A/B OTA, up to 192 rules / 64 devices). Adds standalone on-board Matter BLE + PASE Commissioner (`esp32s3-8m-ble`, `1,365,488 B`) and optional experimental WAMR (`71.9 KiB` flash).
- **Haus Mini (`p4-c5-h2`, `p4-c6`)**: ESP32-P4 main controller (32 MiB flash, 32 MiB PSRAM, dual 6144 KiB A/B OTA, **0 proprietary blobs**) + ESP32-C5/C6 network coprocessor (ESP-Hosted System OTA bypass closed at link time with ELF audit) + optional ESP32-H2 IEEE 802.15.4 Spinel RCP. Adds HBus v2 HKDF/HMAC authenticated sessions, watchdog, and Kitsune Lite WAMR sandbox (`81.6 KiB` flash vs QuickJS-NG `392.9 KiB`).

## Layout

| Path                                                           | Purpose                                                                                                                                                   |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sdk-lock.json`                                                | ESP-IDF v5.5.4 and ESP-Hosted-MCU v3.1.0 commits, tools archive digest, per-chip `SECURE_VERSION` widths (`esp32`: 32, `c5`: 9, `c6/h2/p4/s3`: 16)        |
| `boards/profiles.ts`                                           | Product/board bundles (`wroom`, `s3`, `p4-c5-h2`, `p4-c6`), dynamic controller capabilities, image role/chip/slot validation                              |
| `budgets.json` + `tools/budget.ts`                             | Machine-readable per-target firmware/RAM/OTA/runtime budgets and CI regression check (`pnpm nano:budget`)                                                 |
| `partitions/`                                                  | A/B tables without `factory` (`esp32.csv` 4 MiB, `esp32s3.csv` 16 MiB, `esp32p4.csv` 32 MiB, `coprocessor.csv` 4 MiB)                                     |
| `profiles/sdkconfig.dev`                                       | Shared Dev configuration (nano libc format, dynamic Mbed TLS buffers, light heap poisoning, stack canary; hardware security stays disabled)               |
| `profiles/mbedtls.h`                                           | Parts of mbedTLS without a Kconfig option that a main image cannot reach (images without Matter)                                                          |
| `components/diagnostics.h`                                     | Health frames of the native core (`packages/native/schemas/health.json` → `haus/health.h`); `fixtures/health.c` checks them on the host                   |
| `components/{sha256,clock,storage,partition,automation,rules}` | Shared C11 streaming SHA-256 A/B snapshots bound to `state` partition, NVS safe init, monotonic/DST clock, compact/standard tagged-union automation       |
| `components/{metrics,capabilities,pool,hbus,protocols}`        | Heap/stack/degradation telemetry, dynamic `haus.caps.v1` JSON, zero-malloc commissioning pool & streaming JSON, Mini HBus/watchdog, HAP/HTTP/Matter gates |
| `targets/nano-{main,net,rcp,recovery}`                         | Main controller (ESP32/S3/P4), ESP-Hosted slave (C5/C6), H2 Spinel RCP, diagnostic recovery                                                               |
| `targets/hosted.cmake`, `targets/nano-main/hosted.cpp`         | The ESP-Hosted messages an ESP32-P4 exchanges with its coprocessor, in place of the table of all of them (images without Matter)                          |
| `targets/near/`                                                | Short calls from flash code to ROM and IRAM; `tools/near.ts` refuses an image whose IRAM code uses them (images without Matter)                           |
| `targets/*.lock`                                               | Component registry digests for each target                                                                                                                |
| `tools/`                                                       | CLI, build script, SDK bootstrap, performance budget gate, ESP32/S3 QEMU check, and 4-board simulated OTA smoke test                                      |

## Commands

The SDK, toolchains and build output live in `.cache/nano` (ignored by Git). Run heavy builds one at a time.

```sh
pnpm nano bootstrap                # clone pinned SDKs and install toolchains into .cache/nano
pnpm nano check                    # verify the checkout against sdk-lock.json
pnpm nano build <role-chip>        # e.g. main-esp32, recovery-esp32, main-esp32s3, main-esp32p4
pnpm nano bundle <board>           # wroom | s3 | p4-c5-h2 | p4-c6 — builds and records every image
pnpm nano:budget -- --require-all  # enforce firmware/RAM/OTA budgets across all 10 targets
pnpm nano:sbom                     # generate per-image archive SBOM + proprietary blob inventory
pnpm nano:hil detect <port>        # read-only chip/revision/Secure Boot v2 & security posture probe
pnpm nano:hil backup <port> <dir>  # safe flash backup (aborts if flash encryption is active)
pnpm nano:hil dry-run <target> <port>  # compatibility & slot dry-run without flashing
pnpm nano ports                    # list serial ports with USB VID/PID
pnpm nano inspect <port>           # read-only chip and security report for one explicit port
pnpm nano flash --dry-run <role-chip> <port>   # compatibility report only; no write path exists

node packages/native/tools/health.ts [--check] # regenerate (or check) the health header
node firmware/nano/tools/smoke.ts [board]      # signed Dev bundle → simulated Nano/Mini via the Hub adapter
node firmware/nano/tools/qemu.ts               # ESP32-WROOM-32 boot/state/OTA + ESP32-S3 partition checks in QEMU
bash firmware/nano/experiments/matter/build-matter-exp.sh esp32-0m-ctrlonly   # Matter feasibility builds
bash firmware/nano/experiments/sandbox/build-sandbox-exp.sh wamr esp32p4      # WAMR vs QuickJS-NG benchmarks
node --test scripts/deploy/config.test.ts scripts/updates/release.test.ts
```

Each build preserves ELF, BIN, MAP, partition table, `flash_args`, resolved `sdkconfig` and `size.txt`, and writes `build.json` with SHA-256 digests, Git commit and dirty flag.

## Size limits

The smallest board sets the limit of every main image. An ESP32-WROOM-32 has 4 MiB of flash with two
app slots of 1536 KiB (1,572,864 bytes), so that an update never overwrites the running image. Matter
added about 430,000 bytes to the main image when both were last measured, and has to fit in the same
slot. That leaves 1,140,000 bytes for a main image, which is `maxBinBytes`. `minOtaHeadroomPct` is
the free part of the slot of each board at that size.

## Known limits

- ESP-Hosted uses STREAM mode: the pinned IDF rejects Hosted SW aggregation at its SDIO size guard.
- ESP-Hosted `v3.1.0` System OTA bypass on C5/C6 is closed at link time (`--wrap` stubs returning `ESP_ERR_NOT_SUPPORTED`, `EH_FEAT_IDX_OTA` cleared, mandatory `nm` ELF audit rejecting `esp_ota_{begin,write,end,set_boot_partition}` symbols). Production root/signing ceremony, hardware anti-rollback, and NVS encryption key activation remain `SECURITY_REVIEW_REQUIRED`.
- `SECURE_VERSION` eFuse widths: ESP32 = 32 bits (`EFUSE_BLK3`, Secure Boot v2 requires silicon rev `>= v3.0`), C5 = 9 bits, P4/C6/H2/S3 = 16 bits (`EFUSE_BLK0`).
- QEMU covers ESP32-WROOM-32 (full `app_main`, dynamic `haus.caps.v1`, SPI flash HMAC-authenticated A/B `state` snapshot cold→warm persistence `state_gen=1→2`, pre-PHY live heap/stack metrics, and A/B recovery fallback) and ESP32-S3 (bootloader selection + corrupted `ota_0` fallback + recovery slot SHA-256 checks; `esp32s3-0m-onnet` without PSRAM also boots `app_main()` cleanly in S3 QEMU, confirming `main-esp32s3` stalls strictly on unemulated Octal PSRAM init). Wi-Fi/BLE RF PHY, S3 Octal PSRAM, and 24/72/168 h soak tests are `HIL_REQUIRED`.
- Images are built from a dirty tree; byte-for-byte reproducibility across clean builds is not yet established.

Licences and upstream notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
