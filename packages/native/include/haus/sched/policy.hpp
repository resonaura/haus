/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Wave 2D scheduler policy helpers: priority/aging/deadline/fairness scoring, idempotency
 * retry classification, jittered backoff, and resource-aware adaptive concurrency with hysteresis.
 * Header-only, no exceptions, no RTTI, zero heap allocations.
 */

#pragma once

#include "haus/sched/exec.h"

#include <algorithm>
#include <cstddef>
#include <cstdint>

namespace haus::sched_detail {

inline constexpr std::uint32_t kDefaultDeadlineMs = 10000U;
inline constexpr std::uint32_t kAgeStepMs = 1500U;
inline constexpr std::uint32_t kMaintStarveMs = 5000U;
inline constexpr std::uint32_t kScaleUpHysteresisMs = 2000U;
inline constexpr std::uint32_t kSlowRttThresholdMs = 500U;
inline constexpr std::uint32_t kBaseRetryMs = 200U;
inline constexpr std::uint32_t kMaxRetryBackoffMs = 4000U;

#if defined(CONFIG_IDF_TARGET_ESP32) || defined(HAUS_EMBEDDED_COMPACT)
inline constexpr std::uint32_t kHeapLowBytes = 36864U;
inline constexpr std::uint32_t kHeapHighBytes = 53248U;
inline constexpr std::uint32_t kBlockMinBytes = 16384U;
inline constexpr std::uint32_t kReservedQueueSlots = 4U;
#else
inline constexpr std::uint32_t kHeapLowBytes = 49152U;
inline constexpr std::uint32_t kHeapHighBytes = 73728U;
inline constexpr std::uint32_t kBlockMinBytes = 24576U;
inline constexpr std::uint32_t kReservedQueueSlots = 8U;
#endif

inline bool isTerminal(std::uint8_t state) {
    return state == HAUS_ACT_ACKNOWLEDGED || state == HAUS_ACT_CONFIRMED || state == HAUS_ACT_FAILED ||
           state == HAUS_ACT_EXPIRED || state == HAUS_ACT_CANCELLED || state == HAUS_ACT_SUPERSEDED ||
           state == HAUS_ACT_UNKNOWN || state == HAUS_ACT_REJECTED;
}

inline bool isActive(std::uint8_t state) {
    return state == HAUS_ACT_ACCEPTED || state == HAUS_ACT_QUEUED || state == HAUS_ACT_EXECUTING;
}

inline bool isBackground(std::uint8_t priority) { return priority >= HAUS_PRIO_RECOVERY; }

inline std::uint32_t clampRelMs(std::uint64_t nowMs, std::uint64_t baseMs) {
    if (nowMs <= baseMs) return 0U;
    const std::uint64_t diff = nowMs - baseMs;
    return diff > UINT32_MAX ? UINT32_MAX : static_cast<std::uint32_t>(diff);
}

inline std::uint64_t deadlineAbs(const haus_action_t &a) {
    return a.created_ms + static_cast<std::uint64_t>(a.deadline_rel_ms);
}

inline std::uint64_t notBeforeAbs(const haus_action_t &a) {
    return a.created_ms + static_cast<std::uint64_t>(a.not_before_rel_ms);
}

inline std::uint32_t nextPrng(haus_exec_t &ex) {
    std::uint32_t x = ex.prng_state != 0U ? ex.prng_state : 0x6d2b79f5U;
    x ^= x << 13U;
    x ^= x >> 17U;
    x ^= x << 5U;
    ex.prng_state = x != 0U ? x : 1U;
    return ex.prng_state;
}

inline std::uint32_t retryBackoffMs(haus_exec_t &ex, std::uint8_t attempt) {
    const unsigned shift = attempt > 0U ? std::min<unsigned>(attempt - 1U, 4U) : 0U;
    const std::uint32_t base = std::min<std::uint32_t>(kBaseRetryMs << shift, kMaxRetryBackoffMs);
    const std::uint32_t jitter = nextPrng(ex) % (base / 2U + 1U);
    return base + jitter;
}

inline std::uint32_t deviceBackoffMs(haus_exec_t &ex, std::uint16_t consecutiveFailures) {
    if (consecutiveFailures < 2U) return 0U;
    const unsigned shift = std::min<unsigned>(consecutiveFailures - 2U, 5U);
    const std::uint32_t base = std::min<std::uint32_t>(500U << shift, 15000U);
    const std::uint32_t jitter = nextPrng(ex) % (base / 4U + 1U);
    return base + jitter;
}

inline haus_exec_device_t *findDeviceSlot(haus_exec_t &ex, std::uint32_t devId) {
    if (devId == 0U) return nullptr;
    for (auto &d : ex.devices)
        if (d.in_use != 0U && d.device_id == devId) return &d;
    return nullptr;
}

inline haus_exec_device_t *ensureDeviceSlot(haus_exec_t &ex, std::uint32_t devId) {
    if (devId == 0U) return nullptr;
    if (auto *existing = findDeviceSlot(ex, devId)) return existing;
    for (auto &d : ex.devices) {
        if (d.in_use == 0U) {
            d = haus_exec_device_t{};
            d.in_use = 1U;
            d.device_id = devId;
            d.generation = 1U;
            return &d;
        }
    }
    // Reuse an idle device slot whose device was previously removed/idle if table is full.
    for (auto &d : ex.devices) {
        if (d.active_action_id == 0U) {
            const std::uint32_t nextGen = d.generation + 1U;
            d = haus_exec_device_t{};
            d.in_use = 1U;
            d.device_id = devId;
            d.generation = nextGen != 0U ? nextGen : 1U;
            return &d;
        }
    }
    return nullptr;
}

inline haus_exec_actor_t *findActorSlot(haus_exec_t &ex, std::uint32_t actorId) {
    for (auto &a : ex.actors)
        if (a.in_use != 0U && a.actor_id == actorId) return &a;
    return nullptr;
}

inline haus_exec_actor_t *ensureActorSlot(haus_exec_t &ex, std::uint32_t actorId) {
    if (auto *existing = findActorSlot(ex, actorId)) return existing;
    haus_exec_actor_t *idle = nullptr;
    for (auto &a : ex.actors) {
        if (a.in_use == 0U) {
            a = haus_exec_actor_t{};
            a.in_use = 1U;
            a.actor_id = actorId;
            a.vtime = ex.global_vtime;
            return &a;
        }
        if (a.queued_count == 0U && a.active_count == 0U && idle == nullptr) idle = &a;
    }
    if (idle != nullptr) {
        *idle = haus_exec_actor_t{};
        idle->in_use = 1U;
        idle->actor_id = actorId;
        idle->vtime = ex.global_vtime;
        return idle;
    }
    return nullptr;
}

inline std::uint32_t countActiveActors(const haus_exec_t &ex) {
    std::uint32_t n = 0U;
    for (const auto &a : ex.actors)
        if (a.in_use != 0U && (a.queued_count > 0U || a.active_count > 0U)) ++n;
    return n;
}

/**
 * Deterministic priority + aging + fairness + deadline score (lower dispatches first).
 * - Protective (1) always outranks Interactive (2), which outranks Scene (4) / Poll (7).
 * - Within the same effective priority band, per-actor virtual time (DRR fairness) ensures
 *   no single spamming client starves other authenticated users.
 * - Aging prevents indefinite starvation of background maintenance/recovery under sustained load.
 */
inline std::uint64_t computeScore(const haus_exec_t &ex, const haus_action_t &a, std::uint64_t nowMs) {
    const std::uint64_t waited = nowMs > a.created_ms ? nowMs - a.created_ms : 0U;
    std::uint8_t boost = static_cast<std::uint8_t>(std::min<std::uint64_t>(waited / kAgeStepMs, 3U));
    if (a.priority >= HAUS_PRIO_RECOVERY && waited >= kMaintStarveMs) boost = 5U;
    std::uint8_t effPrio = a.priority > boost ? static_cast<std::uint8_t>(a.priority - boost) : 1U;
    if (a.priority == HAUS_PRIO_POLL && waited >= 250U && effPrio > HAUS_PRIO_EVENT)
        effPrio = HAUS_PRIO_EVENT;
    if ((a.flags & HAUS_EXEC_FLAG_CRITICAL) != 0U) effPrio = HAUS_PRIO_PROTECTIVE;

    std::uint32_t vDelta = 0U;
    for (const auto &ac : ex.actors) {
        if (ac.in_use != 0U && ac.actor_id == a.actor_id) {
            vDelta = ac.vtime >= ex.global_vtime ? std::min<std::uint32_t>(ac.vtime - ex.global_vtime, 255U) : 0U;
            break;
        }
    }
    const std::uint64_t dl = deadlineAbs(a);
    const std::uint32_t remBucket =
        dl > nowMs ? static_cast<std::uint32_t>(std::min<std::uint64_t>((dl - nowMs) / 250U, 255U)) : 0U;

    // Layout: [effPrio:8][fairnessVtime:8][deadlineUrgency:8][order:16]
    return (static_cast<std::uint64_t>(effPrio) << 32U) | (static_cast<std::uint64_t>(vDelta) << 24U) |
           (static_cast<std::uint64_t>(remBucket) << 16U) | (a.action_id & 0xffffULL);
}

/** Evaluates live resource snapshot and adapts concurrency cap with hysteresis. */
inline void applyAdaptiveConcurrency(haus_exec_t &ex, const haus_sched_resources_t &res, std::uint64_t nowMs) {
    const bool newAllocFail = res.recent_alloc_failures > ex.last_alloc_failures;
    ex.last_alloc_failures = res.recent_alloc_failures;
    ex.resources = res;

    const bool heapPressure =
        (res.free_internal_bytes > 0U && res.free_internal_bytes < kHeapLowBytes) ||
        (res.largest_free_block_bytes > 0U && res.largest_free_block_bytes < kBlockMinBytes);
    const bool socketPressure = res.max_sockets > 0U &&
                                static_cast<std::uint32_t>(res.active_connections) + res.active_tls_handshakes + 2U >=
                                    res.max_sockets;
    const bool matterPressure = res.max_matter_ops > 0U && res.active_matter_ops >= res.max_matter_ops;
    const bool degradePressure = ex.net != nullptr && ex.net->degrade_level >= HAUS_DEGRADE_SHED_DISCOVERY;
    const bool highRtt = res.recent_avg_rtt_ms >= 1200U;

    if (newAllocFail || heapPressure || socketPressure || degradePressure || !res.network_healthy) {
        ex.last_pressure_ms = nowMs;
        if (ex.current_concurrency > 1U) --ex.current_concurrency;
        if (newAllocFail || !res.network_healthy) ex.current_concurrency = 1U;
    } else if (matterPressure || highRtt) {
        ex.last_pressure_ms = nowMs;
        if (ex.current_concurrency > 2U) --ex.current_concurrency;
    } else {
        const bool heapHealthy =
            (res.free_internal_bytes == 0U || res.free_internal_bytes >= kHeapHighBytes) &&
            (res.largest_free_block_bytes == 0U || res.largest_free_block_bytes >= kBlockMinBytes + 8192U);
        const bool socketHealthy =
            res.max_sockets == 0U ||
            static_cast<std::uint32_t>(res.active_connections) + res.active_tls_handshakes + 3U <= res.max_sockets;
        if (heapHealthy && socketHealthy && ex.current_concurrency < ex.max_concurrency &&
            nowMs >= ex.last_pressure_ms + kScaleUpHysteresisMs &&
            nowMs >= ex.last_scale_up_ms + kScaleUpHysteresisMs) {
            ++ex.current_concurrency;
            ex.last_scale_up_ms = nowMs;
        }
    }
    if (ex.current_concurrency < 1U) ex.current_concurrency = 1U;
    if (ex.current_concurrency > ex.max_concurrency) ex.current_concurrency = ex.max_concurrency;
    ex.stats.current_concurrency_cap = ex.current_concurrency;
}

/** True if `outcome` may be retried according to the command's idempotency classification. */
inline bool canRetryOutcome(std::uint8_t idempotency, haus_io_outcome_t outcome, std::uint8_t attempts,
                            std::uint8_t maxRetries) {
    if (attempts > maxRetries) return false;
    if (outcome == HAUS_IO_FAIL_PERMANENT) return false;
    if (idempotency == HAUS_IDEMP_IRREVERSIBLE) return false;
    if (idempotency == HAUS_IDEMP_NON_IDEMPOTENT) {
        // Non-idempotent ops (e.g. TOGGLE) may ONLY retry when failure happened strictly BEFORE transmit!
        return outcome == HAUS_IO_FAIL_BEFORE_SEND || outcome == HAUS_IO_ALLOC_FAILED;
    }
    return outcome == HAUS_IO_FAIL_BEFORE_SEND || outcome == HAUS_IO_TIMEOUT_AMBIGUOUS ||
           outcome == HAUS_IO_ALLOC_FAILED;
}

} // namespace haus::sched_detail
