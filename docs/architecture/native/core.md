# Shared native core

`packages/native` owns the portable C++23 code that firmware images and host hubs share (Phase 78
§5–§6). Firmware consumes it; hardware-specific code (drivers, radios, partitions) stays in
`firmware/nano`.

## Layout

| Path                      | Contents                                                                        |
| ------------------------- | ------------------------------------------------------------------------------- |
| `include/haus/*.h`        | C ABI headers; C11 firmware code includes these unchanged                       |
| `include/haus/*.hpp`      | C++23 algorithm headers, embedded-safe (no heap, no RTTI)                       |
| `include/haus/<area>/*`   | Newer components by area (`crypto`, `bus`, `net`, `storage`, `runtime`, `wire`) |
| `include/haus/host/*.hpp` | Host-profile storage (runtime capacities) for the same code                     |
| `include/haus/platform/*` | Platform interfaces the portable core calls (§6.1): network I/O so far          |
| `platform/<os>/*.cpp`     | Platform adapters: `posix` (BSD sockets, which also serve ESP-IDF through lwIP) |
| `src/<subsystem>/*.cpp`   | C ABI implementations over the C++ algorithms                                   |
| `generated/haus/*`        | Headers generated from the TypeScript contracts                                 |
| `tests/*.c(pp)`           | Host tests, built with ASan+UBSan by `tools/test.ts`                            |
| `tests/reference/*`       | Retired C11 implementations kept as differential oracles                        |
| `tests/net/*`             | Loopback and scripted TLS peers shared by the network tests                     |
| `tools/`                  | Generators, the test runner and the toolchain probe                             |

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

| Component            | Status                   | Evidence                                               |
| -------------------- | ------------------------ | ------------------------------------------------------ |
| `scheduler.c/.h`     | C++23 (`src/scheduler`)  | Differential vs C11, three capacity sets; see below    |
| `wifi_recovery.c/h`  | C++23 (`src/recovery`)   | Differential vs C11 plus directed boundary script      |
| `state_sync.h`       | C++23 (`src/state`)      | Differential vs C11, golden vectors; one bug fixed     |
| `clock.h`            | C++23 (`src/clock`)      | Differential vs C11, compile-time calendar checks      |
| `automation`/`rules` | C++23 (`src/automation`) | Differential vs C11 with re-entrant callbacks          |
| `storage.h` diag     | C++23 (`src/diag`)       | Covered by the automation differential                 |
| `pool.h`             | C++23 (`src/pool`)       | Differential vs C11, host profile; 32/32 mutations     |
| `net/policy.h`       | C++23 (`src/policy`)     | Differential vs C11, 39/40 mutations (1 equivalent)    |
| `protocols.h`        | C++23 (`src/protocols`)  | Differential vs C11, host registry, Matter grid        |
| `sha256.h`           | C++23 (`src/sha256`)     | Differential vs C11, RFC vectors at compile time       |
| `hbus.h`             | C++23 (`src/hbus`)       | Differential vs C11; two bugs fixed                    |
| `storage.h` snapshot | C++23 (`src/snapshot`)   | Differential vs C11 under flash faults and tampering   |
| `capabilities.h`     | C++23 (`src/runtime`)    | Differential vs C11 in five target configurations      |
| `metrics.h`          | C++23 (`src/runtime`)    | Differential vs C11; degrade enum in `haus/degrade.h`  |
| `haus/camera.h`      | C++23 (`src/camera`)     | Differential vs C11; shared TS vectors at compile time |
| `admission.h`        | C++23 (`src/admission`)  | Differential vs C11 on embedded and host registries    |
| `diagnostics.h`      | C++23 (`src/health`)     | Differential vs C11 and nano-main's inline parse       |
| `net/mdns.h`         | C++23 (`src/mdns`)       | Differential vs C11, host profile; two fixes           |
| `net/http.c/.h`      | C++23 (`src/http`)       | Differential vs C11 over loopback sockets; two fixes   |
| `net/mqtt.c/.h`      | C++23 (`src/mqtt`)       | Differential vs C11 over TLS and plain sockets; fixes  |
| `partition.h`        | Stays in `firmware/nano` | ESP-IDF adapter for the snapshot flash and NVS (§6.1)  |
| Everything else      | C11 in `firmware/nano`   | Next: `hap`, the LAN drivers, `kitsune`                |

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

