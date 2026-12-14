# Phase 78 implementation checkpoint

Persistent recovery record for Phase 78 (unified native Hub). Update after each significant
step. Final report will be `docs/history/2026-12-14-phase78-unified-native-hub.md`.

- **Branch:** `phase78` (from `main` at `45fd98a8`). CI `build.yml` runs on `main`, tags and PRs
  only, so WIP pushes to `phase78` do not start the full matrix.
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

## Next actions

1. Commit and push slice 78.2.
2. Firmware CI inventory coverage check (§55.4); camera admission control (§51).
3. C++23 native core extraction (scheduler, state sync, recovery, automation) with C ABI and
   differential tests; embedded storage; embedded HTTP/WS API; real `esp_matter` in nano-main.
4. Final verification: full `pnpm check`, all firmware targets via `cli.ts`, budgets.
