/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the C++23 Wi-Fi recovery against the C11 implementation it replaced
 * (tests/reference/recovery.c, linked under ref_* names). The embedded C ABI build, the host
 * profile and the reference run the same seeded random event sequences; every decision,
 * callback and state field must match.
 */

#include "haus/host/recovery.hpp"
#include "haus/recovery.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

extern "C" {
void ref_wifi_rec_init(haus_wifi_recovery_t *r, uint64_t now_ms, uint32_t seed, bool provisioned);
void ref_wifi_rec_set_ota(haus_wifi_recovery_t *r, bool ota_in_progress);
void ref_wifi_rec_set_provisioned(haus_wifi_recovery_t *r, bool provisioned);
haus_wifi_state_t ref_wifi_rec_begin_connect(haus_wifi_recovery_t *r);
haus_wifi_state_t ref_wifi_rec_on_associated(haus_wifi_recovery_t *r);
haus_wifi_state_t ref_wifi_rec_on_got_ip(haus_wifi_recovery_t *r, uint64_t now_ms, bool wan);
haus_wifi_state_t ref_wifi_rec_on_wan_probe(haus_wifi_recovery_t *r, bool wan_reachable);
haus_wifi_rec_decision_t ref_wifi_rec_on_failure(haus_wifi_recovery_t *r, haus_rec_reason_t reason,
                                                 uint64_t now_ms);
bool ref_wifi_rec_lan_ready(const haus_wifi_recovery_t *r);
bool ref_wifi_rec_enqueue_post(haus_wifi_recovery_t *r, haus_post_stage_t stage, uint8_t priority,
                               bool is_state_sync, uint32_t endpoint_id, uint64_t now_ms,
                               uint32_t ttl_ms, haus_rec_action_fn_t fn, void *ctx);
size_t ref_wifi_rec_drain_batch(haus_wifi_recovery_t *r, uint64_t now_ms, size_t max_items,
                                size_t *out_executed, size_t *out_expired);
const char *ref_wifi_rec_state_name(haus_wifi_state_t st);
}

namespace {

namespace rec = haus::recovery;

std::vector<uint32_t> calls[3];
int sides[3] = {0, 1, 2};

bool record(void *ctx, uint32_t endpoint) {
    calls[*static_cast<int *>(ctx)].push_back(endpoint);
    return (endpoint & 1U) == 0U;
}

struct Random {
    uint64_t state;
    uint64_t next() {
        state ^= state >> 12U;
        state ^= state << 25U;
        state ^= state >> 27U;
        return state * 2685821657736338717ULL;
    }
    uint32_t below(uint32_t bound) { return static_cast<uint32_t>(next() % bound); }
};

[[noreturn]] void fail(uint64_t seed, int step, const char *what) {
    std::fprintf(stderr, "recovery differential FAILED: seed=%llu step=%d %s\n",
                 static_cast<unsigned long long>(seed), step, what);
    std::exit(1);
}

bool sameAction(const haus_rec_queued_action_t &a, const haus_rec_queued_action_t &b) {
    if (a.in_use != b.in_use) return false;
    return a.in_use == 0U ||
           (a.stage == b.stage && a.priority == b.priority && a.is_state_sync == b.is_state_sync &&
            a.endpoint_id == b.endpoint_id && a.ttl_ms == b.ttl_ms &&
            a.enqueued_ms == b.enqueued_ms && a.fn == b.fn);
}

template <typename A> bool sameState(const A &a, const haus_wifi_recovery_t &b) {
    if (std::size(a.queue) != HAUS_REC_QUEUE_CAP) return false;
    for (size_t i = 0; i < HAUS_REC_QUEUE_CAP; ++i)
        if (!sameAction(a.queue[i], b.queue[i])) return false;
    for (size_t i = 0; i < 5; ++i)
        if (a.escalation_counts[i] != b.escalation_counts[i]) return false;
    for (size_t i = 0; i < HAUS_REC_REBOOT_WINDOW_MAX; ++i)
        if (a.reboot_history_ms[i] != b.reboot_history_ms[i]) return false;
    return a.state == b.state && a.escalation == b.escalation && a.last_reason == b.last_reason &&
           a.prng == b.prng && a.total_attempts == b.total_attempts &&
           a.consecutive_failures == b.consecutive_failures &&
           a.successful_reconnects == b.successful_reconnects &&
           a.current_backoff_ms == b.current_backoff_ms && a.l2_threshold == b.l2_threshold &&
           a.l3_threshold == b.l3_threshold && a.l4_threshold == b.l4_threshold &&
           a.min_uptime_before_reboot_ms == b.min_uptime_before_reboot_ms &&
           a.reboots_triggered == b.reboots_triggered &&
           a.expired_queued_cmds == b.expired_queued_cmds && a.boot_ms == b.boot_ms &&
           a.last_disconnect_ms == b.last_disconnect_ms && a.auth_failures == b.auth_failures &&
           a.provisioned == b.provisioned && a.wan_reachable == b.wan_reachable &&
           a.ota_in_progress == b.ota_in_progress;
}

bool sameDecision(const haus_wifi_rec_decision_t &a, const haus_wifi_rec_decision_t &b) {
    return a.state == b.state && a.escalation == b.escalation &&
           a.next_retry_delay_ms == b.next_retry_delay_ms && a.reboot_allowed == b.reboot_allowed &&
           a.lan_operational == b.lan_operational && a.cloud_operational == b.cloud_operational &&
           a.credentials_preserved == b.credentials_preserved;
}

enum class Kind { Failure, Begin, Associated, GotIp, WanProbe, Provision, Ota, Enqueue, Drain };

struct Op {
    Kind kind = Kind::Drain;
    uint64_t at = 0;
    haus_rec_reason_t reason = HAUS_REC_REASON_UNKNOWN;
    bool flag = false;
    haus_post_stage_t stage = HAUS_POST_STAGE_NETIF_MDNS;
    uint8_t priority = 0;
    bool sync = false;
    uint32_t endpoint = 0;
    uint32_t ttl = 0;
    bool withFn = true;
    size_t max = 0;
};

/** The three implementations driven by one event stream; any divergence fails the test. */
class Lockstep {
  public:
    Lockstep(uint64_t seed, uint64_t now, uint32_t prngSeed, bool provisioned)
        : seed_(seed), host_(HAUS_REC_QUEUE_CAP, now, prngSeed, provisioned) {
        haus_wifi_rec_init(&impl_, now, prngSeed, provisioned);
        ref_wifi_rec_init(&ref_, now, prngSeed, provisioned);
        for (auto &side : calls) side.clear();
    }