### State cache and delta codec evidence

- `haus/state.hpp` writes frames through a bounded `Writer` and parses untrusted frames
  through a `Reader` that cannot index past its span. `decode` returns
  `std::expected<Frame, DecodeError>`; the C ABI collapses that to `bool` and writes its outputs
  only on success.
- Fixed while porting: the C11 encoder cleared each endpoint's dirty bits as it wrote the
  endpoint, then dropped the whole frame when a later endpoint did not fit. Those changes were
  never sent. The C++ encoder is atomic: on overflow it returns 0 and leaves the cache
  untouched.
- `tests/state.cpp` checks the port against the C11 code (300 seeds × 2,000 operations, at the
  64×8 host layout and the 24×4 ESP32 layout). Cache updates and frame bytes must match. The
  decoder verdicts are also compared on about 130,000 random and near-valid frames, and on every
  truncation and bit flip of an encoder frame. On each overflow (about 6,000–9,000 per run) the
  test confirms the reference lost bits and the port kept them, then resynchronises.
- Thirteen golden vectors fix the verdicts (empty frame, endpoint id 0, trailing byte, six-byte
  varint, `UINT32_MAX` revision, too many endpoints, …). Varint length, endpoint count, trailing
  bytes, stale ordering, edge handling and zigzag mutations all fail the tests; zigzag already
  fails the compile, through a `static_assert` round trip.
- Object text is larger than the C11 header code (xtensa 1,261 B vs 1,035 B, riscv 1,402 B vs
  1,186 B): the bounded reader/writer and the atomic encode. Current images call only
  `haus_state_cache_init`, and `--gc-sections` drops the rest.

### Clock evidence

- `haus/clock.hpp` is constexpr throughout. `src/clock/clock.cpp` proves at compile time the
  epoch weekday, floor division before 1970, the 2000-02-29 leap day, the Central European 2026
  spring transition (01:59:59 → 03:00:00) and its gap, the UTC+14 offset limit, and the
  sync → drift → expiry life cycle of trusted wall time.
- `tests/clock.cpp` compares it with the C11 header code on 800,000 instants and zones (±3,000
  years, valid and invalid offsets and DST windows, instants near transitions), every minute of
  each transition day for spring gaps, 600,000 random clock events (syncs inside and outside
  the trusted window, uptime going backwards, expiry, loss) and all 537,600 schedule inputs.
  Directed edges cover the first and last DST second, the trusted window ends and the exact
  maximum sync age.
- Mutations of the maximum-age edge, DST end, sync window, `ntp_lost`, weekday origin, weekday
  mask, gap end and offset limit all fail it (the gap end fails the compile).
- Object text: xtensa 1,821 B vs 1,509 B. `main-esp32` grows by 272 B (706,640 B): before, the
  header-inline functions were inlined into `app_main` and `haus_auto_tick`. Now three small
  predicates with two callers each (`wallTrusted`, `wallUtc`, `tzValid`) stay out of line.

### Rule engine evidence

- `haus/rules.hpp` (validation, arena pools, conditions, dedup, history, queue) and
  `haus/automation.hpp` (runs, modes, cascades, triggers, time tick) form one engine. It works
  on the fixed C struct and on `haus::automation::Host`, whose tables are sized at runtime
  (rule slots and pool offsets stay 16-bit, so indexed tables cap at 65,535). The diagnostics
  ring moved with it (`haus/diag.hpp`, `src/diag`); `storage.h` includes `haus/diag.h`.
- Commands may call back into the engine, so the port keeps the C engine's order of table reads
  around every callback. `tests/automation.cpp` runs the C ABI build, the host profile and the
  C11 engine on 200 seeds × 2,000 operations at both layouts. Rules are random, about one in
  twelve invalid, and up to 120 ids overflow the pools. Command results vary, commands cascade
  into state changes, and rules are sometimes registered, cancelled or unregistered from inside
  a command. Clocks start near both 2026 DST changes. After every operation each table entry,
  the diagnostics ring, the commands sent and the device state must match. Seeds that use
  queued mode (one in three) compare the two C++ builds with each other and check two queue
  invariants: queued triggers stay contiguous in arrival order, and none waits without an
  active run of its rule.
