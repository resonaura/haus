/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Internal state transition, slot allocation, and accounting helpers for haus_exec_t (Wave 2D).
 * All terminal transitions funnel through settleAction() to keep command accounting exact.
 */

#pragma once

#include "haus/sched/exec.h"
#include "haus/sched/journal.hpp"
#include "haus/sched/policy.hpp"

#include <algorithm>
#include <cstddef>
#include <cstdint>

namespace haus::sched_detail {

inline bool retireDurable(haus_exec_t &ex, haus_action_t &a) {
    if ((a.flags & HAUS_EXEC_FLAG_PERSISTED) == 0U) return true;
    if (!sched_journal::removeDurable(ex.store, a.action_id)) return false;
    a.flags = static_cast<std::uint8_t>(a.flags & ~HAUS_EXEC_FLAG_PERSISTED);
    if (ex.stats.durable_active > 0U) --ex.stats.durable_active;
    return true;
}

inline void retireTerminalRecord(haus_exec_t &ex, haus_action_t &a, std::uint64_t nowMs) {
    if (!retireDurable(ex, a)) a.not_before_rel_ms = clampRelMs(nowMs + 2000U, a.created_ms);
}

inline void decActorQueued(haus_exec_t &ex, std::uint32_t actorId) {
    if (auto *ac = findActorSlot(ex, actorId)) {
        if (ac->queued_count > 0U) --ac->queued_count;
    }
}

inline void decActorActive(haus_exec_t &ex, std::uint32_t actorId) {
    if (auto *ac = findActorSlot(ex, actorId)) {
        if (ac->active_count > 0U) --ac->active_count;
    }
}

inline void releaseRunningSlot(haus_exec_t &ex, haus_action_t &a) {
    if (ex.stats.executing > 0U) --ex.stats.executing;
    if (a.lane < HAUS_LANE_COUNT && ex.lane_active[a.lane] > 0U) --ex.lane_active[a.lane];
    if (isBackground(a.priority) && ex.bg_active > 0U) --ex.bg_active;
    decActorActive(ex, a.actor_id);
    if ((a.flags & HAUS_EXEC_FLAG_SLOW_SLOT) != 0U) {
        if (ex.stats.slow_in_flight > 0U) --ex.stats.slow_in_flight;
        a.flags = static_cast<std::uint8_t>(a.flags & ~HAUS_EXEC_FLAG_SLOW_SLOT);
    }
    if (auto *dev = findDeviceSlot(ex, a.device_id)) {
        if (dev->active_action_id == a.action_id) {
            dev->active_action_id = 0U;
            dev->active_token = 0U;
        }
    }
}

inline void settleAction(haus_exec_t &ex, haus_action_t &a, haus_action_state_t terminal, haus_action_reason_t reason,
                         std::uint64_t nowMs) {
    if (isTerminal(a.state)) return;
    if (a.state == HAUS_ACT_QUEUED || a.state == HAUS_ACT_ACCEPTED) {
        if (ex.stats.queued > 0U) --ex.stats.queued;
        decActorQueued(ex, a.actor_id);
    } else if (a.state == HAUS_ACT_EXECUTING) {
        releaseRunningSlot(ex, a);
    }
    if (ex.stats.outstanding > 0U) --ex.stats.outstanding;

    a.state = static_cast<std::uint8_t>(terminal);
    a.reason = static_cast<std::uint8_t>(reason);
    a.finished_rel_ms = clampRelMs(nowMs, a.created_ms);

    switch (terminal) {
    case HAUS_ACT_ACKNOWLEDGED: ++ex.stats.succeeded; break;
    case HAUS_ACT_CONFIRMED:
        ++ex.stats.succeeded;
        ++ex.stats.confirmed;
        break;
    case HAUS_ACT_FAILED: ++ex.stats.failed; break;
    case HAUS_ACT_EXPIRED: ++ex.stats.expired; break;
    case HAUS_ACT_CANCELLED: ++ex.stats.cancelled; break;
    case HAUS_ACT_SUPERSEDED: ++ex.stats.superseded; break;
    case HAUS_ACT_UNKNOWN: ++ex.stats.unknown; break;
    default: ++ex.stats.failed; break;
    }

    retireTerminalRecord(ex, a, nowMs);
    if (ex.on_settle != nullptr) ex.on_settle(ex.observer_ctx, &a);
}

inline bool markBeforeDispatch(haus_exec_t &ex, haus_action_t &a, std::uint64_t nowMs) {
    if ((a.flags & HAUS_EXEC_FLAG_PERSISTED) == 0U || a.idempotency == HAUS_IDEMP_SAFE_REPEAT) return true;
    if (ex.store != nullptr && ex.store->mounted) {
        auto marker = a;
        marker.state = HAUS_ACT_EXECUTING;
        ++marker.attempts;
        if (sched_journal::persistDurable(ex.store, marker, ex.boot_count) == HAUS_STORE_OK) return true;
    }
    // An accepted durable action must never leave the hub without a committed write-ahead marker.
    settleAction(ex, a, HAUS_ACT_FAILED, HAUS_ACT_REASON_STORAGE_FULL, nowMs);
    return false;
}

inline haus_action_t *allocActionSlot(haus_exec_t &ex) {
    for (auto &a : ex.actions)
        if (a.in_use == 0U) return &a;
    haus_action_t *oldest = nullptr;
    for (auto &a : ex.actions) {
        if (isTerminal(a.state) && (a.flags & HAUS_EXEC_FLAG_PERSISTED) == 0U &&
            (oldest == nullptr || a.action_id < oldest->action_id)) oldest = &a;
    }
    if (oldest != nullptr) *oldest = haus_action_t{};
    return oldest;
}

inline bool hasEarlierQueuedOnDevice(const haus_exec_t &ex, const haus_action_t &cand) {
    if (cand.device_id == 0U) return false;
    for (const auto &other : ex.actions) {
        if (other.in_use == 0U || other.state != HAUS_ACT_QUEUED || other.device_id != cand.device_id) continue;
        if (other.action_id < cand.action_id) {
            if (cand.op_kind == HAUS_EXEC_OP_COMMAND && other.op_kind != HAUS_EXEC_OP_COMMAND) continue;
            if (other.op_kind == HAUS_EXEC_OP_COMMAND || cand.op_kind == HAUS_EXEC_OP_COMMAND ||
                (other.flags & HAUS_EXEC_FLAG_BARRIER) != 0U || (cand.flags & HAUS_EXEC_FLAG_BARRIER) != 0U)
                return true;
        }
    }
    return false;
}

inline void updateDeviceMetrics(haus_exec_t &ex, haus_exec_device_t &dev, bool ok, std::uint32_t rttMs,
                                std::uint64_t nowMs) {
    if (ok) {
        dev.consecutive_failures = 0U;
        dev.backoff_until_ms = 0U;
        dev.ewma_rtt_ms = dev.ewma_rtt_ms == 0U ? rttMs : ((dev.ewma_rtt_ms * 3U + rttMs) / 4U);
        dev.slow = dev.ewma_rtt_ms >= kSlowRttThresholdMs ? 1U : 0U;
    } else {
        if (dev.consecutive_failures < 100U) ++dev.consecutive_failures;
        dev.ewma_rtt_ms = std::max<std::uint32_t>(dev.ewma_rtt_ms, rttMs);
        if (dev.consecutive_failures >= 2U || dev.ewma_rtt_ms >= kSlowRttThresholdMs) dev.slow = 1U;
        const std::uint32_t bo = deviceBackoffMs(ex, dev.consecutive_failures);
        if (bo > 0U) dev.backoff_until_ms = nowMs + bo;
    }
}

inline std::size_t recoverDurableActions(haus_exec_t &ex, std::uint64_t nowMs,
                                         bool (*deviceExists)(void *, uint32_t), void *ctx) {
    if (ex.store == nullptr || !ex.store->mounted) return 0U;
    struct RecCtx {
        haus_exec_t *ex;
        std::uint64_t nowMs;
        bool (*exists)(void *, uint32_t);
        void *userCtx;
        std::size_t recovered = 0U;
    } rctx{&ex, nowMs, deviceExists, ctx};

    (void)haus_domain_scan(
        ex.store, HAUS_REC_ACTION,
        [](void *c, haus_record_kind_t, const char *, uint64_t, bool tomb, const uint8_t *val, size_t len) -> bool {
            if (tomb) return true;
            auto &rc = *static_cast<RecCtx *>(c);
            sched_journal::PersistedAction pa{};
            if (!sched_journal::decode(std::span<const std::uint8_t>(val, len), pa)) return true;
            if (pa.actionId >= rc.ex->next_action_id) rc.ex->next_action_id = pa.actionId + 1U;

            auto *slot = allocActionSlot(*rc.ex);
            if (slot == nullptr) return true;
            *slot = haus_action_t{};
            slot->in_use = 1U;
            slot->action_id = pa.actionId;
            slot->created_ms = rc.nowMs;
            slot->deadline_rel_ms = pa.deadlineRelMs;
            slot->device_id = pa.deviceId;
            slot->actor_id = pa.actorId != 0U ? pa.actorId : 1U;
            slot->arg_i32 = pa.argI32;
            slot->command_id = pa.commandId;
            slot->op_kind = HAUS_EXEC_OP_COMMAND;
            slot->lane = pa.lane < HAUS_LANE_COUNT ? pa.lane : static_cast<std::uint8_t>(HAUS_LANE_LAN);
            slot->priority = std::clamp<std::uint8_t>(pa.priority, 1U, 8U);
            slot->idempotency = pa.idempotency;
            slot->flags = static_cast<std::uint8_t>(
                (pa.flags & ~(HAUS_EXEC_FLAG_CANCEL_REQ | HAUS_EXEC_FLAG_PERSISTED | HAUS_EXEC_FLAG_SLOW_SLOT)) |
                HAUS_EXEC_FLAG_DURABLE | HAUS_EXEC_FLAG_PERSISTED);
            slot->attempts = pa.attempts;
            slot->max_retries = pa.idempotency == HAUS_IDEMP_SAFE_REPEAT ? 2U : 0U;

            ++rc.ex->stats.received;
            ++rc.ex->stats.accepted;
            ++rc.ex->stats.durable_active;
            ++rc.recovered;

            const bool devOk = rc.exists == nullptr || rc.exists(rc.userCtx, pa.deviceId);
            if (!devOk) {
                slot->state = HAUS_ACT_CANCELLED;
                slot->reason = HAUS_ACT_REASON_DEVICE_REMOVED;
                ++rc.ex->stats.cancelled;
                return true;
            }
            // A retained QUEUED marker can be an older version after a failed commit.
            // Reconcile the physical device before issuing another non-idempotent command.
            if (pa.idempotency != HAUS_IDEMP_SAFE_REPEAT) {
                slot->state = HAUS_ACT_UNKNOWN;
                slot->reason = HAUS_ACT_REASON_REBOOT_INTERRUPTED;
                ++rc.ex->stats.unknown;
                return true;
            }
            if (pa.deadlineRelMs == 0U) {
                slot->state = HAUS_ACT_EXPIRED;
                slot->reason = HAUS_ACT_REASON_DEADLINE_EXPIRED;
                ++rc.ex->stats.expired;
                return true;
            }
            auto *dev = ensureDeviceSlot(*rc.ex, pa.deviceId);
            slot->device_gen = dev != nullptr ? dev->generation : 1U;
            if (auto *ac = ensureActorSlot(*rc.ex, slot->actor_id)) ++ac->queued_count;
            slot->state = HAUS_ACT_QUEUED;
            ++rc.ex->stats.queued;
            ++rc.ex->stats.outstanding;
            if (rc.ex->stats.queued > rc.ex->stats.peak_queue_depth) rc.ex->stats.peak_queue_depth = rc.ex->stats.queued;
            return true;
        },
        &rctx);

    for (auto &a : ex.actions)
        if (a.in_use != 0U && isTerminal(a.state)) retireTerminalRecord(ex, a, nowMs);
    return rctx.recovered;
}

inline const char *stateNameImpl(haus_action_state_t state) {
    switch (state) {
    case HAUS_ACT_RECEIVED: return "received";
    case HAUS_ACT_REJECTED: return "rejected";
    case HAUS_ACT_ACCEPTED: return "accepted";
    case HAUS_ACT_QUEUED: return "queued";
    case HAUS_ACT_EXECUTING: return "executing";
    case HAUS_ACT_ACKNOWLEDGED: return "acknowledged";
    case HAUS_ACT_CONFIRMED: return "confirmed";
    case HAUS_ACT_FAILED: return "failed";
    case HAUS_ACT_EXPIRED: return "expired";
    case HAUS_ACT_CANCELLED: return "cancelled";
    case HAUS_ACT_SUPERSEDED: return "superseded";
    case HAUS_ACT_UNKNOWN: return "unknown";
    default: return "none";
    }
}

inline const char *reasonNameImpl(haus_action_reason_t reason) {
    switch (reason) {
    case HAUS_ACT_REASON_NONE: return "none";
    case HAUS_ACT_REASON_UNAUTHORIZED: return "unauthorized";
    case HAUS_ACT_REASON_QUEUE_FULL: return "queue_full";
    case HAUS_ACT_REASON_BACKPRESSURE: return "backpressure";
    case HAUS_ACT_REASON_STORAGE_FULL: return "storage_full";
    case HAUS_ACT_REASON_DEVICE_NOT_FOUND: return "device_not_found";
    case HAUS_ACT_REASON_DEVICE_REMOVED: return "device_removed";
    case HAUS_ACT_REASON_DEVICE_OFFLINE: return "device_offline";
    case HAUS_ACT_REASON_ALLOC_FAILED: return "alloc_failed";
    case HAUS_ACT_REASON_DEADLINE_EXPIRED: return "deadline_expired";
    case HAUS_ACT_REASON_TIMEOUT_AMBIGUOUS: return "timeout_ambiguous";
    case HAUS_ACT_REASON_TRANSPORT_ERROR: return "transport_error";
    case HAUS_ACT_REASON_CANCELLED_QUEUED: return "cancelled_queued";
    case HAUS_ACT_REASON_CANCELLED_IN_FLIGHT: return "cancelled_in_flight";
    case HAUS_ACT_REASON_SUPERSEDED_BY_NEWER: return "superseded_by_newer";
    case HAUS_ACT_REASON_REBOOT_INTERRUPTED: return "reboot_interrupted";
    case HAUS_ACT_REASON_MATTER_UNAVAILABLE: return "matter_unavailable";
    case HAUS_ACT_REASON_MAX_RETRIES: return "max_retries";
    case HAUS_ACT_REASON_INVALID: return "invalid";
    default: return "unknown";
    }
}

} // namespace haus::sched_detail
