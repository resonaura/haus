/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Compact canonical persistence codec for durable accepted actions (Wave 2D §12).
 * Uses the existing authenticated haus_domain_store_t (HAUS_REC_ACTION = 21) with bounded
 * active records, zero raw struct serialization, and automatic flash reclamation on settlement.
 */

#pragma once

#include "haus/sched/exec.h"
#include "haus/wire/le.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <span>

namespace haus::sched_journal {

inline constexpr std::size_t kActionRecBytes = 36U;
inline constexpr std::uint8_t kRecVer = 1U;

struct PersistedAction {
    std::uint64_t actionId = 0U;
    std::uint32_t deviceId = 0U;
    std::uint32_t actorId = 0U;
    std::uint32_t deadlineRelMs = 0U;
    std::uint32_t originBoot = 0U;
    std::int32_t argI32 = 0;
    std::uint16_t commandId = 0U;
    std::uint8_t state = HAUS_ACT_NONE;
    std::uint8_t priority = HAUS_PRIO_INTERACTIVE;
    std::uint8_t idempotency = HAUS_IDEMP_SAFE_REPEAT;
    std::uint8_t lane = HAUS_LANE_LAN;
    std::uint8_t flags = 0U;
    std::uint8_t attempts = 0U;
};

inline void makeActionKey(char out[28], std::uint64_t actionId) {
    std::snprintf(out, 28U, "act:%llu", static_cast<unsigned long long>(actionId));
}

inline void encode(const haus_action_t &a, std::uint32_t originBoot, std::array<std::uint8_t, kActionRecBytes> &out) {
    out.fill(0U);
    out[0] = 'H';
    out[1] = 'A';
    out[2] = 'C';
    out[3] = kRecVer;
    wire::put64(out, 4U, a.action_id);
    wire::put32(out, 12U, a.device_id);
    wire::put32(out, 16U, a.actor_id);
    wire::put32(out, 20U, static_cast<std::uint32_t>(a.arg_i32));
    wire::put16(out, 24U, a.command_id);
    out[26] = a.state;
    out[27] = a.priority;
    out[28] = a.idempotency;
    out[29] = a.lane;
    out[30] = a.flags;
    out[31] = a.attempts;
    // Store remaining deadline budget capped to uint16 seconds + low 16 bits of boot counter.
    const std::uint16_t dlSec = static_cast<std::uint16_t>(
        a.deadline_rel_ms > 65535000U ? 65535U : ((a.deadline_rel_ms + 999U) / 1000U));
    wire::put16(out, 32U, dlSec);
    wire::put16(out, 34U, static_cast<std::uint16_t>(originBoot & 0xffffU));
}

inline bool decode(std::span<const std::uint8_t> in, PersistedAction &out) {
    if (in.size() != kActionRecBytes || in[0] != 'H' || in[1] != 'A' || in[2] != 'C' || in[3] != kRecVer)
        return false;
    out = PersistedAction{};
    out.actionId = wire::get64(in, 4U);
    out.deviceId = wire::get32(in, 12U);
    out.actorId = wire::get32(in, 16U);
    out.argI32 = static_cast<std::int32_t>(wire::get32(in, 20U));
    out.commandId = wire::get16(in, 24U);
    out.state = in[26];
    out.priority = in[27];
    out.idempotency = in[28];
    out.lane = in[29];
    out.flags = in[30];
    out.attempts = in[31];
    out.deadlineRelMs = static_cast<std::uint32_t>(wire::get16(in, 32U)) * 1000U;
    out.originBoot = wire::get16(in, 34U);
    return out.actionId != 0U && out.deviceId != 0U;
}

inline haus_store_err_t persistDurable(haus_domain_store_t *store, const haus_action_t &a, std::uint32_t bootCount) {
    if (store == nullptr || !store->mounted) return HAUS_STORE_OK;
    char key[28];
    makeActionKey(key, a.action_id);
    std::array<std::uint8_t, kActionRecBytes> enc{};
    encode(a, bootCount, enc);
    return haus_domain_put(store, HAUS_REC_ACTION, key, enc.data(), enc.size(), false, nullptr);
}

inline bool removeDurable(haus_domain_store_t *store, std::uint64_t actionId) {
    if (store == nullptr || !store->mounted || actionId == 0U) return false;
    char key[28];
    makeActionKey(key, actionId);
    const auto result = haus_domain_delete(store, HAUS_REC_ACTION, key, nullptr);
    return result == HAUS_STORE_OK || result == HAUS_STORE_ERR_NOT_FOUND;
}

} // namespace haus::sched_journal