- Directed scenarios cover the exact dedup window end, cascade depth 8, `max_parallel` equal
  to the run table, replacement in an exactly full pool, the per-rule queue limit, and
  cancelling one rule while another has queued triggers. A 3,000-rule host fills its pools,
  compacts them and runs 64 parallel runs.
- 29 of 32 mutations fail the test. The other three cannot be reached: the step budget (a rule
  runs at most 481 steps, the budget is 512), the `>=` at a spring-forward gap (a nonexistent
  minute is never the current one), and the active-run check before dequeueing (a run of the
  queued rule has just finished, and replacing a rule cancels its runs).
- Queued mode, fixed after the faithful port: the C engine dequeued by array position, so a
  slot freed by another rule let a later trigger start first (1, 3, 6, 5). A dequeued trigger
  whose conditions failed also left that rule's remaining triggers waiting with no run to
  release them. Queued triggers now stay in arrival order, and a refused one is recorded and
  hands its turn to the next. Directed tests require the new results from both C++ builds
  and the old ones from the C engine.
- `main-esp32`: 706,464 B, 176 B below the clock slice and 96 B above the all-C11 image. Engine
  text shrank, and the clock's C entry points that only the engine used are now dropped by the
  linker.

### Bounded resources evidence

- `haus/pool.hpp` holds the commissioning scratch blocks, the commissioning/BLE lifetime, the
  connection pool, reconnect backoff and the streaming JSON value extractor. Blocks and
  connections are generic over their storage; `haus/host/pool.hpp` sizes both at runtime. The
  JSON extractor is generic over the value buffer. Released blocks are cleared with volatile
  stores, which the optimizer must keep.
- `tests/pool.cpp` runs the C ABI build, the host profile and the C11 code on 100 seeds of
  random operations per part (840,000 in all). It compares every result and field, block
  contents included, so a missing zeroization fails. Structures start full of garbage, so
  initialisation must clear every field. Connection times include ties and `UINT64_MAX`.
  Backoff bases go up to `UINT32_MAX`. JSON documents mix real key/value text with byte
  noise, arrive in random chunks and hit the 64-byte value and stream-length limits. A
  256-byte value buffer must find the same value wherever both buffers hold it.
- All 32 mutations fail, many at compile time against the `static_assert`s in
  `src/pool/pool.cpp`.

### Policy and protocols evidence

- `haus/policy.hpp` decides which addresses and capabilities a hub may use and formats
  addresses; `haus/protocols.hpp` holds the device registry (host profile in
  `haus/host/protocols.hpp`), HAP TLV8 validation and lookup, and the Matter controller
  admission model. Formatting no longer calls `snprintf`, but truncates and counts exactly as
  it does, which the differential checks byte for byte. A prefix longer than 128 bits now
  matches nothing instead of reading past the address.
- `tests/protocols.cpp` draws addresses around every boundary the policy draws: RFC 1918 edges,
  0/8 and 224/3, link-local with and without a scope, ULA neighbours, mapped and nearly-mapped
  IPv4, near-loopback, multicast, and addresses one bit away from an authorized prefix. Policies
  are random, with prefixes of any length that may cover multicast. The registry starts from
  garbage and compares stable-id bytes past the terminator. TLV8 buffers are cut, padded and
  corrupted. The Matter model is compared on a 46,000-case grid around every threshold.
- 39 of 40 mutations fail. The survivor is equivalent: the 0/8 and 224/3 early exit of the IPv4
  check, since every such address reaches the final "not private" answer anyway.
- Unknown protocol values must stay within the enum's range (0..31); C++ does not allow others.

### Digest and HBus evidence

- `haus/crypto/sha256.hpp` holds SHA-256, HMAC-SHA256 and HKDF-SHA256 (outputs of at most 64
  bytes), constexpr and heap-free. `src/sha256/sha256.cpp` checks the FIPS 180-2 examples,
  RFC 4231 cases 1-4, 6 and 7 and RFC 5869 cases 1 and 3 at compile time; the test adds the
  million-`a` vector. `haus/crypto/secure.hpp` holds the zeroization and constant-time comparison
  that the pool now shares. Trust domains moved to `haus/crypto/trust.h`.