    const haus_wifi_recovery_t &reference() const { return ref_; }

    void apply(const Op &op) {
        const uint64_t now = op.at;
        switch (op.kind) {
        case Kind::Failure: {
            const auto expected = ref_wifi_rec_on_failure(&ref_, op.reason, now);
            check(sameDecision(haus_wifi_rec_on_failure(&impl_, op.reason, now), expected) &&
                      sameDecision(rec::onFailure(host_, op.reason, now), expected),
                  "failure decision");
            break;
        }
        case Kind::Begin: {
            const auto expected = ref_wifi_rec_begin_connect(&ref_);
            check(haus_wifi_rec_begin_connect(&impl_) == expected && rec::beginConnect(host_) == expected,
                  "begin connect");
            break;
        }
        case Kind::Associated: {
            const auto expected = ref_wifi_rec_on_associated(&ref_);
            check(haus_wifi_rec_on_associated(&impl_) == expected && rec::onAssociated(host_) == expected,
                  "associated");
            break;
        }
        case Kind::GotIp: {
            const auto expected = ref_wifi_rec_on_got_ip(&ref_, now, op.flag);
            check(haus_wifi_rec_on_got_ip(&impl_, now, op.flag) == expected &&
                      rec::onGotIp(host_, op.flag) == expected,
                  "got ip");
            break;
        }
        case Kind::WanProbe: {
            const auto expected = ref_wifi_rec_on_wan_probe(&ref_, op.flag);
            check(haus_wifi_rec_on_wan_probe(&impl_, op.flag) == expected &&
                      rec::onWanProbe(host_, op.flag) == expected,
                  "wan probe");
            break;
        }
        case Kind::Provision:
            haus_wifi_rec_set_provisioned(&impl_, op.flag);
            ref_wifi_rec_set_provisioned(&ref_, op.flag);
            rec::setProvisioned(host_, op.flag);
            break;
        case Kind::Ota:
            haus_wifi_rec_set_ota(&impl_, op.flag);
            ref_wifi_rec_set_ota(&ref_, op.flag);
            host_.ota_in_progress = op.flag ? 1U : 0U;
            break;
        case Kind::Enqueue: {
            const auto fn = op.withFn ? record : nullptr;
            const bool expected = ref_wifi_rec_enqueue_post(&ref_, op.stage, op.priority, op.sync,
                                                            op.endpoint, now, op.ttl, fn, &sides[1]);
            check(haus_wifi_rec_enqueue_post(&impl_, op.stage, op.priority, op.sync, op.endpoint, now,
                                             op.ttl, fn, &sides[0]) == expected &&
                      rec::enqueuePost(host_, op.stage, op.priority, op.sync, op.endpoint, now, op.ttl,
                                       fn, &sides[2]) == expected,
                  "enqueue post");
            break;
        }
        case Kind::Drain: {
            size_t refRun = 0, refExpired = 0, implRun = 0, implExpired = 0;
            const size_t expected = ref_wifi_rec_drain_batch(&ref_, now, op.max, &refRun, &refExpired);
            const size_t got = haus_wifi_rec_drain_batch(&impl_, now, op.max, &implRun, &implExpired);
            const rec::Drain drain = rec::drainBatch(host_, now, op.max);
            check(got == expected && implRun == refRun && implExpired == refExpired &&
                      drain.executed == refRun && drain.expired == refExpired,
                  "drain");
        }
        }
        check(haus_wifi_rec_lan_ready(&impl_) == ref_wifi_rec_lan_ready(&ref_), "lan ready");
        check(sameState(impl_, ref_), "state");
        check(sameState(host_, ref_), "host profile state");
        check(calls[0] == calls[1] && calls[2] == calls[1], "callbacks");
        ++step_;
    }

