# Shared native core

`packages/native` owns the portable C++23 code that firmware images and host hubs share (Phase 78
§5–§6). Firmware consumes it; hardware-specific code (drivers, radios, partitions) stays in
`firmware/nano`.

## Layout

| Path                      | Contents                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| `include/haus/*.h`        | C ABI headers; C11 firmware code includes these unchanged                                  |
| `include/haus/*.hpp`      | C++23 algorithm headers, embedded-safe (no heap, no RTTI)                                  |
| `include/haus/<area>/*`   | Newer components by area (`crypto`, `bus`, `net`, `storage`, `runtime`, `wire`, `kitsune`) |
| `include/haus/host/*.hpp` | Host-profile storage (runtime capacities) for the same code                                |
| `include/haus/platform/*` | Platform interfaces the portable core calls (§6.1): network I/O, entropy, cryptography     |
| `platform/<name>/*.cpp`   | Platform adapters: `posix` (sockets, also lwIP; entropy), `openssl`, `mbedtls`, `sodium`   |
| `src/<subsystem>/*.cpp`   | C ABI implementations over the C++ algorithms                                              |
| `generated/haus/*`        | Headers generated from the TypeScript contracts                                            |
| `tests/*.c(pp)`           | Host tests, built with ASan+UBSan by `tools/test.ts`                                       |
| `tests/reference/*`       | Retired C11 implementations kept as differential oracles, the network ones in `net/`       |
| `tests/net/*`             | Loopback and scripted TLS peers shared by the network tests                                |
| `tools/`                  | Generators, the test runner and the toolchain probe                                        |

## Profiles

One algorithm per subsystem. Its state is a template parameter constrained by a concept, so
capacity is a property of the storage, not of a second implementation (§5.4, §6.2):

- **Embedded** (Nano, Mini): the caller-allocated C struct with compile-time capacities (for the
  scheduler, `HAUS_SCHED_TASK_CAP` is 16 on ESP32 and 32 elsewhere). Built without exceptions or
  RTTI at `-Os`; no heap, no virtual dispatch, no static constructors. ESP-IDF compiles the
  `.cpp` as `gnu++2b` with the same flags.
- **Host** (Air, Pro, Max, DIY): `haus::scheduler::Host` takes task, poll and lane capacities at
  construction. Tables are allocated once and never grow while work is queued.

## Migration status (§5.2)

| Component                      | Status                   | Evidence                                                         |
| ------------------------------ | ------------------------ | ---------------------------------------------------------------- |
| `scheduler.c/.h`               | C++23 (`src/scheduler`)  | Differential vs C11, three capacity sets                         |
| `wifi_recovery.c/h`            | C++23 (`src/recovery`)   | Differential vs C11 plus directed boundary script                |
| `state_sync.h`                 | C++23 (`src/state`)      | Differential vs C11, golden vectors; one bug fixed               |
| `clock.h`                      | C++23 (`src/clock`)      | Differential vs C11, compile-time calendar checks                |
| `automation`/`rules`           | C++23 (`src/automation`) | Differential vs C11 with re-entrant callbacks                    |
| `storage.h` diag               | C++23 (`src/diag`)       | Covered by the automation differential                           |
| `pool.h`                       | C++23 (`src/pool`)       | Differential vs C11, host profile; 32/32 mutations               |
| `net/policy.h`                 | C++23 (`src/policy`)     | Differential vs C11, 39/40 mutations (1 equivalent)              |
| `protocols.h`                  | C++23 (`src/protocols`)  | Differential vs C11, host registry, Matter grid                  |
| `sha256.h`                     | C++23 (`src/sha256`)     | Differential vs C11, RFC vectors at compile time                 |
| `hbus.h`                       | C++23 (`src/hbus`)       | Differential vs C11; two bugs fixed                              |
| `storage.h` snapshot           | C++23 (`src/snapshot`)   | Differential vs C11 under flash faults and tampering             |
| `capabilities.h`               | C++23 (`src/runtime`)    | Differential vs C11 in five target configurations                |
| `metrics.h`                    | C++23 (`src/runtime`)    | Differential vs C11; degrade enum in `haus/degrade.h`            |
| `haus/camera.h`                | C++23 (`src/camera`)     | Differential vs C11; shared TS vectors at compile time           |
| `admission.h`                  | C++23 (`src/admission`)  | Differential vs C11 on embedded and host registries              |
| `diagnostics.h`                | C++23 (`src/health`)     | Differential vs C11 and nano-main's inline parse                 |
| `net/mdns.h`                   | C++23 (`src/mdns`)       | Differential vs C11, host profile; two fixes                     |
| `net/http.c/.h`                | C++23 (`src/http`)       | Differential vs C11 over loopback sockets; two fixes             |
| `net/mqtt.c/.h`                | C++23 (`src/mqtt`)       | Differential vs C11 over TLS and plain sockets; fixes            |
| `kitsune/driver`               | C++23 (`src/driver`)     | Differential vs C11 over loopback HTTP; four fixes               |
| `net/govee`, `net/lan_drivers` | C++23 (`src/lan`)        | Differential vs C11 over loopback UDP, TCP and HTTP; three fixes |
| `net/tuya_lan.c/.h`            | C++23 (`src/tuya`)       | Differential vs C11 over loopback TCP; four fixes                |
| `net/hap_crypto*`, `ed25519.h` | C++23 (`src/pairing`)    | Differential vs both C11 backends, SRP KATs; five corrections    |
| `net/hap.c/.h`                 | C++23 (`src/hap`)        | Differential vs C11 over loopback; ten corrections, streaming DB |
| `partition.h`                  | Stays in `firmware/nano` | ESP-IDF adapter for the snapshot flash and NVS (§6.1)            |
| Everything else                | C11 in `firmware/nano`   | Next: production runtime composition, storage, Matter (§11–§21)  |