- `haus/bus/hbus.hpp` holds HBus v2: CRC-16/CCITT-FALSE, COBS, per-session HKDF keys, truncated
  HMAC tags bound to the domain and both boot epochs, and the coprocessor supervisor. HBus has
  fixed protocol sizes, so there is no host profile.
- Two bugs found in the port and fixed:
  - an unauthenticated frame could decode with 272 payload bytes, 16 more than
    `HAUS_HBUS_MAX_PAYLOAD`, the extra bytes landing in the tag field. Such frames are now
    refused;
  - every handshake cleared the watchdog's reset count, and the watchdog only runs while
    online, so the count never passed one and `FAULTED` was unreachable. The count is now
    cleared by an accepted heartbeat or health frame and saturates.
- `tests/hbus.cpp` streams random messages in random pieces (empty and null pieces included)
  and compares whole contexts after every call. Keys straddle the block size; salts, infos and
  output lengths straddle the 64-byte bound. COBS inputs cover every zero density and output
  sizes around the exact need, with buffers over-allocated to catch writes past the stated
  capacity. Frames are corrupted, truncated, re-sealed with a valid CRC but a wrong tag,
  oversized, and unpacked under matching and mismatching sessions. Each supervisor operation
  starts all three implementations from the same state. The C11 result, with the watchdog fix
  applied, must equal the port's.
- Images shrink by about 1 KB (main-esp32 705,600 B, S3 704,960 B, P4 595,712 B): SHA-256 had
  been inlined into every unit that used it.
- 51 of 52 mutations fail: 40 at compile time, 11 in the differential. Two first survived (the
  exclusive timeout and the saturation); a directed check now covers each, and the generator now
  reaches both. The last is equivalent: an absent HKDF salt and 32 zero bytes give the same HMAC
  key.

### Snapshot store evidence

- `haus/storage/snapshot.hpp` holds the authenticated snapshot store: two alternating flash
  slots, an HMAC-SHA256 over the trust domain, the metadata and the payload, a commit trailer
  written last, wear limits (minimum interval, commits per hour) and authenticated backups. It is
  generic over a `Flash` concept; the C ABI adapts the callbacks of `haus_flash_ops_t`. The flash
  format is unchanged and now encoded explicitly in little-endian, so it no longer depends on
  the struct layout of the compiler; padding is written as zero.
- `HAUS_NVS_ENCRYPTION` now carries the NVS-encryption setting, so `layout.ts` checks that every
  unit agrees on the posture written into each header.
- One fix: when a flash read failed while a payload was being copied out, the bytes already
  copied stayed in the caller's buffer without authentication. They are now zeroized, as they
  were after a tag mismatch.
- `tests/storage.cpp` runs the C ABI, the C++ API and the C11 code against three flash
  simulators with the same injected faults (failed reads, writes and erases at a random call,
  torn writes that land part of their bytes, writes and erases that report success and do
  nothing) and the same tampering between operations (bit flips, erased slots, one slot replayed
  over the other, broken trailers, authentic slots forged with the store's key that break one
  rule). Writes program like NOR flash. After every operation the results, stores, flash
  contents and sequence of flash calls must match; outputs must match the C11 output with the
  read-error fix applied. A second build compiles NVS encryption in.
- Images grow by about 1.1 KB (main-esp32 706,688 B, S3 706,064 B, P4 596,976 B): the store is now
  one out-of-line copy with the explicit encoding instead of code inlined into `main.c`.
- 42 of 42 mutations fail, every one in the differential and 23 also at compile time. Four first
  survived the differential (the generation-zero check, the trailer magic, the exact end of the
  wear window, the generation recheck after a commit). The simulator now forges slots with the
  store's own key, breaks trailers, lies about writes and erases, and moves the clock onto the
  window edge; directed compile-time checks cover the same cases.

### Capability and metrics evidence

- `haus/runtime/capabilities.hpp` holds the product sheet of each hardware profile as a constexpr
  table and the `haus.caps.v1` writer; `haus/runtime/metrics.hpp` holds the heap thresholds, the
  degradation tier they select, what each tier admits and the per-stage memory profile.
  `HAUS_TARGET_PROFILE` names the profile of a build, so `layout.ts` checks that every unit
  agrees on it.
