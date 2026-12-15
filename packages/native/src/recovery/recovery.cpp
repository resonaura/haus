/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI of Wi-Fi recovery (haus/recovery.h) over the shared C++23 algorithm in
 * haus/recovery.hpp, instantiated for the caller-allocated, fixed-capacity embedded state.
 */

#include "haus/recovery.hpp"

namespace rec = haus::recovery;

static_assert(
    [] {
        std::uint32_t prng = 1U;
        const std::uint32_t delay = rec::detail::jitter(prng, 500U);
        return delay >= 425U && delay <= 575U && prng == 1664525U + 1013904223U;
    }(),
    "jitter stays within ±15 % and advances the LCG once");
static_assert(rec::stateName(HAUS_NET_PROVISIONING_REQUIRED)[0] == 'P');
static_assert(rec::stateName(static_cast<haus_wifi_state_t>(11))[0] == 'U');

extern "C" void haus_wifi_rec_init(haus_wifi_recovery_t *r, uint64_t now_ms, uint32_t seed,
                                   bool provisioned) {
    if (r != nullptr) rec::reset(*r, now_ms, seed, provisioned);
}

extern "C" void haus_wifi_rec_set_ota(haus_wifi_recovery_t *r, bool ota_in_progress) {
    if (r != nullptr) r->ota_in_progress = ota_in_progress ? 1U : 0U;
}

extern "C" void haus_wifi_rec_set_provisioned(haus_wifi_recovery_t *r, bool provisioned) {
    if (r != nullptr) rec::setProvisioned(*r, provisioned);
}

extern "C" bool haus_wifi_rec_lan_ready(const haus_wifi_recovery_t *r) {
    return r != nullptr && rec::lanReady(*r);
}

extern "C" haus_wifi_state_t haus_wifi_rec_begin_connect(haus_wifi_recovery_t *r) {
    return r != nullptr ? rec::beginConnect(*r) : HAUS_NET_DISCONNECTED;
}

extern "C" haus_wifi_state_t haus_wifi_rec_on_associated(haus_wifi_recovery_t *r) {
    return r != nullptr ? rec::onAssociated(*r) : HAUS_NET_DISCONNECTED;
}

extern "C" haus_wifi_state_t haus_wifi_rec_on_got_ip(haus_wifi_recovery_t *r, uint64_t,
                                                     bool wan_reachable) {
    return r != nullptr ? rec::onGotIp(*r, wan_reachable) : HAUS_NET_DISCONNECTED;
}

extern "C" haus_wifi_state_t haus_wifi_rec_on_wan_probe(haus_wifi_recovery_t *r, bool wan_reachable) {
    return r != nullptr ? rec::onWanProbe(*r, wan_reachable) : HAUS_NET_DISCONNECTED;
}

extern "C" haus_wifi_rec_decision_t haus_wifi_rec_on_failure(haus_wifi_recovery_t *r,
                                                             haus_rec_reason_t reason,
                                                             uint64_t now_ms) {
    if (r != nullptr) return rec::onFailure(*r, reason, now_ms);
    haus_wifi_rec_decision_t d{};
    d.credentials_preserved = true;
    return d;
}

extern "C" bool haus_wifi_rec_enqueue_post(haus_wifi_recovery_t *r, haus_post_stage_t stage,
                                           uint8_t priority, bool is_state_sync,
                                           uint32_t endpoint_id, uint64_t now_ms, uint32_t ttl_ms,
                                           haus_rec_action_fn_t fn, void *ctx) {
    return r != nullptr &&
           rec::enqueuePost(*r, stage, priority, is_state_sync, endpoint_id, now_ms, ttl_ms, fn, ctx);
}

extern "C" size_t haus_wifi_rec_drain_batch(haus_wifi_recovery_t *r, uint64_t now_ms,
                                            size_t max_items, size_t *out_executed,
                                            size_t *out_expired) {
    const rec::Drain drain = r != nullptr ? rec::drainBatch(*r, now_ms, max_items) : rec::Drain{};
    if (out_executed != nullptr) *out_executed = drain.executed;
    if (out_expired != nullptr) *out_expired = drain.expired;
    return drain.executed;
}

extern "C" const char *haus_wifi_rec_state_name(haus_wifi_state_t st) { return rec::stateName(st); }
