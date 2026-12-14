# ADR 0003: Canonical Capability Registry, Shared Native Core and Contract Codegen

- **Status:** Accepted (Phase 78 · 2026-12-14)
- **Context:**
  - Every HAUS Hub (Nano, Mini, Air, Pro, Max, DIY) must be a full standalone Hub and cluster member,
    yet Hubs differ by radios, memory, compute and media ability. Before Phase 78 each layer
    described "what this Hub can do" separately: `/api/status` hard-codes seven feature flags
    (`apps/hub/src/status/status.service.ts`), helper features use `helperFeatureNames`
    (`packages/core/src/helper-protocol.ts`), cluster roles use `ControllerCapability`
    (`packages/core/src/cluster/types.ts`), and Nano firmware reports ad-hoc booleans in
    `haus.caps.v1` (`firmware/nano/components/capabilities.h`). These lists already drift.
  - Clients decided visibility from product names or HA mode, not from what the connected Hub
    actually runs; the Hub did not refuse requests for features it cannot serve.
  - Firmware C sources live only under `firmware/nano/`; TypeScript and C contracts are kept in
    step by hand.

## Decision

1. **One canonical capability registry** in `@haus/core/capabilities`
   (`packages/core/src/capabilities/registry.ts`). Each row is `[code, id, weight, requires,
title]`. Codes are stable, append-only, never reused (`RETIRED_CAPABILITY_CODES`), and fit
   `uint16`. Ids are dotted lowercase/camel paths. `requires` forms an acyclic graph checked by
   `validateCapabilityRegistry`. Weights (`control`, `compute`, `media`) express what a Hub class
   can ever host.
2. **Manifest, not flags.** A Hub publishes a `haus.capabilities.v1` manifest: hub descriptor
   (hubId, marketing `productModel`, firmware/api/protocol versions), one entry per capability
   with a state (`available`, `unavailable`, `unconfigured`, `delegated`, `client-assisted`,
   `not-compiled`, `hardware-missing`, `unsupported`), optional provider, limits and reason, and
   a revision (first 128 bits of SHA-256 over canonical capabilities+limits). The revision is a
   change marker only; trust comes from the authenticated session that carries it.
3. **Derivation order** (`buildCapabilityManifest`): hardware facts decide what can ever run
   (`hardwareLimit`: radios, MCU vs OS, media ability, PSRAM for WASM); runtime reports decide
   what runs now; dependency closure downgrades dependants (permanently absent requirements
   propagate their permanent state, transient ones yield `unavailable`); authenticated cluster
   state may mark gaps `delegated` to a named Hub. Product names never enter the derivation.
4. **Server-side enforcement.** Hub controllers declare `@RequireCapability(...)` and
   `CapabilityGuard` refuses with HTTP 409 `capability_unavailable`, the missing ids and, when
   one cluster Hub covers them, `delegateTo`. Hiding UI is never the only protection.
5. **Negotiation.** `GET /api/auth/identity` (unauthenticated) carries only
   `{ schema, schemaVersion, revision }`; the full manifest is `GET /api/capabilities`
   (authenticated, `ETag` = revision, `304` on `If-None-Match`). The live channel publishes
   topic `capabilities` when the revision moves. Clients recheck on reconnect, foreground,
   update and cluster change. Parsers keep unknown ids, map unknown states to `unavailable`,
   and reject newer schema versions, duplicates and malformed records.
6. **Shared native core package `@haus/native`** (`packages/native/`): `include/` (public C ABI),
   `src/` (C++23 implementation), `generated/` (codegen output, committed), `bindings/{node,wasm}`,
   `platform/{esp-idf,posix,windows}`, `tests/`, `benchmarks/`, `tools/`. TypeScript stays the
   source of truth for wire contracts; `tools/caps.ts` generates `haus/caps.h` (C11 macros and
   per-target design masks) and `haus/caps.hpp` (C++23 `enum class Capability : uint16_t`,
   `Mask`, `consteval` registry consistency check). Generation is deterministic; `--check`
   fails CI on stale output. Firmware build scripts copy generated headers into the ESP-IDF
   component tree.
7. **Masks** are little-endian bitsets indexed by code (bit `code` of byte `code / 8`), hex
   encoded lowercase on the wire, bounded to 8 KiB, so new codes extend masks without breaking
   old readers.

## Consequences

- One vocabulary from firmware to mobile UI; Nano firmware now reports `capSchema` and its
  generated design mask in `haus.caps.v1`, cross-checked against TypeScript by tests.
- Adding a capability is an append-only registry row plus regeneration; reordering or reusing
  a code is rejected by tests and the C++ `static_assert`.
- Existing `/api/status` features remain for compatibility until clients migrate.
- Probe mappings on the full Hub reflect mounted providers and configuration, not live device
  health; deeper runtime health reports are follow-up work per domain.
- C++23 is the native baseline (ESP-IDF v5.5.4 GCC 14.2 and Apple clang 21 both build it);
  C++26 only where a toolchain is confirmed. Embedded profile: no exceptions/RTTI in hot paths,
  bounded allocation; the C ABI stays stable across both.