- The descriptor's rule and device limits are now the capacities the build compiles
  (`HAUS_MAX_RULES`, `HAUS_STATE_MAX_ENDPOINTS`) instead of a second copy of the sheet. On every
  target they are equal, which the unit asserts at compile time; on hosts the C code advertised
  96 rules and 24 devices while the engine held 192 and 64.
- The JSON writer now refuses a product or chip string that would need escaping, and a missing
  string or mask, where the C code wrote the string unescaped or dereferenced null. When the
  document does not fit, the whole buffer is cleared instead of holding a truncated document.
  `HAUS_CAPS_JSON_MAX` (320 bytes) is proven at compile time to hold every profile with every
  flag and limit at its maximum.
- `tests/runtime.cpp` runs in five configurations (host, ESP32, ESP32-S3, ESP32-P4 with a C6 or
  a C5 coprocessor). It compares the descriptor with the C11 profile, random documents (strings
  with quotes, backslashes, control and high bytes; every buffer size from 0 to 420), and random
  metrics around each threshold with profile records and release checks after every step.
- Images grow by about 1.1 KB more (main-esp32 707,760 B, S3 707,152 B, P4 598,160 B): the
  writer that refuses unescaped strings replaces one `snprintf` call.
- 39 of 42 mutations fail. Three are equivalent: the C5 and C6 Mini profiles have the same
  design mask in the generated registry, and two boundary changes give the same result at the
  boundary. The rule count of the product sheet is read only by the compile-time check, which
  catches a change to it. A redundant overflow flag found this way was removed.

### Camera classification and admission evidence

- `haus/camera.hpp` holds the camera workload classifier, the twin of
  `packages/core/src/capabilities/camera.ts`, over string views; `haus/runtime/admission.hpp`
  holds the admission gate, generic over the registry, so the host registry runs the same gate.
  The generated vectors that the TypeScript test runs (19 evidence records, 9 advertisements) are
  now also proven at compile time in `src/camera/camera.cpp`, so the native build fails when the
  two classifiers diverge.
- One difference: an evidence list whose pointer is null while its count is not now counts as
  absent; the C code read through the null pointer.
- `tests/admission.cpp` draws evidence around what the classifier recognises (listed and
  neighbouring identifiers, HAP services in short and UUID form in any case with padding, DNS-SD
  types with `.local`, trailing dots and whitespace, null entries) and runs admission on
  registries filled past capacity under random policies, designs, addresses and stable ids. The
  C ABI, the C++ API on the host registry and the C11 code must agree on every result, signal
  and registry slot.
- 440,000 operations a run (400 seeds) raise every signal; about 56,000 admissions are camera
  refusals and 3,800 succeed. Of 38 mutants of the classifier and gate, 34 fail the static_asserts
  or the differential. The other four are equivalent: stripping the UUID base from a text that is
  only the base, a span over a null list, HomeKit category 0, and a `ci` above `INT32_MAX` (it
  wraps negative and is ignored either way).

### Health frame evidence

- `haus/runtime/health.hpp` holds the health frames that nano-main and its network coprocessor
  exchange over ESP-Hosted peer data: the request, the reply (formerly
  `components/diagnostics.h`) and its decoding, which nano-main did inline with `memcpy` of
  native integers. The port writes and reads the correlation bytes and the heap little endian on
  every host. The bytes are the same on the little-endian ESP chips, and the host tests no longer
  depend on the host byte order.
- `schemas/health.json` and its generator `tools/health.ts` moved from `firmware/nano`, so the
  core does not depend on firmware; `haus/health.h` is generated next to the capability headers.
  The network coprocessor image compiles only `src/health` from the native core.
- `tests/health.cpp` compares the C ABI, the C++ API and the C11 code on 400,000 operations:
  frames of every size around the expected one, any version byte, zero and nonzero nonces, and
  outputs prefilled so that a refused call that writes anything fails. 18 of 18 mutants are
  caught.

### mDNS evidence

