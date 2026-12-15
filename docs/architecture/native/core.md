# Shared native core

`packages/native` owns the portable C++23 code that firmware images and host hubs share (Phase 78
§5–§6). Firmware consumes it; hardware-specific code (drivers, radios, partitions) stays in
`firmware/nano`.

## Layout

| Path                      | Contents                                                    |
| ------------------------- | ----------------------------------------------------------- |
| `include/haus/*.h`        | C ABI headers; C11 firmware code includes these unchanged   |
| `include/haus/*.hpp`      | C++23 algorithm headers, embedded-safe (no heap, no RTTI)   |
| `include/haus/host/*.hpp` | Host-profile storage (runtime capacities) for the same code |
| `src/<subsystem>/*.cpp`   | C ABI implementations over the C++ algorithms               |
| `generated/haus/*`        | Headers generated from the TypeScript contracts             |
| `tests/*.c(pp)`           | Host tests, built with ASan+UBSan by `tools/test.ts`        |
| `tests/reference/*`       | Retired C11 implementations kept as differential oracles    |
| `tools/`                  | Generators, the test runner and the toolchain probe         |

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

| Component           | Status                   | Evidence                                            |
| ------------------- | ------------------------ | --------------------------------------------------- |
| `scheduler.c/.h`    | C++23 (`src/scheduler`)  | Differential vs C11, three capacity sets; see below |
| `wifi_recovery.c/h` | C++23 (`src/recovery`)   | Differential vs C11 plus directed boundary script   |
| `metrics.h` degrade | Moved (`haus/degrade.h`) | Shared enum, `metrics.h` includes it                |
| Everything else     | C11 in `firmware/nano`   | Next: `automation`/`rules`, `state_sync`, `pool`    |

### Scheduler evidence

- `tests/scheduler.cpp` runs the C ABI build, the host profile and the C11 reference
  (`tests/reference/scheduler.c`, renamed to `ref_*`) in lockstep: 400 seeds × 2,000 random
  operations. Every return value, callback order and state field must match. It runs at the
  shipped capacities (32/32), at 8/6 (forces eviction and full tables) and at 96/80.
- Mutations of the C++ code (victim tie-break, deadline cap, post-command clamp, barrier scope)
  all fail it.
- `firmware/nano/fixtures/scheduler_recovery_chaos.c` produces byte-identical output against
  both implementations.
- ESP GCC 14.2, `-Os`, object text: xtensa 1,892 B vs 1,977 B (C11); riscv 2,087 B vs 2,114 B.
  No new runtime symbols (`memcpy`, `memset`, `__udivdi3` as before; no `__cxa_*`, typeinfo or
  static initialisers). `main-esp32` image: 706,336 B vs 706,368 B with the C11 scheduler.

### Recovery evidence

- `tests/recovery.cpp` drives the C ABI build, the host profile and the C11 reference from one
  event stream (400 seeds × 2,000 events; half the seeds are outages that reach L3/L4, 540
  controlled reboots in total). It also runs a directed script that hits the exact uptime,
  one-hour reboot window, OTA and authentication boundaries. Queue capacity runs at 32 and 4.
- Eight mutations (window length, inclusive window edge, uptime edge, reboot count, OTA guard,
  history slot, auth threshold, stage ranking) all fail the test.
- Object text: xtensa 1,447 B vs 1,503 B; riscv 1,612 B vs 1,672 B. `main-esp32` with both
  components in C++23: 706,352 B (all-C11 baseline 706,368 B).

### Consumption

- Firmware consumes the scheduler through `firmware/nano/components/scheduler.h`, which includes
  `haus/scheduler.h`, and recovery through `components/net/wifi_recovery.h`, which includes
  `haus/recovery.h`. `build.sh` and the Matter experiment copy the native sources into the IDF
  project.
- Native host tests run with ASan, and UBSan set to abort on its first report
  (`-fno-sanitize-recover=undefined`).

## Rules

- A C ABI header stays C11-compatible: it holds only POD structs and `extern "C"` functions.
- The algorithms take spans and concepts. They never call ESP-IDF, FreeRTOS or OS APIs; clocks
  and callbacks come in from the caller (§6.1).
- When a C11 component moves here, its old implementation becomes a differential oracle under
  `tests/reference` until no consumer depends on its behaviour. Two production implementations
  of one algorithm do not coexist.
