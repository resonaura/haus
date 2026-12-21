/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Wave 2D resource-aware asynchronous execution scheduler & action lifecycle C ABI.
 * Enforces exact command accounting (accepted == terminal + outstanding), Start-Time Fair
 * Queueing (SFQ) per-user fairness, per-device isolation & ordering, idempotency-safe retries,
 * and bounded durable recovery.
 */

#include "haus/sched/exec.h"
#include "haus/sched/journal.hpp"
#include "haus/sched/policy.hpp"
#include "haus/sched/state.hpp"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace {

using namespace haus::sched_detail;
namespace journal = haus::sched_journal;

constexpr std::uint16_t kCmdSetOnOff = 1U;
constexpr std::uint16_t kCmdSetLevel = 2U;
constexpr std::uint16_t kCmdToggle = 3U;
constexpr std::uint16_t kCmdSetColorTemp = 4U;
constexpr std::uint16_t kCmdSetColorHsv = 5U;
constexpr std::uint16_t kCmdSetCoverPos = 6U;
constexpr std::uint16_t kCmdSetThermostatTemp = 7U;
constexpr std::uint16_t kCmdSetThermostatMode = 8U;
constexpr std::uint16_t kCmdSetFanSpeed = 9U;
constexpr std::uint16_t kCmdSetLock = 10U;

static_assert(sizeof(haus_action_t) <= 80U, "haus_action_t must remain compact for WROOM RAM");
static_assert(sizeof(haus_exec_device_t) <= 48U, "haus_exec_device_t must remain compact");

} // namespace

