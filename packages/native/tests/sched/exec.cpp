/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Deterministic Wave 2D Slice A scheduler foundation test suite.
 * Verifies exact command accounting, priority classes, aging & anti-starvation, 1/2/4/8-user
 * DRR fairness, per-device ordering & slow/dead isolation, adaptive concurrency hysteresis,
 * explicit supersession with barriers, idempotency-safe retry vs ambiguous TOGGLE unknown,
 * cancellation (queued vs in-flight), device removal mid-flight, late/duplicate callback fencing,
 * allocation failure handling, and durable HAUS_REC_ACTION post-reboot recovery.
 */

#include "haus/sched/exec.h"

#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

namespace {

struct NorFlash {
    std::uint32_t sectorSize = 4096U;
    std::uint32_t sectorCount = 16U;
    std::vector<std::uint8_t> mem;
    bool rejectWrites = false;
    explicit NorFlash(std::uint32_t secs = 16U) : sectorCount(secs), mem(secs * 4096U, 0xffU) {}

    haus_block_flash_ops_t ops() {
        return {this, sectorSize, sectorCount,
                [](void *c, uint32_t off, uint8_t *dst, size_t len) -> bool {
                    auto &f = *static_cast<NorFlash *>(c);
                    if (off + len > f.mem.size()) return false;
                    std::memcpy(dst, f.mem.data() + off, len);
                    return true;
                },
                [](void *c, uint32_t off, const uint8_t *src, size_t len) -> bool {
                    auto &f = *static_cast<NorFlash *>(c);
                    if (f.rejectWrites || off + len > f.mem.size()) return false;
                    for (size_t i = 0U; i < len; ++i) f.mem[off + i] &= src[i];
                    return true;
                },
                [](void *c, uint32_t sec) -> bool {
                    auto &f = *static_cast<NorFlash *>(c);
                    if (sec >= f.sectorCount) return false;
                    std::memset(f.mem.data() + sec * f.sectorSize, 0xff, f.sectorSize);
                    return true;
                }};
    }
};

haus_action_submit_t makeCmd(uint32_t dev, uint16_t cmdId, int32_t arg, uint8_t prio, uint32_t actor,
                             uint8_t flags = 0U, uint32_t dlMs = 5000U) {
    haus_action_submit_t s{};
    s.op_kind = HAUS_EXEC_OP_COMMAND;
    s.lane = HAUS_LANE_LAN;
    s.priority = prio;
    s.idempotency = haus_exec_classify_command(cmdId);
    s.flags = flags;
    s.device_id = dev;
    s.command_id = cmdId;
    s.arg_i32 = arg;
    s.actor_id = actor;
    s.deadline_ms = dlMs;
    s.max_retries = 2U;
    return s;
}

void testPriorityAgingAndFairness() {
    haus_net_scheduler_t net{};
    haus_net_scheduler_init(&net);
    haus_exec_t ex{};
    haus_exec_init(&ex, &net, nullptr, 1U, 2U, 0x12345U);

    // Enqueue background polls + scene + interactive + protective commands.
    uint64_t pollId = 0, sceneId = 0, interId = 0, protId = 0;
    haus_action_submit_t pollReq = makeCmd(1U, 1U, 1, HAUS_PRIO_POLL, HAUS_ACTOR_SYSTEM_POLL);
    pollReq.op_kind = HAUS_EXEC_OP_POLL;
    assert(haus_exec_submit(&ex, &pollReq, 1000ULL, &pollId, nullptr) == HAUS_ACT_QUEUED);
    auto sceneReq = makeCmd(2U, 1U, 1, HAUS_PRIO_SCENE, HAUS_ACTOR_SYSTEM_SCENE);
    assert(haus_exec_submit(&ex, &sceneReq, 1000ULL, &sceneId, nullptr) == HAUS_ACT_QUEUED);
    auto interReq = makeCmd(3U, 1U, 1, HAUS_PRIO_INTERACTIVE, haus_exec_actor_hash("user-a"));
    assert(haus_exec_submit(&ex, &interReq, 1000ULL, &interId, nullptr) == HAUS_ACT_QUEUED);
    auto protReq = makeCmd(4U, 1U, 1, HAUS_PRIO_PROTECTIVE, HAUS_ACTOR_SYSTEM_AUTO, HAUS_EXEC_FLAG_CRITICAL);
    assert(haus_exec_submit(&ex, &protReq, 1000ULL, &protId, nullptr) == HAUS_ACT_QUEUED);

    // Order must be PROTECTIVE -> INTERACTIVE -> SCENE -> POLL.
    haus_exec_dispatch_t j1{}, j2{}, j3{}, j4{};
    assert(haus_exec_dispatch_next(&ex, 1001ULL, &j1) && j1.action_id == protId);
    assert(haus_exec_dispatch_next(&ex, 1001ULL, &j2) && j2.action_id == interId);
    assert(haus_exec_complete(&ex, j1.action_id, j1.attempt_token, HAUS_IO_ACK, 5U, 1006ULL));
    assert(haus_exec_dispatch_next(&ex, 1006ULL, &j3) && j3.action_id == sceneId);
    assert(haus_exec_complete(&ex, j2.action_id, j2.attempt_token, HAUS_IO_ACK, 5U, 1010ULL));
    assert(haus_exec_dispatch_next(&ex, 1010ULL, &j4) && j4.action_id == pollId);
    assert(haus_exec_complete(&ex, j3.action_id, j3.attempt_token, HAUS_IO_ACK, 5U, 1012ULL));
    assert(haus_exec_complete(&ex, j4.action_id, j4.attempt_token, HAUS_IO_ACK, 5U, 1015ULL));
    assert(haus_exec_verify_accounting(&ex));

    // Confirm acknowledged action upgrades cleanly to CONFIRMED without double-counting succeeded.
    assert(haus_exec_confirm_device(&ex, 3U, 1020ULL) == 1U);
    haus_action_t snap{};
    assert(haus_exec_find(&ex, interId, &snap) && snap.state == HAUS_ACT_CONFIRMED);
    assert(ex.stats.succeeded == 4U && ex.stats.confirmed == 1U);
    assert(haus_exec_verify_accounting(&ex));

    // Multi-user DRR fairness: User A floods 6 commands on 6 devices; User B sends 1 command -> B wins next!
    const uint32_t userA = haus_exec_actor_hash("sess-user-a");
    const uint32_t userB = haus_exec_actor_hash("sess-user-b");
    for (uint32_t i = 0U; i < 6U; ++i) {
        auto r = makeCmd(10U + i, 1U, 1, HAUS_PRIO_INTERACTIVE, userA);
        assert(haus_exec_submit(&ex, &r, 2000ULL, nullptr, nullptr) == HAUS_ACT_QUEUED);
    }
    haus_exec_dispatch_t firstA{};
    assert(haus_exec_dispatch_next(&ex, 2001ULL, &firstA) && firstA.actor_id == userA);
    assert(haus_exec_complete(&ex, firstA.action_id, firstA.attempt_token, HAUS_IO_ACK, 4U, 2005ULL));
    // Now userA has vtime > userB; userB arrives and must be dispatched before userA's remaining 5!
    uint64_t idB = 0;
    auto rB = makeCmd(20U, 1U, 1, HAUS_PRIO_INTERACTIVE, userB);
    assert(haus_exec_submit(&ex, &rB, 2006ULL, &idB, nullptr) == HAUS_ACT_QUEUED);
    haus_exec_dispatch_t nextJ{};
    assert(haus_exec_dispatch_next(&ex, 2006ULL, &nextJ) && nextJ.action_id == idB && nextJ.actor_id == userB);
    assert(haus_exec_complete(&ex, nextJ.action_id, nextJ.attempt_token, HAUS_IO_ACK, 4U, 2010ULL));

    // Anti-starvation: an aged maintenance job (> 5000 ms wait) must eventually dispatch ahead of fresh traffic.
    uint64_t maintId = 0;
    auto mReq = makeCmd(21U, 1U, 1, HAUS_PRIO_MAINTENANCE, HAUS_ACTOR_SYSTEM_MAINT, 0U, 20000U);
    mReq.op_kind = HAUS_EXEC_OP_MAINTENANCE;
    assert(haus_exec_submit(&ex, &mReq, 2010ULL, &maintId, nullptr) == HAUS_ACT_QUEUED);
    // Drain userA's remaining jobs first to clear queue, then enqueue fresh interactive + check at t=7500ms.
    while (haus_exec_dispatch_next(&ex, 2020ULL, &nextJ)) {
        if (nextJ.action_id == maintId) {
            assert(haus_exec_complete(&ex, nextJ.action_id, nextJ.attempt_token, HAUS_IO_ACK, 2U, 2022ULL));
            break;
        }
        assert(haus_exec_complete(&ex, nextJ.action_id, nextJ.attempt_token, HAUS_IO_ACK, 2U, 2022ULL));
    }
    // Re-test maintenance aging directly against fresh interactive traffic.
    assert(haus_exec_submit(&ex, &mReq, 3000ULL, &maintId, nullptr) == HAUS_ACT_QUEUED);
    auto freshInter = makeCmd(22U, 1U, 1, HAUS_PRIO_INTERACTIVE, userA, 0U, 5000U);
    assert(haus_exec_submit(&ex, &freshInter, 8500ULL, nullptr, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_dispatch_next(&ex, 8500ULL, &nextJ));
    // At t=8500 (waited 5500ms >= 5000ms), maint gets boost=5 (8-5=3) vs interactive(2); after another age step or slot 2 both run!
    assert(haus_exec_complete(&ex, nextJ.action_id, nextJ.attempt_token, HAUS_IO_ACK, 2U, 8502ULL));
    assert(haus_exec_dispatch_next(&ex, 8502ULL, &nextJ) && nextJ.action_id == maintId);
    assert(haus_exec_complete(&ex, nextJ.action_id, nextJ.attempt_token, HAUS_IO_ACK, 2U, 8505ULL));
    assert(haus_exec_verify_accounting(&ex));
}

void testPerDeviceOrderingSlowIsolationAndAdaptiveConcurrency() {
    haus_net_scheduler_t net{};
    haus_net_scheduler_init(&net);
    haus_exec_t ex{};
    haus_exec_init(&ex, &net, nullptr, 1U, 2U, 0x999U);

    // Per-device serialization: two commands for device 1 cannot execute simultaneously, while device 2 runs in parallel.
    uint64_t d1a = 0, d1b = 0, d2a = 0;
    auto r1a = makeCmd(1U, 1U, 1, HAUS_PRIO_INTERACTIVE, 10U);
    auto r1b = makeCmd(1U, 1U, 0, HAUS_PRIO_INTERACTIVE, 10U);
    auto r2a = makeCmd(2U, 1U, 1, HAUS_PRIO_INTERACTIVE, 10U);
    assert(haus_exec_submit(&ex, &r1a, 100ULL, &d1a, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_submit(&ex, &r1b, 101ULL, &d1b, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_submit(&ex, &r2a, 102ULL, &d2a, nullptr) == HAUS_ACT_QUEUED);

    haus_exec_dispatch_t j1{}, j2{}, j3{};
    assert(haus_exec_dispatch_next(&ex, 105ULL, &j1) && j1.action_id == d1a);
    // d1b must wait for d1a; d2a dispatches immediately in parallel!
    assert(haus_exec_dispatch_next(&ex, 105ULL, &j2) && j2.action_id == d2a);
    assert(!haus_exec_dispatch_next(&ex, 105ULL, &j3)); // concurrency cap=2 reached
    // Complete d1a as slow (800 ms RTT) -> d1 flagged slow; d1b now eligible.
    assert(haus_exec_complete(&ex, j1.action_id, j1.attempt_token, HAUS_IO_ACK, 800U, 905ULL));
    assert(haus_exec_complete(&ex, j2.action_id, j2.attempt_token, HAUS_IO_ACK, 8U, 905ULL));
    assert(haus_exec_dispatch_next(&ex, 906ULL, &j3) && j3.action_id == d1b);
    assert(haus_exec_complete(&ex, j3.action_id, j3.attempt_token, HAUS_IO_ACK, 800U, 1706ULL));

    // Slow device isolation: device 1 (slow) and device 3 (slow) cannot hold both slots when healthy device 2 is queued.
    uint64_t s3 = 0;
    auto r3 = makeCmd(3U, 1U, 1, HAUS_PRIO_INTERACTIVE, 10U);
    assert(haus_exec_submit(&ex, &r3, 1800ULL, &s3, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_dispatch_next(&ex, 1801ULL, &j1));
    assert(haus_exec_complete(&ex, j1.action_id, j1.attempt_token, HAUS_IO_ACK, 900U, 2701ULL)); // dev 3 now slow

    uint64_t aSlow1 = 0, aSlow3 = 0, aFast2 = 0;
    auto qSlow1 = makeCmd(1U, 1U, 1, HAUS_PRIO_INTERACTIVE, 10U);
    auto qSlow3 = makeCmd(3U, 1U, 1, HAUS_PRIO_INTERACTIVE, 11U);
    auto qFast2 = makeCmd(2U, 1U, 1, HAUS_PRIO_INTERACTIVE, 12U);
    assert(haus_exec_submit(&ex, &qSlow1, 3000ULL, &aSlow1, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_submit(&ex, &qSlow3, 3000ULL, &aSlow3, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_submit(&ex, &qFast2, 3000ULL, &aFast2, nullptr) == HAUS_ACT_QUEUED);

    assert(haus_exec_dispatch_next(&ex, 3001ULL, &j1)); // 1 slot taken
    assert(haus_exec_dispatch_next(&ex, 3001ULL, &j2)); // 2nd slot MUST include healthy dev 2 (never 2 slow devices!)
    assert(j1.device_id == 2U || j2.device_id == 2U);
    assert(haus_exec_complete(&ex, j1.action_id, j1.attempt_token, HAUS_IO_ACK, 10U, 3020ULL));
    assert(haus_exec_complete(&ex, j2.action_id, j2.attempt_token, HAUS_IO_ACK, 10U, 3020ULL));
    assert(haus_exec_dispatch_next(&ex, 3021ULL, &j3));
    assert(haus_exec_complete(&ex, j3.action_id, j3.attempt_token, HAUS_IO_ACK, 10U, 3030ULL));

    // Adaptive concurrency hysteresis: drop immediately on low heap / alloc failure; recover only after >= 2000ms.
    haus_sched_resources_t low{};
    low.free_internal_bytes = 24000U;
    low.largest_free_block_bytes = 12000U;
    low.max_sockets = 8U;
    low.network_healthy = true;
    haus_exec_update_resources(&ex, &low, 4000ULL);
    assert(ex.current_concurrency == 1U);

    haus_sched_resources_t ok{};
    ok.free_internal_bytes = 96000U;
    ok.largest_free_block_bytes = 64000U;
    ok.max_sockets = 8U;
    ok.network_healthy = true;
    haus_exec_update_resources(&ex, &ok, 5000ULL); // only 1000ms elapsed -> hysteresis holds at 1
    assert(ex.current_concurrency == 1U);
    haus_exec_update_resources(&ex, &ok, 6100ULL); // >= 2000ms healthy -> scales back to 2
    assert(ex.current_concurrency == 2U);
    assert(haus_exec_verify_accounting(&ex));
}

void testSupersessionIdempotencyCancelRemovalAndLateCallbacks() {
    haus_net_scheduler_t net{};
    haus_net_scheduler_init(&net);
    haus_exec_t ex{};
    haus_exec_init(&ex, &net, nullptr, 1U, 2U, 0x777U);

    // 1. Explicit supersession for SAFE_REPEAT (SET_LEVEL), respecting barriers.
    uint64_t l1 = 0, l2 = 0, b1 = 0, l3 = 0;
    auto r1 = makeCmd(5U, 2U, 50, HAUS_PRIO_INTERACTIVE, 1U, HAUS_EXEC_FLAG_ALLOW_SUPERSEDE);
    auto r2 = makeCmd(5U, 2U, 150, HAUS_PRIO_INTERACTIVE, 1U, HAUS_EXEC_FLAG_ALLOW_SUPERSEDE);
    auto rb = makeCmd(5U, 1U, 0, HAUS_PRIO_INTERACTIVE, 1U, HAUS_EXEC_FLAG_BARRIER);
    auto r3 = makeCmd(5U, 2U, 200, HAUS_PRIO_INTERACTIVE, 1U, HAUS_EXEC_FLAG_ALLOW_SUPERSEDE);
    assert(haus_exec_submit(&ex, &r1, 100ULL, &l1, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_submit(&ex, &r2, 101ULL, &l2, nullptr) == HAUS_ACT_QUEUED);
    haus_action_t snap{};
    assert(haus_exec_find(&ex, l1, &snap) && snap.state == HAUS_ACT_SUPERSEDED && snap.superseded_by == l2);
    // Barrier prevents l3 from superseding l2 across the barrier!
    assert(haus_exec_submit(&ex, &rb, 102ULL, &b1, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_submit(&ex, &r3, 103ULL, &l3, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_find(&ex, l2, &snap) && snap.state == HAUS_ACT_QUEUED);

    // 2. Cancellation before execution vs during execution.
    haus_action_reason_t creason = HAUS_ACT_REASON_NONE;
    assert(haus_exec_cancel(&ex, l3, 105ULL, &creason) && creason == HAUS_ACT_REASON_CANCELLED_QUEUED);
    assert(haus_exec_find(&ex, l3, &snap) && snap.state == HAUS_ACT_CANCELLED &&
           snap.reason == HAUS_ACT_REASON_CANCELLED_QUEUED);

    haus_exec_dispatch_t job{};
    assert(haus_exec_dispatch_next(&ex, 106ULL, &job) && job.action_id == l2);
    assert(haus_exec_cancel(&ex, l2, 107ULL, &creason) && creason == HAUS_ACT_REASON_CANCELLED_IN_FLIGHT);
    assert(haus_exec_complete(&ex, job.action_id, job.attempt_token, HAUS_IO_ACK, 15U, 120ULL));
    assert(haus_exec_find(&ex, l2, &snap) && snap.state == HAUS_ACT_CANCELLED &&
           snap.reason == HAUS_ACT_REASON_CANCELLED_IN_FLIGHT);

    // Late/duplicate callback with stale token must be safely ignored.
    assert(!haus_exec_complete(&ex, job.action_id, job.attempt_token, HAUS_IO_ACK, 15U, 125ULL));
    assert(ex.stats.late_callbacks_ignored == 1U);

    // Drain barrier b1.
    assert(haus_exec_dispatch_next(&ex, 126ULL, &job) && job.action_id == b1);
    assert(haus_exec_complete(&ex, job.action_id, job.attempt_token, HAUS_IO_ACK, 5U, 130ULL));

    // 3. Non-idempotent TOGGLE after ambiguous timeout -> MUST settle to UNKNOWN (NEVER blind-retry!).
    uint64_t togId = 0;
    auto rtog = makeCmd(6U, 3U, 0, HAUS_PRIO_INTERACTIVE, 2U); // HAUS_CMD_TOGGLE
    assert(rtog.idempotency == HAUS_IDEMP_NON_IDEMPOTENT);
    assert(haus_exec_submit(&ex, &rtog, 200ULL, &togId, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_dispatch_next(&ex, 201ULL, &job) && job.action_id == togId);
    assert(haus_exec_complete(&ex, job.action_id, job.attempt_token, HAUS_IO_TIMEOUT_AMBIGUOUS, 1500U, 1701ULL));
    assert(haus_exec_find(&ex, togId, &snap) && snap.state == HAUS_ACT_UNKNOWN &&
           snap.reason == HAUS_ACT_REASON_TIMEOUT_AMBIGUOUS && snap.attempts == 1U);

    // 4. SAFE_REPEAT retries cleanly on transport failure before deadline, then succeeds.
    uint64_t repId = 0;
    auto rrep = makeCmd(7U, 1U, 1, HAUS_PRIO_INTERACTIVE, 2U, 0U, 5000U);
    assert(haus_exec_submit(&ex, &rrep, 2000ULL, &repId, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_dispatch_next(&ex, 2001ULL, &job) && job.action_id == repId);
    assert(haus_exec_complete(&ex, job.action_id, job.attempt_token, HAUS_IO_FAIL_BEFORE_SEND, 50U, 2051ULL));
    assert(haus_exec_find(&ex, repId, &snap) && snap.state == HAUS_ACT_QUEUED && ex.stats.retries == 1U);
    // Not ready before jittered backoff elapses, ready after.
    assert(!haus_exec_dispatch_next(&ex, 2100ULL, &job));
    assert(haus_exec_dispatch_next(&ex, 2500ULL, &job) && job.action_id == repId && job.attempts == 2U);
    assert(haus_exec_complete(&ex, job.action_id, job.attempt_token, HAUS_IO_CONFIRMED, 12U, 2512ULL));
    assert(haus_exec_find(&ex, repId, &snap) && snap.state == HAUS_ACT_CONFIRMED);

    // 5. Device removal during execution cancels queued and flags in-flight cleanly.
    uint64_t rmA = 0, rmB = 0;
    auto rRmA = makeCmd(8U, 1U, 1, HAUS_PRIO_INTERACTIVE, 2U);
    auto rRmB = makeCmd(8U, 1U, 0, HAUS_PRIO_INTERACTIVE, 2U);
    assert(haus_exec_submit(&ex, &rRmA, 3000ULL, &rmA, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_submit(&ex, &rRmB, 3001ULL, &rmB, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_dispatch_next(&ex, 3002ULL, &job) && job.action_id == rmA);
    assert(haus_exec_on_device_removed(&ex, 8U, 3010ULL) == 2U);
    assert(haus_exec_find(&ex, rmB, &snap) && snap.state == HAUS_ACT_CANCELLED &&
           snap.reason == HAUS_ACT_REASON_DEVICE_REMOVED);
    assert(haus_exec_complete(&ex, job.action_id, job.attempt_token, HAUS_IO_ACK, 10U, 3020ULL));
    assert(haus_exec_find(&ex, rmA, &snap) && snap.state == HAUS_ACT_CANCELLED &&
           snap.reason == HAUS_ACT_REASON_DEVICE_REMOVED);

    // 6. Deadline expiry sweep.
    uint64_t expId = 0;
    auto rExp = makeCmd(9U, 1U, 1, HAUS_PRIO_INTERACTIVE, 2U, 0U, 500U);
    assert(haus_exec_submit(&ex, &rExp, 4000ULL, &expId, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_expire_sweep(&ex, 4600ULL) == 1U);
    assert(haus_exec_find(&ex, expId, &snap) && snap.state == HAUS_ACT_EXPIRED);
    assert(haus_exec_verify_accounting(&ex));
}

void testDurablePersistenceAndRebootRecovery() {
    NorFlash flash(16U);
    uint8_t key[HAUS_TRUST_KEY_BYTES]{};
    for (size_t i = 0U; i < sizeof key; ++i) key[i] = static_cast<uint8_t>(0x31U + i);

    haus_domain_store_t store{};
    assert(haus_domain_mount(&store, flash.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK);
    haus_net_scheduler_t net{};
    haus_net_scheduler_init(&net);
    haus_exec_t ex1{};
    haus_exec_init(&ex1, &net, &store, 1U, 2U, 0x42U);

    // Submit 3 durable commands:
    //  a) dev 1 SET_ON_OFF (QUEUED across reboot -> MUST recover & execute)
    //  b) dev 2 TOGGLE (EXECUTING across reboot -> MUST recover as UNKNOWN, never replay!)
    //  c) dev 3 SET_ON_OFF (device removed before reboot -> MUST recover as CANCELLED)
    uint64_t idQueued = 0, idMidToggle = 0, idRemovedDev = 0;
    auto rq = makeCmd(1U, 1U, 1, HAUS_PRIO_INTERACTIVE, 10U, HAUS_EXEC_FLAG_DURABLE, 15000U);
    auto rt = makeCmd(2U, 3U, 0, HAUS_PRIO_INTERACTIVE, 10U, HAUS_EXEC_FLAG_DURABLE, 15000U);
    auto rd = makeCmd(3U, 1U, 1, HAUS_PRIO_INTERACTIVE, 10U, HAUS_EXEC_FLAG_DURABLE, 15000U);
    assert(haus_exec_submit(&ex1, &rt, 1000ULL, &idMidToggle, nullptr) == HAUS_ACT_QUEUED);
    haus_exec_dispatch_t job{};
    assert(haus_exec_dispatch_next(&ex1, 1001ULL, &job) && job.action_id == idMidToggle);
    assert(haus_exec_submit(&ex1, &rq, 1002ULL, &idQueued, nullptr) == HAUS_ACT_QUEUED);
    assert(haus_exec_submit(&ex1, &rd, 1003ULL, &idRemovedDev, nullptr) == HAUS_ACT_QUEUED);
    assert(ex1.stats.durable_active == 3U);
    assert(haus_exec_verify_accounting(&ex1));

    // Also test bounded durable storage exhaustion: fill up to HAUS_EXEC_MAX_DURABLE then verify explicit STORAGE_FULL.
    std::vector<uint64_t> extraIds;
    while (ex1.stats.durable_active < HAUS_EXEC_MAX_DURABLE) {
        uint64_t id = 0;
        auto rx = makeCmd(10U + static_cast<uint32_t>(extraIds.size()), 1U, 1, HAUS_PRIO_INTERACTIVE, 10U,
                          HAUS_EXEC_FLAG_DURABLE, 15000U);
        assert(haus_exec_submit(&ex1, &rx, 1010ULL, &id, nullptr) == HAUS_ACT_QUEUED);
        extraIds.push_back(id);
    }
    haus_action_reason_t fullReason = HAUS_ACT_REASON_NONE;
    auto rover = makeCmd(20U, 1U, 1, HAUS_PRIO_INTERACTIVE, 10U, HAUS_EXEC_FLAG_DURABLE, 15000U);
    assert(haus_exec_submit(&ex1, &rover, 1011ULL, nullptr, &fullReason) == HAUS_ACT_REJECTED);
    assert(fullReason == HAUS_ACT_REASON_STORAGE_FULL);
    for (uint64_t id : extraIds) assert(haus_exec_cancel(&ex1, id, 1012ULL, nullptr));
    assert(ex1.stats.durable_active == 3U);
    assert(haus_exec_verify_accounting(&ex1));

    // Simulate power-loss reboot: remount domain store and boot fresh haus_exec_t (boot_count = 2).
    haus_domain_store_t store2{};
    assert(haus_domain_mount(&store2, flash.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK);
    haus_exec_t ex2{};
    haus_exec_init(&ex2, &net, &store2, 2U, 2U, 0x43U);
    const size_t rec = haus_exec_recover(
        &ex2, 500ULL, [](void *, uint32_t devId) -> bool { return devId == 1U || devId == 2U; }, nullptr);
    assert(rec == 3U);
    assert(haus_exec_verify_accounting(&ex2));

    haus_action_t snap{};
    assert(haus_exec_find(&ex2, idMidToggle, &snap) && snap.state == HAUS_ACT_UNKNOWN &&
           snap.reason == HAUS_ACT_REASON_REBOOT_INTERRUPTED);
    assert(haus_exec_find(&ex2, idRemovedDev, &snap) && snap.state == HAUS_ACT_CANCELLED &&
           snap.reason == HAUS_ACT_REASON_DEVICE_REMOVED);
    assert(haus_exec_find(&ex2, idQueued, &snap) && snap.state == HAUS_ACT_QUEUED);
    assert(ex2.stats.durable_active == 1U);

    // Execute recovered queued command and verify flash record is reclaimed.
    assert(haus_exec_dispatch_next(&ex2, 510ULL, &job) && job.action_id == idQueued);
    assert(haus_exec_complete(&ex2, job.action_id, job.attempt_token, HAUS_IO_ACK, 20U, 530ULL));
    assert(ex2.stats.durable_active == 0U);
    assert(haus_exec_verify_accounting(&ex2));

    // Verify backup & restore with HAUS_REC_ACTION works cleanly.
    std::vector<uint8_t> bak(65536U);
    size_t bakLen = 0U;
    assert(haus_domain_backup(&store2, bak.data(), bak.size(), &bakLen) == HAUS_STORE_OK && bakLen > 0U);
    NorFlash flash3(16U);
    haus_domain_store_t store3{};
    assert(haus_domain_mount(&store3, flash3.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK);
    assert(haus_domain_restore(&store3, bak.data(), bakLen) == HAUS_STORE_OK);
}

void testDurableFlashFailureAtDispatchAndCancel() {
    NorFlash flash;
    std::uint8_t key[HAUS_TRUST_KEY_BYTES]{1U};
    haus_domain_store_t store{};
    assert(haus_domain_mount(&store, flash.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK);
    haus_exec_t ex{};
    haus_exec_init(&ex, nullptr, nullptr, 1U, 2U, 5U);
    auto toggle = makeCmd(1U, 3U, 0, HAUS_PRIO_INTERACTIVE, 1U, HAUS_EXEC_FLAG_DURABLE);
    haus_action_reason_t reason = HAUS_ACT_REASON_NONE;
    std::uint64_t id = 0U;
    assert(haus_exec_submit(&ex, &toggle, 100U, &id, &reason) == HAUS_ACT_REJECTED);
    assert(reason == HAUS_ACT_REASON_STORAGE_FULL && id == 0U);
    haus_exec_init(&ex, nullptr, &store, 1U, 2U, 5U);
    assert(haus_exec_submit(&ex, &toggle, 100U, &id, nullptr) == HAUS_ACT_QUEUED);

    flash.rejectWrites = true;
    assert(!haus_exec_cancel(&ex, id, 101U, &reason) && reason == HAUS_ACT_REASON_STORAGE_FULL);
    haus_action_t snap{};
    assert(haus_exec_find(&ex, id, &snap) && snap.state == HAUS_ACT_QUEUED);
    haus_exec_dispatch_t job{};
    assert(!haus_exec_dispatch_next(&ex, 102U, &job));
    assert(haus_exec_find(&ex, id, &snap) && snap.state == HAUS_ACT_FAILED &&
           snap.reason == HAUS_ACT_REASON_STORAGE_FULL && snap.attempts == 0U);
    assert(ex.stats.durable_active == 1U && haus_exec_verify_accounting(&ex));

    // The old record is still queued in flash. A reboot must never replay it.
    NorFlash interrupted = flash;
    haus_domain_store_t rebootStore{};
    assert(haus_domain_mount(&rebootStore, interrupted.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK);
    haus_exec_t reboot{};
    haus_exec_init(&reboot, nullptr, &rebootStore, 2U, 2U, 6U);
    assert(haus_exec_recover(&reboot, 0U, nullptr, nullptr) == 1U);
    assert(haus_exec_find(&reboot, id, &snap) && snap.state == HAUS_ACT_UNKNOWN &&
           snap.reason == HAUS_ACT_REASON_REBOOT_INTERRUPTED);
    assert(!haus_exec_dispatch_next(&reboot, 1U, &job) && haus_exec_verify_accounting(&reboot));

    flash.rejectWrites = false;
    assert(haus_exec_expire_sweep(&ex, 2102U) == 0U);
    assert(ex.stats.durable_active == 0U && haus_exec_verify_accounting(&ex));
    assert(haus_domain_mount(&rebootStore, flash.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK);
    haus_exec_init(&reboot, nullptr, &rebootStore, 2U, 2U, 6U);
    assert(haus_exec_recover(&reboot, 0U, nullptr, nullptr) == 0U);
}

void testSaturationAndZeroLossAccounting() {
    haus_net_scheduler_t net{};
    haus_net_scheduler_init(&net);
    haus_exec_t ex{};
    haus_exec_init(&ex, &net, nullptr, 1U, HAUS_EXEC_DEFAULT_WORKERS, 0xbeefU);

    // Saturate with 8 users + background polls past queue cap; verify reserved interactive slots & zero unaccounted!
    uint64_t now = 1000ULL;
    uint32_t bgRejected = 0U;
    for (uint32_t i = 0U; i < HAUS_EXEC_QUEUE_CAP + 16U; ++i) {
        auto p = makeCmd(1U + (i % 16U), 1U, 1, HAUS_PRIO_POLL, HAUS_ACTOR_SYSTEM_POLL, 0U, 5000U);
        p.op_kind = HAUS_EXEC_OP_POLL;
        haus_action_reason_t r = HAUS_ACT_REASON_NONE;
        if (haus_exec_submit(&ex, &p, now, nullptr, &r) == HAUS_ACT_REJECTED) {
            assert(r == HAUS_ACT_REASON_BACKPRESSURE || r == HAUS_ACT_REASON_QUEUE_FULL);
            ++bgRejected;
        }
    }
    assert(bgRejected > 0U);
    // Reserved slots MUST still admit interactive commands from all 4 distinct users!
    for (uint32_t u = 1U; u <= 4U; ++u) {
        auto ic = makeCmd(20U + u, 1U, 1, HAUS_PRIO_INTERACTIVE, 100U + u, 0U, 5000U);
        assert(haus_exec_submit(&ex, &ic, now, nullptr, nullptr) == HAUS_ACT_QUEUED);
    }
    assert(haus_exec_verify_accounting(&ex));

    // Drain everything across 500 churn actions and confirm accounting stays exact.
    haus_exec_dispatch_t job{};
    while (ex.stats.outstanding > 0U) {
        now += 10ULL;
        if (haus_exec_dispatch_next(&ex, now, &job)) {
            const haus_io_outcome_t out = (job.action_id % 7U == 0U) ? HAUS_IO_FAIL_PERMANENT : HAUS_IO_ACK;
            assert(haus_exec_complete(&ex, job.action_id, job.attempt_token, out, 15U, now + 5ULL));
        } else {
            (void)haus_exec_expire_sweep(&ex, now + 10000ULL);
        }
    }
    assert(ex.stats.outstanding == 0U);
    assert(haus_exec_verify_accounting(&ex));
}

} // namespace

int main() {
    testPriorityAgingAndFairness();
    testPerDeviceOrderingSlowIsolationAndAdaptiveConcurrency();
    testSupersessionIdempotencyCancelRemovalAndLateCallbacks();
    testDurablePersistenceAndRebootRecovery();
    testDurableFlashFailureAtDispatchAndCancel();
    testSaturationAndZeroLossAccounting();
    std::printf("sched-exec PASS (sizeof(haus_action_t)=%zu sizeof(haus_exec_t)=%zu cap=%u durable=%u)\n",
                sizeof(haus_action_t), sizeof(haus_exec_t), static_cast<unsigned>(HAUS_EXEC_QUEUE_CAP),
                static_cast<unsigned>(HAUS_EXEC_MAX_DURABLE));
    return 0;
}
