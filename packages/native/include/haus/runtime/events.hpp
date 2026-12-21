/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Compact indexed automation trigger lookup, bounded state-event ingress queue, and explicit
 * overflow reconciliation for haus_hub_t (Wave 2E.1).
 *
 * Design invariants:
 * - Zero change to haus_auto_engine_t struct layout (preserves C ABI & differential oracles).
 * - Lazily allocated index (0 B when idle/no rules; auto-freed when all rules are deleted).
 * - O(log T + k) sorted lookup on (endpoint_id, property_id) instead of scanning all 96/192 rules.
 * - Bounded 16-entry FIFO event ring with explicit overflow counters, diagnostics, and bounded
 *   HAUS_EXEC_OP_RECONCILE scheduling via the Wave 2D async scheduler (never silent loss).
 */

#pragma once

#include "haus/automation.hpp"
#include "haus/runtime/alloc.hpp"
#include "haus/runtime/io.hpp"

#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>

namespace haus::hub_detail {

inline constexpr std::uint32_t kMaxDrainBatch = HAUS_EVENT_QUEUE_CAP * 2U;

inline void maybeFreeEventRing(haus_hub_t &h) {
    if (h.event_ring == nullptr) return;
    if (h.event_ring->count == 0U && h.event_ring->overflow_dev_count == 0U && !h.event_ring->overflow_all_devices &&
        !h.event_ring->overflow_matter) {
        std::free(h.event_ring);
        h.event_ring = nullptr;
    }
}

inline haus_event_ring_t *ensureEventRing(haus_hub_t &h) {
    if (h.event_ring == nullptr)
        h.event_ring = static_cast<haus_event_ring_t *>(std::calloc(1U, sizeof(haus_event_ring_t)));
    return h.event_ring;
}

inline bool trigEntryLess(const haus_auto_trig_entry_t &a, const haus_auto_trig_entry_t &b) {
    if (a.endpoint_id != b.endpoint_id) return a.endpoint_id < b.endpoint_id;
    if (a.property_id != b.property_id) return a.property_id < b.property_id;
    return a.rule_slot < b.rule_slot;
}

inline haus_auto_index_t *ensureAutoIndex(haus_hub_t &h) {
    if (h.automations.trig_used == 0U) {
        maybeFreeAutoIndex(h);
        return nullptr;
    }
    const std::uint32_t active = haus_auto_active_rule_count(&h.automations);
    if (h.auto_index != nullptr && !h.auto_index_dirty && h.auto_index->trig_used_snap == h.automations.trig_used &&
        h.auto_index->active_rules_snap == active) {
        return h.auto_index;
    }
    if (h.auto_index == nullptr) {
        h.auto_index = static_cast<haus_auto_index_t *>(std::calloc(1U, sizeof(haus_auto_index_t)));
        if (h.auto_index == nullptr) return nullptr;
    }
    auto &idx = *h.auto_index;
    std::uint16_t n = 0U;
    for (std::uint32_t i = 0U; i < HAUS_MAX_RULES; ++i) {
        const haus_rule_slot_t &slot = h.automations.rules[i];
        if (slot.in_use == 0U || slot.enabled == 0U) continue;
        for (std::uint8_t t = 0U; t < slot.trigger_count; ++t) {
            const haus_trigger_t &tr = h.automations.trig_pool[slot.trig_off + t];
            std::uint32_t ep = 0U;
            std::uint16_t prop = 0U;
            if (tr.kind == HAUS_TRIG_STATE) {
                ep = tr.u.state.endpoint_id;
                prop = tr.u.state.property_id;
            } else if (tr.kind == HAUS_TRIG_NUMERIC) {
                ep = tr.u.numeric.endpoint_id;
                prop = tr.u.numeric.property_id;
            } else {
                continue;
            }
            if (ep == 0U || n >= HAUS_POOL_TRIGGERS) continue;
            idx.entries[n++] = {ep, prop, static_cast<std::uint16_t>(i)};
        }
    }
    std::sort(idx.entries, idx.entries + n, trigEntryLess);
    std::uint16_t uniq = 0U;
    for (std::uint16_t i = 0U; i < n; ++i) {
        if (uniq > 0U && idx.entries[i].endpoint_id == idx.entries[uniq - 1U].endpoint_id &&
            idx.entries[i].property_id == idx.entries[uniq - 1U].property_id &&
            idx.entries[i].rule_slot == idx.entries[uniq - 1U].rule_slot) {
            continue;
        }
        idx.entries[uniq++] = idx.entries[i];
    }
    idx.count = uniq;
    idx.trig_used_snap = h.automations.trig_used;
    idx.active_rules_snap = active;
    h.auto_index_dirty = false;
    return h.auto_index;
}

inline std::uint32_t dispatchStateIndexed(haus_hub_t &h, std::uint32_t devId, std::uint16_t propId, std::int32_t prev,
                                          std::int32_t val, std::uint64_t seq) {
    if (devId == 0U || h.automations.trig_used == 0U) return 0U;
    ++h.event_stats.indexed_lookups;
    haus_auto_index_t *idx = ensureAutoIndex(h);
    if (idx == nullptr) {
        return haus_auto_dispatch_state(&h.automations, devId, propId, prev, val, seq);
    }
    if (idx->count == 0U) return 0U;
    const haus_auto_trig_entry_t key{devId, propId, 0U};
    const auto *begin = idx->entries;
    const auto *end = idx->entries + idx->count;
    const auto *it = std::lower_bound(begin, end, key, trigEntryLess);
    std::uint16_t slots[HAUS_MAX_RULES]{};
    std::uint16_t matchCount = 0U;
    for (; it != end && it->endpoint_id == devId && it->property_id == propId; ++it) {
        if (matchCount < HAUS_MAX_RULES) slots[matchCount++] = it->rule_slot;
    }
    std::uint32_t fired = 0U;
    for (std::uint16_t i = 0U; i < matchCount; ++i) {
        ++h.event_stats.rules_evaluated;
        fired += haus::automation::dispatchStateSlot(h.automations, slots[i], devId, propId, prev, val, seq);
    }
    return fired;
}

inline void recordOverflowDevice(haus_event_ring_t &ring, std::uint32_t devId, bool matter) {
    if (matter) {
        ring.overflow_matter = true;
        return;
    }
    if (devId == 0U) {
        ring.overflow_all_devices = true;
        return;
    }
    for (std::uint8_t i = 0U; i < ring.overflow_dev_count; ++i)
        if (ring.overflow_dev_ids[i] == devId) return;
    if (ring.overflow_dev_count < HAUS_EVENT_OVERFLOW_DEVS) {
        ring.overflow_dev_ids[ring.overflow_dev_count++] = devId;
    } else {
        ring.overflow_all_devices = true;
    }
}

// A failed recovery enqueue must not leave polling at its normal (possibly hours long) interval.
inline void retryPoll(haus_hub_t &h, std::uint32_t id, std::uint64_t now) {
    for (auto &p : h.sched.polls)
        if (p.in_use && (!id || p.endpoint_id == id) && p.next_due_ms > now) p.next_due_ms = now;
}

inline bool enqueueStateEventImpl(haus_hub_t &h, const haus_state_event_t &ev) {
    if (ev.kind != HAUS_STATE_EV_DEVICE && ev.kind != HAUS_STATE_EV_MATTER_ON_OFF &&
        ev.kind != HAUS_STATE_EV_MATTER_ATTR)
        return false;
    auto *ring = ensureEventRing(h);
    if (ring == nullptr) {
        ++h.event_stats.queue_overflows;
        retryPoll(h, ev.kind == HAUS_STATE_EV_DEVICE ? ev.device_id : 0U, h.clock.mono_ms);
        haus_diag_record(&h.diag, h.clock.mono_ms, HAUS_DIAG_SUBSYS_AUTO, HAUS_DIAG_EVENT_OVERFLOW, 1);
        return false;
    }
    if (ring->count >= HAUS_EVENT_QUEUE_CAP) {
        ++h.event_stats.queue_overflows;
        recordOverflowDevice(*ring, ev.device_id,
                             ev.kind == HAUS_STATE_EV_MATTER_ON_OFF || ev.kind == HAUS_STATE_EV_MATTER_ATTR);
        if (h.on_event_wake != nullptr) h.on_event_wake(h.event_wake_ctx);
        return false;
    }
    const std::uint16_t tail = static_cast<std::uint16_t>((ring->head + ring->count) % HAUS_EVENT_QUEUE_CAP);
    ring->items[tail] = ev;
    ++ring->count;
    ++h.event_stats.enqueued;
    h.event_stats.depth = ring->count;
    if (ring->count > h.event_stats.high_water) h.event_stats.high_water = ring->count;
    if (h.on_event_wake != nullptr) h.on_event_wake(h.event_wake_ctx);
    return true;
}

inline void scheduleOverflowReconcileImpl(haus_hub_t &h, std::uint32_t droppedCount, std::uint32_t deviceId,
                                          bool reconcileMatter, bool reconcileAll, std::uint64_t nowMs) {
    if (droppedCount > 0U) {
        haus_diag_record(&h.diag, nowMs, HAUS_DIAG_SUBSYS_AUTO, HAUS_DIAG_EVENT_OVERFLOW,
                         static_cast<std::int32_t>(droppedCount > 0x7fffffffU ? 0x7fffffffU : droppedCount));
    }
    if (h.exec == nullptr) return;
    if (deviceId != 0U && !reconcileAll) {
        if (enqueuePollOp(h, deviceId, HAUS_PRIO_EVENT, HAUS_EXEC_OP_RECONCILE, HAUS_ACTOR_SYSTEM_RECOVERY, nowMs))
            ++h.event_stats.overflow_reconciles;
        else retryPoll(h, deviceId, nowMs);
        return;
    }
    for (const auto &d : h.devices.slots) {
        if (d.in_use == 0U) continue;
        if (reconcileMatter && !reconcileAll && !isMatterProto(d.proto)) continue;
        if (enqueuePollOp(h, d.device_id, HAUS_PRIO_EVENT, HAUS_EXEC_OP_RECONCILE, HAUS_ACTOR_SYSTEM_RECOVERY, nowMs))
            ++h.event_stats.overflow_reconciles;
        else retryPoll(h, d.device_id, nowMs);
    }
}

inline void noteEventOverflowImpl(haus_hub_t &h, std::uint32_t droppedCount, std::uint32_t deviceId,
                                  bool reconcileMatter, std::uint64_t nowMs) {
    if (droppedCount == 0U) return;
    (void)haus_clock_advance_mono(&h.clock, nowMs);
    h.event_stats.queue_overflows += droppedCount;
    scheduleOverflowReconcileImpl(h, droppedCount, deviceId, reconcileMatter, !reconcileMatter && deviceId == 0U,
                                  nowMs);
}

} // namespace haus::hub_detail