- `haus/net/mdns.hpp` holds the RFC 6762 / 6763 query builder and the response parser for
  untrusted packets. The parser writes into a `Sink`. The embedded record
  (`haus_mdns_service_t`: names of 95 characters, 8 TXT items, 4 addresses) and the host profile
  (`haus/host/mdns.hpp`: whole names, keys and values, runtime limits) run the same code.
- Two fixes:
  - A name that ran off the end of the packet after a compression pointer, without a root label,
    was accepted. It is now malformed, like a name that does so without a pointer.
  - TXT keys are found ignoring ASCII case (RFC 6763 §6.4). Before, a device advertising `CI`
    instead of `ci` was not found by a lookup for `ci`.
- `tests/mdns.cpp` generates responses with every record kind and the faults a hostile sender
  can send: pointer loops and chains, pointers past the end or forward, reserved label types,
  overruns, unrooted names, wrong lengths and counts, flipped bytes and truncation. The C ABI, the
  embedded and host C++ paths and the C11 code with the name fix applied must agree. When the fix
  changes no name, that fixed oracle must equal the C11 parser byte for byte. The host profile
  must keep everything the record keeps, and more.
- 240,000 operations a run (400 seeds): about 20,000 packets parse and 40,000 are refused;
  2,500 are changed by the name fix. 35 of 38 mutants are caught. Two survivors are equivalent:
  a final capacity check in the query builder that its label loop makes unreachable, and a
  question check one byte short, after which the record loop ends with the same result. The
  third was a null check in the TXT wrapper that the span helper already makes; it was removed.
- nano-main does not parse mDNS yet, so its images are unchanged in size.

### HTTP evidence

- `haus/net/http.hpp` formats request heads, parses responses, runs one exchange over any byte
  stream and builds the WLED and Shelly bodies and paths. Buffers are spans: the embedded record
  keeps 4,095 body bytes, and `haus/host/http.hpp` reads responses of any configured size.
- Sockets moved behind the network I/O interface (`haus/platform/net.h`), implemented by
  `platform/posix/net.cpp`. The policy check stays in the portable `haus_net_tcp_connect`, so an
  adapter cannot skip it. `hap`, `mqtt`, `tuya_lan`, `lan_drivers` and `kitsune` keep calling the
  same C functions.
- Two fixes:
  - The status was read with `atoi`. A status such as `4294967496` overflowed `int` and was
    accepted as 200. A status is now refused unless its value is in 100..599.
  - A method, path or content type with CR, LF, spaces or other control characters, or a method
    that is not a token, went into the request head as it was, so it could add headers. Such a
    request is now refused before connecting.
- A refused response leaves the record zeroed, where the C code could leave a status and a body.
  No caller reads the record after a failure.
- `tests/http.cpp` runs the C ABI, the C++ API with embedded and host buffers, and the C11 code
  side by side. Parsing and formatting run on generated inputs, and full requests go over real
  loopback connections. A scripted TLS peer replays responses in chunks, with errors, early ends
  and refused sends. The WLED and Shelly calls go to a loopback server on a thread, over IPv4 and
  IPv6. Socket timeouts are read back from the connections.
- 125,200 operations a run (400 seeds), about 3,000 of them full requests. Of those, 2,700
  statuses would wrap into range in `atoi`, and 480 requests the C code sent with an unsafe head
  are refused. 39 of 44 mutants are caught. One of them, a stream that claims more bytes than it gave, is caught only by the compile-time checks. The other five are equivalent: a byte the terminator overwrites anyway, a length check that 11 bytes cannot reach, a header end that is never a space, a zero-size read that ends the stream either way, and a port-0 check that `connect` repeats.
- The fixtures that link the native library still pass over real sockets: WLED, Shelly,
  HTTP/HTTPS and MQTT/MQTTS in `protocols_e2e`, HAP in `hap_matter_e2e`, and the 12 LAN drivers in
  `integrations_e2e`.

### MQTT evidence

- `haus/net/mqtt.hpp` builds CONNECT, PUBLISH and SUBSCRIBE into spans, reads packets, parses
  PUBLISH and runs the client exchanges over any byte stream. The C record keeps its 1 KiB
  buffers; `haus/host/mqtt.hpp` sends and receives packets of a configured size through the
  same code.
