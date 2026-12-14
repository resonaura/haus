# ADR 0001: Unified HAUS Integration Catalog & Multi-Provider Consolidation

- **Status:** Accepted (Phase 76 · 2026-12-14)
- **Context:** HAUS already operates an existing integration ecosystem spanning Home Assistant Core manifests (`packages/ha/src/catalog`), Apps/Bridge manifests (`packages/apps/src/catalog.ts`, `bridge-catalog.ts`), Kitsune ecosystem plugins (`packages/kitsune/src/catalog`, `hacs/update-types.ts`), Hub commissioning entries (`apps/hub/src/commissioning/catalog.controller.ts`, `entry-helpers.ts`), and shared UI transport types (`packages/core/src/transport/integrations.ts`). However, native HAUS integrations (Linux Hub, embedded Nano/Mini C11 drivers, declarative `haus.driver.v1`, WAMR) had no first-class representation inside this catalog, causing ecosystems such as Govee (`govee`, `homebridge-govee`, `govee2mqtt`) and Xiaomi (`xiaomi_home`, `xiaomi_miot`, `xiaomi_miio`) to appear as fragmented entries or parallel hacks.

## Decision

1. **Extend the existing catalog; do not create a second Integration Store.**
   - Extend `AppRuntimeType` (`packages/apps/src/catalog.ts`) with `'native' | 'embedded_native' | 'declarative_v1' | 'wasm'`.
   - Extend `IntegrationRuntimeType` (`packages/core/src/transport/integrations.ts` & `apps/hub/src/commissioning/entry-helpers.ts`) with `'haus_native' | 'embedded_native' | 'declarative_v1' | 'wasm'`.
   - Group multi-provider ecosystems under one canonical logical integration ID via `FAMILY_MAP` (`govee`, `tuya`, `xiaomi`, `sonoff`, `meross`, `tplink`, `shelly`, `wled`, etc.) while keeping legacy provider IDs selectable and migratable without breaking installed entries, device IDs, rooms, or automations.
2. **Separate Logical Integration from Implementation Providers.**
   - Canonical metadata (`packages/core/src/integrations/{schema,catalog,regional}.ts`) is the Single Source of Truth for identity, upstream provenance (pinned repo, commit/release, SPDX license), OEM aliases, regional recommendations across 40 countries, Matter/HomeKit overlaps, verification status, and per-provider capability requirements.
   - Provider selection (`resolveIntegrationProvider`) evaluates node capabilities (`runtimes`, `ble`, `internet`, `controllers`, memory/flash budgets) dynamically — never hardcoded hub model checks. In particular, Haus Nano profiles (`ble: false`) never select BLE-only providers.
3. **Generate compact embedded artifacts from the same source of truth.**
   - `firmware/nano/tools/catalog-gen.ts` generates `firmware/nano/generated/drivers.h` (compile-time driver bitmasks, minimal discovery fingerprints, regional profile flags) so full multi-thousand-device catalogs stay on Hub/Desktop/Mobile/Backend and never bloat WROOM-32 flash or RAM.
4. **Strict upstream & licensing discipline.**
   - Only ecosystems backed by a verified Home Assistant Core, HACS, or explicitly approved existing HAUS reference enter the user-facing catalog. Candidates lacking verified upstream implementations are recorded exclusively in the audit exclusion list with status `NO_UPSTREAM_INTEGRATION`.
   - Source licenses (e.g., MIT/Apache-2.0/GPL-3.0 vs Xiaomi's non-commercial HA-only `ha_xiaomi_home` license) and third-party Cloud API authorization (`AUTHORIZATION_REQUIRED` for HAUS-owned Tuya/Xiaomi client credentials) are tracked separately.

## Consequences

- Existing `/api/catalog/integrations`, `AppCatalog`, `HaRuntimeCoverage`, `use-integrations-data.ts`, and installed Hub entries remain backward-compatible.
- Govee consolidates into one logical `govee` integration with `haus_native` / `embedded_native` providers while preserving safe migration and alias handover from legacy `govee2mqtt` and `homebridge-govee`.
- Xiaomi consolidates under canonical `xiaomi` with clean-room OAuth 2.0 + MIoT native core preferred over legacy `xiaomi_miot`, while keeping migration compatibility and explicit API authorization gating.