  private:
    void check(bool ok, const char *what) const {
        if (!ok) fail(seed_, step_, what);
    }

    uint64_t seed_;
    int step_ = 0;
    haus_wifi_recovery_t impl_{};
    haus_wifi_recovery_t ref_{};
    rec::Host host_;
};

/** Random events; "outage" seeds fail far more often than they reconnect, reaching L3/L4. */
Op randomOp(Random &rng, uint64_t &now, bool outage) {
    const uint32_t gap = rng.below(10);
    now += gap == 0 ? rng.below(4000000) : gap < 3 ? rng.below(120000) : rng.below(3000);
    Op op;
    op.at = now;
    op.flag = rng.below(2) == 0;
    const uint32_t pick = rng.below(outage ? 40 : 11);
    if (outage && pick >= 11) {
        op.kind = pick < 38 ? Kind::Failure : Kind::GotIp;
        op.reason = static_cast<haus_rec_reason_t>(rng.below(12));
        return op;
    }
    switch (pick) {
    case 0:
    case 1:
        op.kind = Kind::Failure;
        op.reason = static_cast<haus_rec_reason_t>(rng.below(12));
        break;
    case 2: op.kind = Kind::Begin; break;
    case 3: op.kind = Kind::Associated; break;
    case 4: op.kind = Kind::GotIp; break;
    case 5: op.kind = Kind::WanProbe; break;
    case 6: op.kind = rng.below(8) == 0 ? Kind::Provision : Kind::Ota; break;
    case 7:
    case 8:
        op.kind = Kind::Enqueue;
        op.stage = static_cast<haus_post_stage_t>(rng.below(7));
        op.priority = static_cast<uint8_t>(rng.below(20));
        op.sync = rng.below(4) == 0;
        op.endpoint = rng.below(1000);
        op.ttl = rng.below(3) == 0 ? 0U : rng.below(20000);
        op.withFn = rng.below(20) != 0;
        break;
    default:
        op.kind = Kind::Drain;
        op.max = rng.below(8);
    }
    return op;
}

uint32_t run(uint64_t seed, int steps) {
    Random rng{seed | 1U};
    uint64_t now = 1 + rng.below(1000);
    const uint32_t prngSeed = rng.below(4) == 0 ? 0U : static_cast<uint32_t>(rng.next());
    const bool provisioned = rng.below(5) != 0;
    const bool outage = rng.below(2) == 0;
    Lockstep lockstep(seed, now, prngSeed, provisioned);
    for (int step = 0; step < steps; ++step) lockstep.apply(randomOp(rng, now, outage));
    return lockstep.reference().reboots_triggered;
}

Op at(Kind kind, uint64_t time, haus_rec_reason_t reason = HAUS_REC_REASON_BEACON_TIMEOUT,
      bool flag = true) {
    Op op;
    op.kind = kind;
    op.at = time;
    op.reason = reason;
    op.flag = flag;
    return op;
}

/** Exact uptime, reboot-window, OTA and authentication boundaries, in lockstep. */
void edges() {
    constexpr uint64_t boot = 1000;
    Lockstep l(0, boot, 42, true);
    l.apply(at(Kind::Begin, boot));
    l.apply(at(Kind::Associated, boot));
    l.apply(at(Kind::GotIp, boot));
    for (uint64_t i = 1; i <= 35; ++i) l.apply(at(Kind::Failure, boot + i));
    l.apply(at(Kind::Failure, boot + 299999)); // 36th: L4 threshold, uptime one ms short
    l.apply(at(Kind::Failure, boot + 300000)); // uptime reached: first reboot
    const uint64_t first = boot + 300000;
    l.apply(at(Kind::Failure, first));          // second reboot inside the hour
    l.apply(at(Kind::Failure, first));          // window full: L3 instead
    l.apply(at(Kind::Failure, first + 3600000)); // still inside the window (inclusive)
    l.apply(at(Kind::Ota, first + 3600001));
    l.apply(at(Kind::Failure, first + 3600001)); // OTA blocks the reboot
    l.apply(at(Kind::Ota, first + 3600001, HAUS_REC_REASON_UNKNOWN, false));
    l.apply(at(Kind::Failure, first + 3600001)); // window expired: third reboot
    if (l.reference().reboots_triggered != 3U) fail(0, -3, "edge scenario did not reach reboots");
    l.apply(at(Kind::GotIp, first + 3600002));
    for (int i = 0; i < 4; ++i)
        l.apply(at(Kind::Failure, first + 3600003, HAUS_REC_REASON_WRONG_PASSWORD));
    l.apply(at(Kind::Failure, first + 3600003, HAUS_REC_REASON_BEACON_TIMEOUT)); // resets auth
    for (int i = 0; i < 5; ++i) l.apply(at(Kind::Failure, first + 3600004, HAUS_REC_REASON_AUTH_FAIL));
    if (l.reference().state != HAUS_NET_AUTHENTICATION_REQUIRED) fail(0, -3, "edge scenario auth");
    l.apply(at(Kind::Provision, first + 3600005, HAUS_REC_REASON_UNKNOWN, false));
    l.apply(at(Kind::Failure, first + 3600005));
    l.apply(at(Kind::Begin, first + 3600005));
}

} // namespace

