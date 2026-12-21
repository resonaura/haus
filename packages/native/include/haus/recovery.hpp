/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Wi-Fi recovery of the shared native core (Phase 78 §5.2–§5.4): connection state machine,
 * jittered backoff ladder, L1–L4 escalation with a bounded controlled-reboot window, and the
 * staged post-reconnect queue that restores safety work before cloud and telemetry. Generic
 * over where the queue lives: the fixed haus_wifi_recovery_t (C ABI) or haus::recovery::Host.
 */

#pragma once

#include "haus/recovery.h"

#include <algorithm>
#include <array>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <span>
#include <type_traits>

namespace haus::recovery {

using Clock = std::uint64_t;

template <typename S>
concept State = requires(S &s) {
    std::span<haus_rec_queued_action_t>(s.queue);
    { s.state } -> std::convertible_to<haus_wifi_state_t>;
    { s.escalation } -> std::convertible_to<haus_rec_escalation_t>;
    { s.reboot_history_ms[0] } -> std::convertible_to<std::uint64_t>;
    { s.escalation_counts[0] } -> std::convertible_to<std::uint32_t>;
};

/** Outcome of one drain: actions run and stale actions dropped. */
struct Drain {
    std::size_t executed = 0;
    std::size_t expired = 0;
};

inline constexpr std::array<std::uint32_t, 8> kBackoffLadderMs{500U,  1000U,  2000U,  4000U,
                                                                8000U, 15000U, 30000U, 60000U};
inline constexpr std::array<const char *, 11> kStateNames{
    "DISCONNECTED", "CONNECTING",        "ASSOCIATED",       "WAITING_FOR_IP",
    "LAN_READY",    "INTERNET_DOWN",     "ONLINE",           "RECONNECT_BACKOFF",
    "NETWORK_RECOVERY", "AUTH_REQUIRED", "PROVISIONING_REQUIRED",
};
inline constexpr Clock kRebootWindowMs = 3600000U;
inline constexpr std::uint8_t kAuthFailuresBeforePrompt = 5U;

constexpr const char *stateName(haus_wifi_state_t state) {
    const auto index = static_cast<std::size_t>(state);
    return index < kStateNames.size() ? kStateNames[index] : "UNKNOWN";
}

namespace detail {

/** LCG step and ±15 % jitter, clamped to 250 ms .. 60 s. */
constexpr std::uint32_t jitter(std::uint32_t &prng, std::uint32_t base) {
    prng = prng * 1664525U + 1013904223U;
    const std::uint32_t q = (prng >> 16U) & 0xffffU;
    const std::uint32_t permille = 850U + (q * 300U) / 65535U;
    return std::clamp<std::uint32_t>((base * permille) / 1000U, 250U, 60000U);
}

/** A reboot needs no OTA, the minimum uptime and fewer than two reboots in the last hour. */
template <State S> constexpr bool canReboot(const S &s, Clock now) {
    if (s.ota_in_progress != 0U) return false;
    if (now < s.boot_ms || now - s.boot_ms < s.min_uptime_before_reboot_ms) return false;
    const auto recent = std::ranges::count_if(s.reboot_history_ms, [&](Clock at) {
        return at > 0U && now - at <= kRebootWindowMs;
    });
    return static_cast<std::size_t>(recent) < HAUS_REC_REBOOT_WINDOW_MAX;
}

template <State S> constexpr void clear(S &s) {
    if constexpr (std::is_trivially_copyable_v<S>) {
        s = S{};
    } else {
        std::ranges::fill(std::span<haus_rec_queued_action_t>(s.queue), haus_rec_queued_action_t{});
        s.last_reason = HAUS_REC_REASON_UNKNOWN;
        s.total_attempts = s.consecutive_failures = s.successful_reconnects = 0U;
        s.reboots_triggered = s.expired_queued_cmds = 0U;
        std::ranges::fill(s.escalation_counts, 0U);
        s.last_disconnect_ms = 0U;
        std::ranges::fill(s.reboot_history_ms, Clock{0});
        s.auth_failures = s.ota_in_progress = 0U;
    }
}

} // namespace detail

template <State S> constexpr bool lanReady(const S &s) {
    return s.state == HAUS_NET_LAN_READY || s.state == HAUS_NET_INTERNET_UNAVAILABLE ||
           s.state == HAUS_NET_ONLINE;
}

template <State S> constexpr void reset(S &s, Clock now, std::uint32_t seed, bool provisioned) {
    detail::clear(s);
    s.boot_ms = now;
    s.prng = seed != 0U ? seed : 0x9e3779b9U;
    s.provisioned = provisioned ? 1U : 0U;
    s.wan_reachable = 1U;
    s.escalation = HAUS_ESC_L1_RETRY;
    s.current_backoff_ms = kBackoffLadderMs[0];
    s.l2_threshold = 6U;
    s.l3_threshold = 12U;
    s.l4_threshold = 36U;
    s.min_uptime_before_reboot_ms = 300000U;
    s.state = provisioned ? HAUS_NET_DISCONNECTED : HAUS_NET_PROVISIONING_REQUIRED;
}

template <State S> constexpr void setProvisioned(S &s, bool provisioned) {
    s.provisioned = provisioned ? 1U : 0U;
    if (!provisioned) s.state = HAUS_NET_PROVISIONING_REQUIRED;
    else if (s.state == HAUS_NET_PROVISIONING_REQUIRED) s.state = HAUS_NET_DISCONNECTED;
}

template <State S> constexpr haus_wifi_state_t beginConnect(S &s) {
    s.state = s.provisioned != 0U ? HAUS_NET_CONNECTING : HAUS_NET_PROVISIONING_REQUIRED;
    return s.state;
}

template <State S> constexpr haus_wifi_state_t onAssociated(S &s) {
    s.state = HAUS_NET_ASSOCIATED;
    return s.state;
}

template <State S> constexpr haus_wifi_state_t onGotIp(S &s, bool wan) {
    if (s.last_disconnect_ms > 0U) ++s.successful_reconnects;
    s.consecutive_failures = 0U;
    s.auth_failures = 0U;
    s.escalation = HAUS_ESC_L1_RETRY;
    s.current_backoff_ms = kBackoffLadderMs[0];
    s.wan_reachable = wan ? 1U : 0U;
    s.state = wan ? HAUS_NET_ONLINE : HAUS_NET_INTERNET_UNAVAILABLE;
    return s.state;
}

template <State S> constexpr haus_wifi_state_t onWanProbe(S &s, bool wan) {
    s.wan_reachable = wan ? 1U : 0U;
    if (lanReady(s)) s.state = wan ? HAUS_NET_ONLINE : HAUS_NET_INTERNET_UNAVAILABLE;
    return s.state;
}

/** Classifies a failure, advances backoff and escalation, and says what the caller may do. */
template <State S> constexpr haus_wifi_rec_decision_t onFailure(S &s, haus_rec_reason_t reason, Clock now) {
    haus_wifi_rec_decision_t d{};
    d.credentials_preserved = true;
    if (lanReady(s)) s.last_disconnect_ms = now;
    s.last_reason = reason;

    if (s.provisioned == 0U) {
        s.state = HAUS_NET_PROVISIONING_REQUIRED;
        d.state = s.state;
        d.escalation = HAUS_ESC_L1_RETRY;
        d.next_retry_delay_ms = 300000U;
        return d;
    }
    if (reason == HAUS_REC_REASON_WRONG_PASSWORD || reason == HAUS_REC_REASON_AUTH_FAIL) {
        if (s.auth_failures < 250U) ++s.auth_failures;
        if (s.auth_failures >= kAuthFailuresBeforePrompt) {
            s.state = HAUS_NET_AUTHENTICATION_REQUIRED;
            d.state = s.state;
            d.escalation = HAUS_ESC_L1_RETRY;
            d.next_retry_delay_ms = detail::jitter(s.prng, 60000U);
            return d;
        }
    } else {
        s.auth_failures = 0U;
    }

    ++s.total_attempts;
    ++s.consecutive_failures;
    const auto step = std::min<std::size_t>(s.consecutive_failures - 1U, kBackoffLadderMs.size() - 1U);
    const std::uint32_t delay = detail::jitter(s.prng, kBackoffLadderMs[step]);
    s.current_backoff_ms = delay;

    const auto escalate = [&](haus_rec_escalation_t level, haus_wifi_state_t state) {
        s.escalation = level;
        ++s.escalation_counts[level];
        s.state = state;
    };
    if (s.consecutive_failures >= s.l4_threshold) {
        if (detail::canReboot(s, now)) {
            ++s.reboots_triggered;
            s.reboot_history_ms[s.reboots_triggered % HAUS_REC_REBOOT_WINDOW_MAX] = now;
            escalate(HAUS_ESC_L4_CONTROLLED_REBOOT, HAUS_NET_RECOVERY);
            d.reboot_allowed = true;
        } else {
            escalate(HAUS_ESC_L3_WIFI_REINIT, HAUS_NET_RECOVERY);
        }
    } else if (s.consecutive_failures >= s.l3_threshold) {
        escalate(HAUS_ESC_L3_WIFI_REINIT, HAUS_NET_RECOVERY);
    } else if (s.consecutive_failures >= s.l2_threshold) {
        escalate(HAUS_ESC_L2_NETIF_DHCP_DNS_RESET, HAUS_NET_RECOVERY);
    } else {
        escalate(HAUS_ESC_L1_RETRY, HAUS_NET_RECONNECT_BACKOFF);
    }

    d.state = s.state;
    d.escalation = s.escalation;
    d.next_retry_delay_ms = delay;
    d.lan_operational = lanReady(s);
    d.cloud_operational = s.state == HAUS_NET_ONLINE;
    return d;
}

/** Queues work for after the next reconnect; false when the queue is full. */
template <State S>
constexpr bool enqueuePost(S &s, haus_post_stage_t stage, std::uint8_t priority, bool stateSync,
                           std::uint32_t endpoint, Clock now, std::uint32_t ttlMs,
                           haus_rec_action_fn_t fn, void *ctx) {
    if (fn == nullptr) return false;
    std::span<haus_rec_queued_action_t> queue(s.queue);
    const auto free = std::ranges::find_if(queue, [](const auto &q) { return q.in_use == 0U; });
    if (free == queue.end()) return false;
    *free = haus_rec_queued_action_t{};
    free->in_use = 1U;
    free->stage = static_cast<std::uint8_t>(stage);
    free->priority = priority != 0U ? priority : 1U;
    free->is_state_sync = stateSync ? 1U : 0U;
    free->endpoint_id = endpoint;
    free->ttl_ms = ttlMs;
    free->enqueued_ms = now;
    free->fn = fn;
    free->ctx = ctx;
    return true;
}

/** Runs up to `maxItems` queued actions by stage then priority once the LAN is ready. */
template <State S> Drain drainBatch(S &s, Clock now, std::size_t maxItems) {
    Drain drain;
    if (!lanReady(s)) return drain;
    while (drain.executed < maxItems) {
        haus_rec_queued_action_t *best = nullptr;
        std::uint16_t bestRank = UINT16_MAX;
        for (auto &q : std::span<haus_rec_queued_action_t>(s.queue)) {
            if (q.in_use == 0U) continue;
            if (q.is_state_sync == 0U && q.ttl_ms > 0U && now >= q.enqueued_ms &&
                now - q.enqueued_ms > q.ttl_ms) {
                q.in_use = 0U;
                ++s.expired_queued_cmds;
                ++drain.expired;
                continue;
            }
            if (q.stage == HAUS_POST_STAGE_CLOUD_SYNC && s.wan_reachable == 0U) continue;
            const auto rank = static_cast<std::uint16_t>(q.stage * 16U + q.priority);
            if (rank < bestRank) {
                bestRank = rank;
                best = &q;
            }
        }
        if (best == nullptr) break;
        const haus_rec_queued_action_t item = *best;
        best->in_use = 0U;
        if (item.fn != nullptr) static_cast<void>(item.fn(item.ctx, item.endpoint_id));
        ++drain.executed;
    }
    return drain;
}

static_assert(State<haus_wifi_recovery_t>);

} // namespace haus::recovery