Evidence for each unit: [runtime.md](runtime.md) (scheduler through health frames) and
[network.md](network.md) (mDNS, HTTP, MQTT, the declarative driver runtime, the LAN drivers, Tuya
and HomeKit pairing).

### Target configuration

- On ESP-IDF the `CONFIG_IDF_TARGET_*` macros live in `sdkconfig.h`, not on the command line.
  Table sizes in `automation.h`, `protocols.h`, `scheduler.h`, `state.h` and `recovery.h`
  depend on them. The native units include those headers before anything that reads
  `sdkconfig.h`, so on `main-esp32` they used the host-sized tables, while `main.c`, which
  includes an ESP-IDF header first, used the ESP32 ones. The rule engine (96 vs 192 rules), the
  scheduler (16/24 vs 32/32) and the recovery queue (16 vs 32) disagreed on the layout of the
  structs `main.c` allocates. Found while porting the protocols. No image built with this was
  flashed.
- Each of those headers now includes `haus/target.h` first, which reads `sdkconfig.h` whenever
  `ESP_PLATFORM` is defined. `tests/target.c` builds the headers that way against a stand-in
  `sdkconfig.h` and requires the ESP32 sizes. In CI, `firmware/nano/tools/layout.ts` reruns
  every main-component compile command of each built image with `-E -dM` and fails when any
  `HAUS_*` macro differs between units. It reports the original fault when the include is
  removed.

### Cryptography adapters

- `haus/platform/crypto.h` declares what the core takes from a vetted library instead of
  implementing it (§6.1, §7.2): AES-128-ECB, SHA-512, HKDF-SHA512, ChaCha20-Poly1305, X25519,
  Ed25519 and modular arithmetic for SRP. `haus/platform/entropy.h` supplies random bytes
  (`getentropy`, which ESP-IDF routes to its hardware RNG).
- Hosts use `platform/openssl` (EVP, and `BN_mod_exp_mont_consttime` for secret exponents).
  ESP-IDF images use `platform/mbedtls` (AES, SHA-512, HKDF, ChaCha20-Poly1305 and the MPI on
  the chip's accelerators) and `platform/sodium` (X25519 and Ed25519 from Espressif's libsodium
  1.0.22 component, hash-pinned in `firmware/nano/targets/main-*.lock`).