- Fixes:
  - A PUBLISH that came while the client waited for a PUBACK, SUBACK or PINGRESP failed the call
    and was lost. A broker that echoes a QoS 1 publish to a subscribed client may send it before
    the acknowledgement. The client now keeps one such message, acknowledges it and gives it to
    the next poll. One that comes while another is held is dropped, counted in `dropped` and not
    acknowledged.
  - A packet larger than the 1 KiB buffer stayed in the stream, and its payload was read as the
    next packets, which could turn a large retained message into packets the broker never sent.
    Such a packet is now read and discarded. A message whose topic or payload does not fit the
    record is dropped whole and counted; the C code cut payloads over 512 bytes silently.
  - A packet cut short, a length longer than four bytes, a malformed PUBLISH, a NUL in a topic,
    or a PUBLISH at QoS 2 or 3 (the client subscribes at QoS 0 and 1) now closes the connection,
    as MQTT 3.1.1 requires. The C code kept reading a stream that was out of step, and took a
    QoS 2 packet id for payload.
  - Refused before anything is sent: a password without a user name (MQTT-3.1.2-22), a topic
    that is empty or has wildcards, a filter invalid by §4.7.1, a NUL, and a payload length with
    no payload (the C code sent what was on its stack). A CONNECT that does not fit is refused
    before connecting, and a packet id is used only by a packet that is sent.
- The POSIX adapter sends with `MSG_NOSIGNAL` (Linux, lwIP) or sets `SO_NOSIGPIPE` (Darwin), so
  a send to a peer that closed fails instead of raising SIGPIPE in a host process.
- `tests/mqtt.cpp` runs seeded broker sessions on the C ABI, the C++ host session and the C11
  client. A session is a connect and up to ten calls with the broker's bytes for each, replayed
  through a scripted TLS peer in chunks of 1, 1–7 or 4,096 bytes. One in twelve also runs over a
  plain loopback socket to a broker thread and must behave the same. Where the client corrects
  the C code, the session says what it must return and send, and the C client reads the stream
  it would have needed to agree. One session in eight breaks the socket after a random number of
  bytes. Large host sessions carry topics of up to 4,000 bytes and payloads of up to 60,000.
- 9,000 sessions a run (300 seeds): 35,152 calls and 7,696 messages. Of them, 448 also run over
  plain sockets, 4,622 on the host session, 1,026 with send failures and 988 with packet ids
  that wrap past 65,535; 300 more are large host sessions. Corrections counted in a run: 1,058
  CONNECTs refused, 709 invalid topics, 400 invalid filters, 410 NULL payloads, 172 packet ids
  the C code used without sending, 888 messages held through an acknowledgement, 1,703 dropped
  whole and 749 connections ended. A session must also leave no socket open.
- All 55 mutants are caught. Three of them only by the compile-time checks: the length-byte
  count at 127 and 16,383 bytes and the frame size check, which matter only when a packet fills
  the output buffer exactly.
- `protocols_e2e` still passes over MQTT and MQTTS against its loopback broker.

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
  (`haus/net/mqtt.h`). Little-endian helpers
  shared by the formats are in `haus/wire/le.hpp`.
- `build.sh` and the Matter experiment copy every native header, every `src/<unit>/<unit>.cpp`
  and the `platform/posix` adapters into the IDF project; `main/CMakeLists.txt` globs the units, so a new unit needs no script edit.
- Host C fixtures link `libhaus.a` from `tools/lib.ts`, units and POSIX adapters (plain, `--sanitize` for ASan/UBSan, or
  `-DHAUS_EMBEDDED_COMPACT` for the compact rule-engine layout).
  The units reference nothing from the C++ runtime, so `cc` links them.
- Native host tests run with ASan, and UBSan set to abort on its first report
  (`-fno-sanitize-recover=undefined`).

## Rules

- A C ABI header stays C11-compatible: it holds only POD structs and `extern "C"` functions.
- The algorithms take spans and concepts. They never call ESP-IDF, FreeRTOS or OS APIs; clocks
  and callbacks come in from the caller (§6.1).
- When a C11 component moves here, its old implementation becomes a differential oracle under
  `tests/reference` until no consumer depends on its behaviour. Two production implementations
  of one algorithm do not coexist.
