/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Host profile of Wi-Fi recovery (Phase 78 §5.4): the post-reconnect queue is sized at runtime.
 * Same state machine and ordering as the embedded build (haus/recovery.hpp). The queue is
 * allocated once at construction and never grows while actions are waiting.
 */

#pragma once

#include "haus/recovery.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace haus::recovery {

/** Field names follow the C ABI struct so both satisfy haus::recovery::State. */
struct Host {
    haus_wifi_state_t state = HAUS_NET_DISCONNECTED;
    haus_rec_escalation_t escalation = HAUS_ESC_L1_RETRY;
    haus_rec_reason_t last_reason = HAUS_REC_REASON_UNKNOWN;
    std::uint32_t prng = 0U;
    std::uint32_t total_attempts = 0U;
    std::uint32_t consecutive_failures = 0U;
    std::uint32_t successful_reconnects = 0U;
    std::uint32_t current_backoff_ms = 0U;
    std::uint32_t l2_threshold = 0U;
    std::uint32_t l3_threshold = 0U;
    std::uint32_t l4_threshold = 0U;
    std::uint32_t min_uptime_before_reboot_ms = 0U;
    std::uint32_t reboots_triggered = 0U;
    std::uint32_t expired_queued_cmds = 0U;
    std::array<std::uint32_t, 5> escalation_counts{};
    std::uint64_t boot_ms = 0U;
    std::uint64_t last_disconnect_ms = 0U;
    std::array<std::uint64_t, HAUS_REC_REBOOT_WINDOW_MAX> reboot_history_ms{};
    std::uint8_t auth_failures = 0U;
    std::uint8_t provisioned = 0U;
    std::uint8_t wan_reachable = 0U;
    std::uint8_t ota_in_progress = 0U;
    std::vector<haus_rec_queued_action_t> queue;

    Host(std::size_t queueCapacity, Clock now, std::uint32_t seed, bool provisioned_)
        : queue(queueCapacity) {
        reset(*this, now, seed, provisioned_);
    }
};

static_assert(State<Host>);

} // namespace haus::recovery
