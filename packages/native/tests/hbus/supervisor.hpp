/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Supervisor part of the HBus differential test. Every operation starts the C ABI build, the
 * C++ API and the C11 reference from the same state; the C ABI and C++ results must be identical,
 * and must equal the C11 result after applying the documented watchdog fix to it: a handshake
 * keeps the reset count, an accepted heartbeat or health frame clears it, and the count
 * saturates. The run then continues from the fixed state.
 */

#pragma once

#include "common.hpp"
#include "haus/bus/hbus.hpp"

#include <array>
#include <cstring>

namespace hbustest {

inline uint64_t gKeptAcrossHandshake = 0;
inline uint64_t gClearedByHeartbeat = 0;
inline uint64_t gFaulted = 0;
inline uint64_t gSaturated = 0;

inline bool same(const haus_cp_supervisor_t &a, const haus_cp_supervisor_t &b) {
    return std::memcmp(&a, &b, sizeof a) == 0;
}

struct SupOp {
    int kind = 0;
    uint32_t a = 0, b = 0;
    uint8_t lo = 0, hi = 0, max = 0;
    haus_trust_domain_t domain = HAUS_DOMAIN_DEV;
    std::array<uint8_t, 32> root{};
    std::array<uint8_t, 16> hostNonce{}, cpNonce{};
    uint64_t now = 0;
    bool flag = false;
    haus_hbus_frame_t frame{};
};

inline SupOp supOp(Random &rng, const haus_cp_supervisor_t &s, uint64_t &clock) {
    SupOp op;
    clock += rng.chance(10) ? 0U : rng.below(s.heartbeat_timeout_ms + 50U);
    op.now = rng.chance(20) ? clock - rng.below(1000) : clock;
    op.kind = static_cast<int>(rng.below(rng.chance(12) ? 8U : 7U));
    if (op.kind == 5 && rng.chance(3)) op.now = s.last_heartbeat_mono_ms + s.heartbeat_timeout_ms + rng.below(2);
    op.lo = static_cast<uint8_t>(rng.below(4));
    op.hi = static_cast<uint8_t>(rng.below(5));
    op.a = static_cast<uint32_t>(rng.chance(4) ? 0U : rng.below(1000));
    op.b = static_cast<uint32_t>(rng.chance(4) ? 0U : rng.below(60000));
    op.max = static_cast<uint8_t>(rng.chance(6) ? 255U : rng.below(6));
    op.domain = rng.domain();
    if (!rng.chance(8)) rng.fill(op.root.data(), op.root.size());
    rng.fill(op.hostNonce.data(), op.hostNonce.size());
    rng.fill(op.cpNonce.data(), op.cpNonce.size());
    op.flag = rng.chance(2);
    haus_hbus_frame_t &f = op.frame;
    f.abi_version = rng.chance(6) ? static_cast<uint8_t>(rng.below(4)) : s.negotiated_abi;
    f.session_id = rng.chance(6) ? static_cast<uint32_t>(rng.next()) : s.session_id;
    f.seq = rng.chance(5) ? static_cast<uint32_t>(rng.below(s.last_rx_seq + 1U)) : s.last_rx_seq + 1U + rng.below(3);
    f.msg_type = static_cast<uint8_t>(rng.chance(2) ? 3U + rng.below(2) : rng.below(8));
    f.authenticated = rng.chance(4) ? !s.session_authenticated : s.session_authenticated;
    return op;
}

/** Applies one operation; `Api` picks the implementation. Returns its boolean result. */
template <int Api> bool apply(haus_cp_supervisor_t &s, const SupOp &op) {
    namespace hbus = haus::hbus;
    switch (op.kind) {
    case 0:
        if constexpr (Api == 0) haus_cp_sup_init(&s, op.a, op.b, op.max);
        else if constexpr (Api == 1) hbus::init(s, op.a, op.b, op.max);
        else ref_cp_sup_init(&s, op.a, op.b, op.max);
        return true;
    case 1:
        if constexpr (Api == 0)
            return haus_cp_sup_establish_auth(&s, op.domain, op.root.data(), op.hostNonce.data(), op.cpNonce.data(),
                                              op.lo, op.hi, op.lo, op.hi, op.a, op.now);
        else if constexpr (Api == 1)
            return hbus::establish(s, op.domain, op.root, op.hostNonce, op.cpNonce, op.lo, op.hi, op.lo, op.hi, op.a,
                                   op.now);
        else
            return ref_cp_sup_establish_auth(&s, op.domain, op.root.data(), op.hostNonce.data(), op.cpNonce.data(),
                                             op.lo, op.hi, op.lo, op.hi, op.a, op.now);
    case 2:
        if constexpr (Api == 0) return haus_cp_sup_negotiate(&s, op.lo, op.hi, op.a, op.now);
        else if constexpr (Api == 1) return hbus::negotiate(s, op.lo, op.hi, op.a, op.now);
        else return ref_cp_sup_negotiate(&s, op.lo, op.hi, op.a, op.now);
    case 3:
        if constexpr (Api == 0) return haus_cp_sup_accept_frame(&s, &op.frame, op.now);
        else if constexpr (Api == 1) return hbus::accept(s, op.frame, op.now);
        else return ref_cp_sup_accept_frame(&s, &op.frame, op.now);
    case 4:
        if constexpr (Api == 0) haus_cp_sup_on_reboot(&s, op.flag, op.a);
        else if constexpr (Api == 1) hbus::onReboot(s, op.flag, op.a);
        else ref_cp_sup_on_reboot(&s, op.flag, op.a);
        return true;
    case 5:
        if constexpr (Api == 0) return haus_cp_sup_watchdog_tick(&s, op.now, op.a);
        else if constexpr (Api == 1) return hbus::watchdogTick(s, op.now, op.a);
        else return ref_cp_sup_watchdog_tick(&s, op.now, op.a);
    case 6:
        if constexpr (Api == 0) return haus_cp_sup_allow_ota_op(&s, op.flag);
        else if constexpr (Api == 1) return hbus::allowOta(s, op.flag);
        else return ref_cp_sup_allow_ota_op(&s, op.flag);
    default:
        // What firmware does from outside: arm OTA, record a heartbeat, or carry a reset count.
        s.signed_ota_armed = op.flag;
        if (op.lo == 0U) s.last_heartbeat_mono_ms = op.now;
        if (op.lo == 1U) s.consecutive_resets = static_cast<uint8_t>(op.hi >= 3U ? 255U : 253U + op.hi);
        return true;
    }
}

/** The C11 outcome with the watchdog fix applied: what the port must produce. */
inline bool expected(const haus_cp_supervisor_t &pre, const SupOp &op, haus_cp_supervisor_t &ref, bool refResult) {
    if ((op.kind == 1 || op.kind == 2) && refResult) {
        if (pre.consecutive_resets != 0U) ++gKeptAcrossHandshake;
        ref.consecutive_resets = pre.consecutive_resets;
    }
    if (op.kind == 3 && refResult && (op.frame.msg_type == HAUS_HBUS_MSG_HEARTBEAT || op.frame.msg_type == HAUS_HBUS_MSG_HEALTH)) {
        if (pre.consecutive_resets != 0U) ++gClearedByHeartbeat;
        ref.consecutive_resets = 0U;
    }
    const bool fired = op.kind == 5 && pre.state == HAUS_CP_STATE_ONLINE && op.now >= pre.last_heartbeat_mono_ms &&
                       op.now - pre.last_heartbeat_mono_ms > pre.heartbeat_timeout_ms;
    if (!fired) return refResult;
    if (pre.consecutive_resets == 255U) ++gSaturated;
    const uint8_t count = pre.consecutive_resets < 255U ? static_cast<uint8_t>(pre.consecutive_resets + 1U) : uint8_t{255};
    ref.consecutive_resets = count;
    const bool faulted = count > pre.max_resets;
    ref.state = faulted ? HAUS_CP_STATE_FAULTED : HAUS_CP_STATE_STUCK_RESETTING;
    if (faulted) ++gFaulted;
    return !faulted;
}

inline void supervisorPart(uint64_t seed) {
    gPart = "supervisor";
    Random rng{seed * 0xa0761d6478bd642fULL + 13U};
    haus_cp_supervisor_t state{};
    haus_cp_sup_init(&state, static_cast<uint32_t>(rng.below(5)), 100U + rng.below(2000),
                     static_cast<uint8_t>(rng.below(5)));
    uint64_t clock = 1000U;
    for (gStep = 0; gStep < 400; ++gStep) {
        const SupOp op = supOp(rng, state, clock);
        haus_cp_supervisor_t a = state;
        haus_cp_supervisor_t c = state;
        haus_cp_supervisor_t r = state;
        const bool ra = apply<0>(a, op);
        const bool rc = apply<1>(c, op);
        const bool rr = apply<2>(r, op);
        check(ra == rc && same(a, c), "C ABI and C++ agree");
        const bool want = expected(state, op, r, rr);
        check(ra == want && same(a, r), "matches the C11 code with the watchdog fix");
        state = a;
        ++gOps;
    }
}

/** Directed: the C11 supervisor never gives up on a coprocessor that stalls after every handshake. */
inline void watchdogEscalation() {
    gPart = "watchdog";
    haus_cp_supervisor_t fixed{};
    haus_cp_supervisor_t old{};
    haus_cp_sup_init(&fixed, 1U, 1000U, 3U);
    ref_cp_sup_init(&old, 1U, 1000U, 3U);
    uint64_t now = 0U;
    int resetsFixed = 0;
    int resetsOld = 0;
    for (gStep = 0; gStep < 10; ++gStep) {
        haus_cp_sup_negotiate(&fixed, 1U, 2U, 0U, now);
        ref_cp_sup_negotiate(&old, 1U, 2U, 0U, now);
        now += 1001U;
        resetsFixed += haus_cp_sup_watchdog_tick(&fixed, now, 0U) ? 1 : 0;
        resetsOld += ref_cp_sup_watchdog_tick(&old, now, 0U) ? 1 : 0;
    }
    check(resetsOld == 10 && old.state == HAUS_CP_STATE_STUCK_RESETTING && old.consecutive_resets == 1U,
          "the C11 count never passes one");
    check(resetsFixed == 3 && fixed.state == HAUS_CP_STATE_FAULTED && fixed.consecutive_resets == 10U,
          "the port gives up after max_resets resets");
}

} // namespace hbustest