int main() {
    haus_wifi_rec_init(nullptr, 0, 0, true);
    size_t executed = 7;
    size_t expired = 7;
    if (haus_wifi_rec_drain_batch(nullptr, 0, 4, &executed, &expired) != 0 || executed != 0 ||
        expired != 0 || haus_wifi_rec_lan_ready(nullptr) ||
        !haus_wifi_rec_on_failure(nullptr, HAUS_REC_REASON_UNKNOWN, 0).credentials_preserved)
        fail(0, -1, "null handling");
    // 0..15 is the value range of the enum (largest enumerator 10); 11..15 must name UNKNOWN.
    for (int state = 0; state <= 15; ++state) {
        const auto st = static_cast<haus_wifi_state_t>(state);
        if (std::strcmp(haus_wifi_rec_state_name(st), ref_wifi_rec_state_name(st)) != 0)
            fail(0, state, "state name");
    }
    edges();
    unsigned long long total = 0;
    unsigned long long reboots = 0;
    for (uint64_t seed = 1; seed <= 400; ++seed) {
        reboots += run(seed * 0xD1B54A32D192ED03ULL, 2000);
        total += 2000;
    }
    if (reboots == 0) fail(0, -4, "random outages never reached a controlled reboot");
    // A host queue larger than any embedded build keeps the same stage ordering.
    rec::Host large(512, 0, 7, true);
    static_cast<void>(rec::onGotIp(large, true));
    calls[2].clear();
    for (uint32_t i = 0; i < 600; ++i)
        static_cast<void>(rec::enqueuePost(large, static_cast<haus_post_stage_t>(6 - i % 7), 1, false, i,
                                           0, 0, record, &sides[2]));
    const rec::Drain drain = rec::drainBatch(large, 1, 1000);
    if (large.queue.size() != 512 || drain.executed != 512 || calls[2].front() % 7 != 6 ||
        calls[2].back() % 7 != 0)
        fail(0, -2, "host profile capacity");
    std::printf("recovery differential passed: %llu events, 400 seeds, %llu reboots, edges, C++23 ABI == "
                "host profile == C11 (queue=%u)\n",
                total, reboots, static_cast<unsigned>(HAUS_REC_QUEUE_CAP));
    return 0;
}
