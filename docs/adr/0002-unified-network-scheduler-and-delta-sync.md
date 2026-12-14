# ADR 0002: Unified Network Scheduler, Field-Level Delta Sync & Autonomous Network Recovery

- **Status:** Accepted (Phase 77 · 2026-12-14)
- **Context:** Audit of HAUS runtime components revealed concrete runtime bottlenecks while Flash/RAM footprints were already optimized in Phases 74–76.1:
  - 8+ independent fixed-interval `setInterval` polling/reconcile loops across `apps/hub` (`HaIntegrationEntities`, `HubTuyaService`, `HubNetworkService`, `LanDiscoveryService`, `LanReconcileService`, `DiscoverySyncService`, `HubLiveService`) and `@haus/homekit` (`HomeKitController`), causing redundant socket wakeups, polling during healthy push subscriptions, and Cloud polling during WAN outages.
  - Full-state object serialization in `LiveDevicePublisher.publishState(endpointId, fullState)` (`apps/hub/src/home/readings.ts`, `commands.ts`) on every single property change rather than delta-only updates with monotonic revisions and replay.
  - Coarse `endpointId`-only indexing in `LocalAutomationEngine` (`packages/core/src/automation/engine.ts`), evaluating unrelated rules on multi-capability endpoints whenever high-frequency telemetry properties update.
  - Missing C11 unified scheduler, compact binary delta codec, and autonomous "never give up" Wi-Fi/Network recovery FSM in `firmware/nano`.

## Decision

1. **Extend existing scheduling and queue primitives rather than inventing a parallel orchestrator.**
   - Introduce `@haus/core/scheduler` (`packages/core/src/scheduler/`) unifying priority scheduling, independent transport lanes, demand-aware single-flight coalescing (`requestStateRefresh`), adaptive polling tiers, subscription health/fallback, field-level `UnifiedDeviceStateCache` + bounded `DeltaReplayLog`, shared `UnifiedDiscoveryCoordinator`, and `AutonomousNetworkRecoveryManager`.
   - Keep `EntityActionQueue.runCoalesced`, `coalesceHausActions`, `EndpointReadings`, and `LiveDevicePublisher` as the integration boundary; route `HomeCommands`, `EndpointReadings`, `LiveDevicePublisher`, Hub commissioning loops, and `HomeKitController` ticks through this shared core.
2. **Independent transport lanes prevent head-of-line blocking.**
   - Separate concurrent execution queues per transport lane (`lan`, `cloud`, `matter`, `hap`, `mqtt`, `ble_hosted`, `discovery`) with bounded queues, 8 priority levels, EDF deadline tie-breaking, anti-starvation ageing, and per-integration/device quotas. Slow or failing Cloud APIs cannot stall local LAN, Matter, HAP, or safety commands.
3. **Field-level delta sync with backward-compatible `protocol: 1` envelopes.**
   - Track `reported`, `desired`, `optimistic`, `availability`, `stale`, monotonic `rev`, and `source` per capability field, preserving edge-triggered events (`button`, `press`, `motion_event`).
   - Emit `stateDeltas` + `revisions` alongside gap-recovery replay (`sinceRevision`) while keeping `stateChanges` compatible for existing clients during incremental rollout.
4. **Fine-grained `(endpointId, canonicalProperty)` automation indexing and loop protection.**
   - Index `LocalAutomationEngine` triggers by both endpoint and canonical capability (`power` <-> `on_off`) with wildcard support and bounded self-feedback protection.
5. **Autonomous "Never Give Up" Wi-Fi/Network Recovery & Domain Separation.**
   - Implement the 11-state recovery FSM (`DISCONNECTED` .. `PROVISIONING_REQUIRED`) in both TypeScript (`@haus/core/scheduler`) and C11 (`firmware/nano/components/net/wifi_recovery.c`): infinite jittered exponential retry on recoverable disconnects, L1–L4 escalation (reboot strictly guarded against active OTA and reboot storms, never wiping credentials/fabrics/pairings), strict separation of WAN outage from Wi-Fi/LAN recovery, and staggered 7-stage post-reconnect recovery with stale-command TTL filtering.

## Consequences

- Opening multiple Desktop/Mobile/Cloud consumers shares a single in-flight poll/subscription instead of multiplying physical device traffic.
- WAN outages suppress external cloud traffic while keeping LAN/Matter/HAP/local automations operational at 0 ms local control degradation.
- C11 firmware shares the exact same priority/recovery semantics in fixed-size static arenas with zero `malloc` in hot loops.