- The core keeps only what no library provides in that form: one SRP-6a (`haus/crypto/srp.hpp`,
  HAP's 3072-bit group) over the platform's modular operations, and the canonical-encoding
  checks of `haus/crypto/ed25519.hpp`, proven at compile time.
- `tests/crypto.cpp` links OpenSSL and mbedTLS with libsodium on the host (the latter under
  other names). Both meet the FIPS-197, SP 800-38A, FIPS 180-2, RFC 8439, RFC 7748 and RFC 8032
  vectors and HKDF-SHA512 values computed independently in Python, and agree on random inputs;
  tampered tags and small-order points are refused. The test also reads the OpenSSL adapter's
  symbols: it must call the constant-time exponentiation and none of the variable-time ones
  (audit finding C4). `tools/crypto.ts` finds
  the libraries through pkg-config; CI installs `libmbedtls-dev` and `libsodium-dev`.
- No target is called constant-time. `firmware/nano/tools/timing.ts` disassembles every main
  image and fails if a conditional branch appears in libsodium's secret-path helpers, apart
  from the carry and borrow branches GCC emits for 64-bit arithmetic on Xtensa, which it counts
  ([audit](../../history/2026-12-15-crypto-audit.md), C1).
- ESP-IDF images link `platform/sodium/scalar.cpp` in place of libsodium's `sc25519_muladd`. It
  computes `a * b + c` exactly, without branches, and reduces it with libsodium's own
  `sc25519_reduce`; `tests/crypto/scalar.cpp` compares it with the original.

### Compiler portability

- CI's host compiler is Ubuntu 24.04's GCC 13. It treats an `inline constexpr` variable as a weak
  symbol whose address may be null, so a compile-time check cannot compare a pointer to one with
  `nullptr`. The capability checks format documents over local copies of the design masks for
  this reason.
- GCC 14 for Xtensa reports `-Wmaybe-uninitialized` on `std::optional` values only at `-Os`, the
  IDF level; `-fsyntax-only` does not run that analysis. Native units are checked with an
  optimised Xtensa compile, and parsers that feed a struct initialiser use out-parameters.
- Units are linked by C drivers (fixtures, the C tests), so they must not call into libstdc++.
  `std::string_view::substr` does through its bounds check, even without exceptions, unless the
  optimiser removes the check; it did not under the sanitizers. Runtime code compares by index
  instead.

### Consumption

- Firmware consumes the scheduler through `firmware/nano/components/scheduler.h`, which includes
  `haus/scheduler.h`; recovery through `components/net/wifi_recovery.h` (`haus/recovery.h`);
  the state cache through `components/state_sync.h` (`haus/state.h`); the clock through
  `components/clock.h` (`haus/clock.h`); the rule engine through `components/automation.h`
  (`haus/automation.h`); the bounded resources through `components/pool.h` (`haus/pool.h`); the policy through
  `components/net/policy.h` (`haus/policy.h`); the registry, TLV8 and Matter admission through
  `components/protocols.h` (`haus/protocols.h`); digests through `components/sha256.h`
  (`haus/crypto/sha256.h`); HBus through `components/hbus.h` (`haus/bus/hbus.h`); snapshots
  through `components/storage.h` (`haus/storage/snapshot.h`); the capability descriptor and
  metrics through `components/capabilities.h` and `components/metrics.h` (`haus/runtime/*.h`);
  admission through `components/admission.h` (`haus/runtime/admission.h`); health frames through
  `components/diagnostics.h` (`haus/runtime/health.h`), in nano-net too; mDNS through
  `components/net/mdns.h` (`haus/net/mdns.h`); HTTP, WLED and Shelly through
  `components/net/http.h` (`haus/net/http.h`); MQTT through `components/net/mqtt.h`
  (`haus/net/mqtt.h`); the haus.driver.v1 runtime through `components/kitsune/driver.h`
  (`haus/kitsune/driver.h`); Govee and the regional LAN drivers through `components/net/govee.h`
  and `components/net/lan_drivers.h` (`haus/net/lan.h`); Tuya through `components/net/tuya_lan.h`
  (`haus/net/tuya.h`); pairing cryptography through `components/net/hap_crypto.h`
  (`haus/crypto/pairing.h`); HomeKit HAP-IP controller through `components/net/hap.h`
  (`haus/net/hap.h`). Little-endian helpers shared by the
  formats are in `haus/wire/le.hpp`, text helpers (a writer, search, strtol's number) in
  `haus/wire/text.hpp`.
- `build.sh` and the Matter experiment copy every native header, every `src/<unit>/<unit>.cpp`
  and the `platform/posix`, `platform/mbedtls` and `platform/sodium` adapters into the IDF
  project;
  `main/CMakeLists.txt` globs the units, so a new unit needs no script edit.
- Host C fixtures (`node firmware/nano/tools/fixtures.ts`) link `libhaus.a` from `tools/lib.ts`, units with the POSIX and OpenSSL adapters
  (plain, `--sanitize` for ASan/UBSan, or `-DHAUS_EMBEDDED_COMPACT` for the compact rule-engine
  layout). The units reference nothing from the C++ runtime, so `cc` links them; a fixture that
  calls Tuya or HAP also links `-lcrypto`.
- Native host tests run with ASan, and UBSan set to abort on its first report
  (`-fno-sanitize-recover=undefined`).

## Rules

- A C ABI header stays C11-compatible: it holds only POD structs and `extern "C"` functions.
- The algorithms take spans and concepts. They never call ESP-IDF, FreeRTOS or OS APIs; clocks
  and callbacks come in from the caller (§6.1).
- When a C11 component moves here, its old implementation becomes a differential oracle under
  `tests/reference` until no consumer depends on its behaviour. Two production implementations
  of one algorithm do not coexist.