extern "C" {

haus_idempotency_t haus_exec_classify_command(uint16_t command_id) {
    switch (command_id) {
    case kCmdSetOnOff:
    case kCmdSetLevel:
    case kCmdSetColorTemp:
    case kCmdSetColorHsv:
    case kCmdSetCoverPos:
    case kCmdSetThermostatTemp:
    case kCmdSetThermostatMode:
    case kCmdSetFanSpeed:
    case kCmdSetLock: return HAUS_IDEMP_SAFE_REPEAT;
    case kCmdToggle: return HAUS_IDEMP_NON_IDEMPOTENT;
    default: return HAUS_IDEMP_NON_IDEMPOTENT;
    }
}

uint32_t haus_exec_actor_hash(const char *session_id) {
    if (session_id == nullptr || session_id[0] == '\0') return 1U;
    std::uint32_t h = 2166136261U;
    for (const char *p = session_id; *p != '\0'; ++p) {
        h ^= static_cast<std::uint8_t>(*p);
        h *= 16777619U;
    }
    h &= 0x7fffffffU;
    return h != 0U ? h : 1U;
}

void haus_exec_init(haus_exec_t *ex, haus_net_scheduler_t *net, haus_domain_store_t *store, uint32_t boot_count,
                    uint8_t max_concurrency, uint32_t prng_seed) {
    if (ex == nullptr) return;
    std::memset(ex, 0, sizeof *ex);
    ex->net = net;
    ex->store = store;
    ex->boot_count = boot_count != 0U ? boot_count : 1U;
    ex->next_action_id = (static_cast<std::uint64_t>(ex->boot_count) << 32U) | 1ULL;
    ex->next_token = 1U;
    ex->prng_state = prng_seed != 0U ? prng_seed : 0x51a7c3d1U;
    ex->max_concurrency = max_concurrency != 0U ? max_concurrency : HAUS_EXEC_DEFAULT_WORKERS;
    ex->current_concurrency = ex->max_concurrency;
    ex->reserved_interactive = ex->max_concurrency > 1U ? 1U : 0U;
    ex->resources.network_healthy = true;
    ex->stats.current_concurrency_cap = ex->current_concurrency;
}

size_t haus_exec_recover(haus_exec_t *ex, uint64_t now_ms, bool (*device_exists)(void *ctx, uint32_t device_id),
                         void *ctx) {
    return ex != nullptr ? recoverDurableActions(*ex, now_ms, device_exists, ctx) : 0U;
}

void haus_exec_update_resources(haus_exec_t *ex, const haus_sched_resources_t *res, uint64_t now_ms) {
    if (ex == nullptr || res == nullptr) return;
    applyAdaptiveConcurrency(*ex, *res, now_ms);
}

haus_action_state_t haus_exec_submit(haus_exec_t *ex, const haus_action_submit_t *req, uint64_t now_ms,
                                     uint64_t *out_action_id, haus_action_reason_t *out_reason) {
    if (out_action_id != nullptr) *out_action_id = 0U;
    if (out_reason != nullptr) *out_reason = HAUS_ACT_REASON_NONE;
    if (ex == nullptr || req == nullptr) {
        if (out_reason != nullptr) *out_reason = HAUS_ACT_REASON_INVALID;
        return HAUS_ACT_REJECTED;
    }

    auto reject = [&](haus_action_reason_t r) {
        ++ex->stats.rejected;
        if (out_reason != nullptr) *out_reason = r;
        return HAUS_ACT_REJECTED;
    };

    ++ex->stats.received;
    if (req->lane >= HAUS_LANE_COUNT || (req->op_kind == HAUS_EXEC_OP_COMMAND && req->device_id == 0U))
        return reject(HAUS_ACT_REASON_INVALID);

    const std::uint8_t prio = std::clamp<std::uint8_t>(req->priority, 1U, 8U);
    const bool critical = (req->flags & HAUS_EXEC_FLAG_CRITICAL) != 0U || prio == HAUS_PRIO_PROTECTIVE;
    const bool durable = (req->flags & HAUS_EXEC_FLAG_DURABLE) != 0U;
    const std::uint32_t actorId = req->actor_id != 0U ? req->actor_id : 1U;

    (void)haus_exec_expire_sweep(ex, now_ms);

    if (ex->net != nullptr) {
        if (ex->net->degrade_level >= HAUS_DEGRADE_SHED_DISCOVERY && prio >= HAUS_PRIO_POLL && !critical)
            return reject(HAUS_ACT_REASON_BACKPRESSURE);
        if (ex->net->degrade_level >= HAUS_DEGRADE_AUTO_ONLY && prio > HAUS_PRIO_INTERACTIVE && !critical)
            return reject(HAUS_ACT_REASON_BACKPRESSURE);
        if (req->lane == HAUS_LANE_CLOUD && ex->net->wan_online == 0U && prio >= HAUS_PRIO_RECOVERY)
            return reject(HAUS_ACT_REASON_BACKPRESSURE);
    }

    const std::uint32_t freeActive =
        HAUS_EXEC_QUEUE_CAP > ex->stats.outstanding ? HAUS_EXEC_QUEUE_CAP - ex->stats.outstanding : 0U;
    if (freeActive == 0U) return reject(HAUS_ACT_REASON_QUEUE_FULL);
    // Keep a profile-scaled admission margin for polls in addition to interactive slots.
    const auto reserve = kReservedQueueSlots + (prio == HAUS_PRIO_SCENE ? kReservedQueueSlots / 4U : 0U);
    if (prio > HAUS_PRIO_EVENT && !critical && freeActive <= reserve)
        return reject(HAUS_ACT_REASON_BACKPRESSURE);

    if (!critical && prio >= HAUS_PRIO_INTERACTIVE && ex->stats.outstanding >= HAUS_EXEC_QUEUE_CAP / 2U) {
        const auto *ac = findActorSlot(*ex, actorId);
        if (ac != nullptr && ac->queued_count >= HAUS_EXEC_QUEUE_CAP / 2U && countActiveActors(*ex) > 1U)
            return reject(HAUS_ACT_REASON_BACKPRESSURE);
    }

    if (durable && (ex->store == nullptr || !ex->store->mounted || ex->stats.durable_active >= HAUS_EXEC_MAX_DURABLE))
        return reject(HAUS_ACT_REASON_STORAGE_FULL);

    haus_action_t *slot = allocActionSlot(*ex);
    if (slot == nullptr) return reject(HAUS_ACT_REASON_QUEUE_FULL);

    haus_exec_device_t *dev = req->device_id != 0U ? ensureDeviceSlot(*ex, req->device_id) : nullptr;
    if (req->device_id != 0U && dev == nullptr) return reject(HAUS_ACT_REASON_ALLOC_FAILED);

    const std::uint64_t newId = ex->next_action_id++;
    haus_action_t next{};
    next.in_use = 1U;
    next.action_id = newId;
    next.created_ms = now_ms;
    next.deadline_rel_ms = req->deadline_ms != 0U ? req->deadline_ms : kDefaultDeadlineMs;
    next.device_id = req->device_id;
    next.actor_id = actorId;
    next.device_gen = dev != nullptr ? dev->generation : 0U;
    next.scene_id = req->scene_id;
    next.arg_i32 = req->arg_i32;
    next.command_id = req->command_id;
    next.op_kind = static_cast<std::uint8_t>(req->op_kind);
    next.lane = static_cast<std::uint8_t>(req->lane);
    next.priority = prio;
    next.state = HAUS_ACT_QUEUED;
    next.idempotency = static_cast<std::uint8_t>(req->idempotency);
    next.flags = static_cast<std::uint8_t>(req->flags & ~(HAUS_EXEC_FLAG_PERSISTED | HAUS_EXEC_FLAG_SLOW_SLOT));
    if (critical) next.flags |= HAUS_EXEC_FLAG_CRITICAL;
    next.max_retries = req->idempotency == HAUS_IDEMP_SAFE_REPEAT
                           ? std::min<std::uint8_t>(req->max_retries, 3U)
                           : (req->idempotency == HAUS_IDEMP_NON_IDEMPOTENT ? std::min<std::uint8_t>(req->max_retries, 1U) : 0U);

    if (durable) {
        if (journal::persistDurable(ex->store, next, ex->boot_count) != HAUS_STORE_OK) {
            *slot = haus_action_t{};
            return reject(HAUS_ACT_REASON_STORAGE_FULL);
        }
        next.flags |= HAUS_EXEC_FLAG_PERSISTED;
        ++ex->stats.durable_active;
    }

    if (req->idempotency == HAUS_IDEMP_SAFE_REPEAT && (req->flags & HAUS_EXEC_FLAG_ALLOW_SUPERSEDE) != 0U &&
        (req->flags & HAUS_EXEC_FLAG_BARRIER) == 0U && req->device_id != 0U) {
        for (auto &old : ex->actions) {
            if (&old == slot || old.in_use == 0U || old.state != HAUS_ACT_QUEUED) continue;
            if (old.device_id != req->device_id || old.actor_id != actorId ||
                (old.flags & HAUS_EXEC_FLAG_ALLOW_SUPERSEDE) == 0U || (old.flags & HAUS_EXEC_FLAG_BARRIER) != 0U) continue;
            if (old.op_kind != next.op_kind || old.command_id != next.command_id ||
                old.idempotency != HAUS_IDEMP_SAFE_REPEAT)
                continue;
            bool blockedByBarrier = false;
            for (const auto &b : ex->actions) {
                if (b.in_use != 0U && b.state == HAUS_ACT_QUEUED && b.device_id == req->device_id &&
                    ((b.flags & HAUS_EXEC_FLAG_BARRIER) != 0U || b.idempotency != HAUS_IDEMP_SAFE_REPEAT) && b.action_id > old.action_id) {
                    blockedByBarrier = true;
                    break;
                }
            }
            if (blockedByBarrier || !retireDurable(*ex, old)) continue;
            old.superseded_by = newId;
            settleAction(*ex, old, HAUS_ACT_SUPERSEDED, HAUS_ACT_REASON_SUPERSEDED_BY_NEWER, now_ms);
        }
    }

    *slot = next;
    if (auto *ac = ensureActorSlot(*ex, actorId)) {
        // SFQ: clamp returning-idle actor up to current virtual clock so idle actors cannot hoard credit.
        if (ac->queued_count == 0U && ac->active_count == 0U && ac->vtime < ex->global_vtime)
            ac->vtime = ex->global_vtime;
        ++ac->queued_count;
    }
    ++ex->stats.accepted;
    ++ex->stats.queued;
    ++ex->stats.outstanding;
    if (ex->stats.queued > ex->stats.peak_queue_depth) ex->stats.peak_queue_depth = ex->stats.queued;
    if (out_action_id != nullptr) *out_action_id = newId;
    return HAUS_ACT_QUEUED;
}

bool haus_exec_dispatch_next(haus_exec_t *ex, uint64_t now_ms, haus_exec_dispatch_t *out_job) {
    if (ex == nullptr || out_job == nullptr) return false;
    (void)haus_exec_expire_sweep(ex, now_ms);
    if (ex->stats.queued == 0U || ex->stats.executing >= ex->current_concurrency) return false;

    const std::uint8_t bgCap = ex->current_concurrency > ex->reserved_interactive
                                   ? static_cast<std::uint8_t>(ex->current_concurrency - ex->reserved_interactive)
                                   : 0U;

    bool healthyReady = false;
    for (const auto &a : ex->actions) {
        if (a.in_use == 0U || a.state != HAUS_ACT_QUEUED || now_ms < notBeforeAbs(a)) continue;
        const auto *dev = findDeviceSlot(*ex, a.device_id);
        if (dev != nullptr && dev->active_action_id != 0U) continue;
        if (dev == nullptr || dev->slow == 0U) {
            healthyReady = true;
            break;
        }
    }

    haus_action_t *best = nullptr;
    std::uint64_t bestScore = UINT64_MAX;
    for (auto &a : ex->actions) {
        if (a.in_use == 0U || a.state != HAUS_ACT_QUEUED || now_ms < notBeforeAbs(a)) continue;
        if (ex->net != nullptr && a.lane == HAUS_LANE_CLOUD && ex->net->wan_online == 0U &&
            a.priority >= HAUS_PRIO_RECOVERY)
            continue;
        if (isBackground(a.priority)) {
            if (!ex->resources.network_healthy) continue;
            if (bgCap == 0U && ex->stats.executing > 0U) continue;
            if (bgCap > 0U && ex->bg_active >= bgCap) continue;
        }
        if (ex->net != nullptr && a.lane < HAUS_LANE_COUNT &&
            ex->lane_active[a.lane] >= ex->net->lane_concurrency_cap[a.lane])
            continue;

        const auto *dev = findDeviceSlot(*ex, a.device_id);
        if (dev != nullptr) {
            if (dev->active_action_id != 0U) continue;
            if (isBackground(a.priority) && dev->backoff_until_ms > now_ms) continue;
            if (dev->slow != 0U && healthyReady && ex->stats.slow_in_flight >= 1U) continue;
            if (dev->slow != 0U && healthyReady && ex->current_concurrency > 1U &&
                ex->stats.executing + 1U >= ex->current_concurrency)
                continue;
        }
        if (hasEarlierQueuedOnDevice(*ex, a)) continue;
        if (ex->session_ready != nullptr && !ex->session_ready(ex->observer_ctx, &a)) continue;

        const std::uint64_t sc = computeScore(*ex, a, now_ms);
        if (sc < bestScore) {
            bestScore = sc;
            best = &a;
        }
    }
    if (best == nullptr || !markBeforeDispatch(*ex, *best, now_ms)) return false;

    const std::uint32_t token = ++ex->next_token != 0U ? ex->next_token : ++ex->next_token;
    best->state = HAUS_ACT_EXECUTING;
    best->attempt_token = token;
    best->started_rel_ms = clampRelMs(now_ms, best->created_ms);
    ++best->attempts;

    if (ex->stats.queued > 0U) --ex->stats.queued;
    ++ex->stats.executing;
    if (ex->stats.executing > ex->stats.peak_executing) ex->stats.peak_executing = ex->stats.executing;
    if (best->lane < HAUS_LANE_COUNT) ++ex->lane_active[best->lane];
    if (isBackground(best->priority)) ++ex->bg_active;

    if (auto *ac = ensureActorSlot(*ex, best->actor_id)) {
        // SFQ: global_vtime tracks start tag of dispatched job; actor vtime advances by 1 quantum.
        if (ac->vtime > ex->global_vtime) ex->global_vtime = ac->vtime;
        if (ac->queued_count > 0U) --ac->queued_count;
        ++ac->active_count;
        ++ac->vtime;
    }

    if (auto *dev = ensureDeviceSlot(*ex, best->device_id)) {
        dev->active_action_id = best->action_id;
        dev->active_token = token;
        if (dev->slow != 0U) {
            best->flags |= HAUS_EXEC_FLAG_SLOW_SLOT;
            ++ex->stats.slow_in_flight;
        }
    }

    *out_job = haus_exec_dispatch_t{};
    out_job->action_id = best->action_id;
    out_job->created_ms = best->created_ms;
    out_job->deadline_ms = deadlineAbs(*best);
    out_job->device_id = best->device_id;
    out_job->actor_id = best->actor_id;
    out_job->device_gen = best->device_gen;
    out_job->attempt_token = token;
    out_job->scene_id = best->scene_id;
    out_job->arg_i32 = best->arg_i32;
    out_job->command_id = best->command_id;
    out_job->op_kind = best->op_kind;
    out_job->lane = best->lane;
    out_job->priority = best->priority;
    out_job->idempotency = best->idempotency;
    out_job->attempts = best->attempts;
    out_job->flags = best->flags;
    return true;
}

bool haus_exec_complete(haus_exec_t *ex, uint64_t action_id, uint32_t attempt_token, haus_io_outcome_t outcome,
                        uint32_t rtt_ms, uint64_t now_ms) {
    if (ex == nullptr || action_id == 0U) return false;
    haus_action_t *a = nullptr;
    for (auto &slot : ex->actions) {
        if (slot.in_use != 0U && slot.action_id == action_id) {
            a = &slot;
            break;
        }
    }
    if (a == nullptr || a->state != HAUS_ACT_EXECUTING || a->attempt_token != attempt_token) {
        ++ex->stats.late_callbacks_ignored;
        return false;
    }

    auto *dev = findDeviceSlot(*ex, a->device_id);
    const bool devRemoved = dev != nullptr && a->device_gen != 0U && dev->generation != a->device_gen;
    const bool ok = outcome == HAUS_IO_ACK || outcome == HAUS_IO_CONFIRMED;
    if (dev != nullptr && !devRemoved) updateDeviceMetrics(*ex, *dev, ok, rtt_ms, now_ms);

    if (devRemoved) {
        settleAction(*ex, *a, HAUS_ACT_CANCELLED, HAUS_ACT_REASON_DEVICE_REMOVED, now_ms);
        return true;
    }
    if ((a->flags & HAUS_EXEC_FLAG_CANCEL_REQ) != 0U) {
        settleAction(*ex, *a, HAUS_ACT_CANCELLED, HAUS_ACT_REASON_CANCELLED_IN_FLIGHT, now_ms);
        return true;
    }
    if (outcome == HAUS_IO_CONFIRMED) {
        settleAction(*ex, *a, HAUS_ACT_CONFIRMED, HAUS_ACT_REASON_NONE, now_ms);
        return true;
    }
    if (outcome == HAUS_IO_ACK) {
        settleAction(*ex, *a, HAUS_ACT_ACKNOWLEDGED, HAUS_ACT_REASON_NONE, now_ms);
        return true;
    }

    const std::uint64_t dl = deadlineAbs(*a);
    if (canRetryOutcome(a->idempotency, outcome, a->attempts, a->max_retries)) {
        const std::uint32_t delay = retryBackoffMs(*ex, a->attempts);
        if (now_ms + delay < dl) {
            releaseRunningSlot(*ex, *a);
            a->state = HAUS_ACT_QUEUED;
            a->attempt_token = 0U;
            a->not_before_rel_ms = clampRelMs(now_ms + delay, a->created_ms);
            if (auto *ac = ensureActorSlot(*ex, a->actor_id)) ++ac->queued_count;
            ++ex->stats.queued;
            ++ex->stats.retries;
            return true;
        }
    }

    if (outcome == HAUS_IO_TIMEOUT_AMBIGUOUS && (a->scene_id != 0U || a->idempotency != HAUS_IDEMP_SAFE_REPEAT)) {
        settleAction(*ex, *a, HAUS_ACT_UNKNOWN, HAUS_ACT_REASON_TIMEOUT_AMBIGUOUS, now_ms);
        return true;
    }
    if (now_ms >= dl) {
        settleAction(*ex, *a, HAUS_ACT_EXPIRED, HAUS_ACT_REASON_DEADLINE_EXPIRED, now_ms);
        return true;
    }
    const haus_action_reason_t reason = outcome == HAUS_IO_ALLOC_FAILED      ? HAUS_ACT_REASON_ALLOC_FAILED
                                        : outcome == HAUS_IO_TIMEOUT_AMBIGUOUS ? HAUS_ACT_REASON_TIMEOUT_AMBIGUOUS
                                        : a->attempts > a->max_retries        ? HAUS_ACT_REASON_MAX_RETRIES
                                                                              : HAUS_ACT_REASON_TRANSPORT_ERROR;
    settleAction(*ex, *a, HAUS_ACT_FAILED, reason, now_ms);
    return true;
}

size_t haus_exec_confirm_device(haus_exec_t *ex, uint32_t device_id, uint64_t now_ms) {
    if (ex == nullptr || device_id == 0U) return 0U;
    std::size_t n = 0U;
    for (auto &a : ex->actions) {
        if (a.in_use != 0U && a.device_id == device_id && a.state == HAUS_ACT_ACKNOWLEDGED) {
            a.state = HAUS_ACT_CONFIRMED;
            a.finished_rel_ms = clampRelMs(now_ms, a.created_ms);
            ++ex->stats.confirmed;
            ++n;
        }
    }
    return n;
}

bool haus_exec_cancel(haus_exec_t *ex, uint64_t action_id, uint64_t now_ms, haus_action_reason_t *out_reason) {
    if (out_reason != nullptr) *out_reason = HAUS_ACT_REASON_NONE;
    if (ex == nullptr || action_id == 0U) return false;
    for (auto &a : ex->actions) {
        if (a.in_use == 0U || a.action_id != action_id) continue;
        if (a.state == HAUS_ACT_QUEUED || a.state == HAUS_ACT_ACCEPTED) {
            if (!retireDurable(*ex, a)) {
                if (out_reason != nullptr) *out_reason = HAUS_ACT_REASON_STORAGE_FULL;
                return false;
            }
            settleAction(*ex, a, HAUS_ACT_CANCELLED, HAUS_ACT_REASON_CANCELLED_QUEUED, now_ms);
            if (out_reason != nullptr) *out_reason = HAUS_ACT_REASON_CANCELLED_QUEUED;
            return true;
        }
        if (a.state == HAUS_ACT_EXECUTING) {
            a.flags |= HAUS_EXEC_FLAG_CANCEL_REQ;
            if (out_reason != nullptr) *out_reason = HAUS_ACT_REASON_CANCELLED_IN_FLIGHT;
            return true;
        }
        return false;
    }
    return false;
}

size_t haus_exec_on_device_removed(haus_exec_t *ex, uint32_t device_id, uint64_t now_ms) {
    if (ex == nullptr || device_id == 0U) return 0U;
    if (auto *dev = findDeviceSlot(*ex, device_id)) {
        ++dev->generation;
        if (dev->generation == 0U) dev->generation = 1U;
        dev->consecutive_failures = 0U;
        dev->backoff_until_ms = 0U;
        dev->slow = 0U;
    }
    std::size_t affected = 0U;
    for (auto &a : ex->actions) {
        if (a.in_use == 0U || a.device_id != device_id) continue;
        if (a.state == HAUS_ACT_QUEUED || a.state == HAUS_ACT_ACCEPTED) {
            settleAction(*ex, a, HAUS_ACT_CANCELLED, HAUS_ACT_REASON_DEVICE_REMOVED, now_ms);
            ++affected;
        } else if (a.state == HAUS_ACT_EXECUTING) {
            a.flags |= HAUS_EXEC_FLAG_CANCEL_REQ;
            ++affected;
        }
    }
    return affected;
}

size_t haus_exec_expire_sweep(haus_exec_t *ex, uint64_t now_ms) {
    if (ex == nullptr) return 0U;
    std::size_t expired = 0U;
    bool retried = false;
    for (auto &a : ex->actions) {
        if (a.in_use == 0U) continue;
        if (!retried && isTerminal(a.state) && (a.flags & HAUS_EXEC_FLAG_PERSISTED) != 0U &&
            now_ms >= notBeforeAbs(a)) {
            retireTerminalRecord(*ex, a, now_ms);
            retried = true;
        }
        if (a.state == HAUS_ACT_QUEUED && now_ms >= deadlineAbs(a)) {
            settleAction(*ex, a, HAUS_ACT_EXPIRED, HAUS_ACT_REASON_DEADLINE_EXPIRED, now_ms);
            ++expired;
        }
    }
    return expired;
}

bool haus_exec_find(const haus_exec_t *ex, uint64_t action_id, haus_action_t *out) {
    if (ex == nullptr || action_id == 0U) return false;
    for (const auto &a : ex->actions) {
        if (a.in_use != 0U && a.action_id == action_id) {
            if (out != nullptr) *out = a;
            return true;
        }
    }
    return false;
}

bool haus_exec_verify_accounting(const haus_exec_t *ex) {
    if (ex == nullptr) return false;
    const auto &s = ex->stats;
    if (s.received != s.accepted + s.rejected) return false;
    const std::uint64_t terminal = s.succeeded + s.failed + s.expired + s.cancelled + s.superseded + s.unknown;
    if (s.accepted != terminal + s.outstanding) return false;
    if (s.outstanding != s.queued + s.executing) return false;
    if (s.confirmed > s.succeeded) return false;
    std::uint32_t liveQueued = 0U, liveExec = 0U, liveDur = 0U;
    for (const auto &a : ex->actions) {
        if (a.in_use == 0U) continue;
        if (a.state == HAUS_ACT_QUEUED || a.state == HAUS_ACT_ACCEPTED) ++liveQueued;
        else if (a.state == HAUS_ACT_EXECUTING) ++liveExec;
        if ((a.flags & HAUS_EXEC_FLAG_PERSISTED) != 0U) ++liveDur;
    }
    return liveQueued == s.queued && liveExec == s.executing && liveDur == s.durable_active;
}

const char *haus_exec_state_name(haus_action_state_t state) { return stateNameImpl(state); }

const char *haus_exec_reason_name(haus_action_reason_t reason) { return reasonNameImpl(reason); }

} // extern "C"
