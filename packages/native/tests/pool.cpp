/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the C++23 bounded resources against the C11 code they replaced
 * (tests/reference/pool.c, linked under ref_* names). The embedded C ABI build, the host profile
 * at the embedded capacities and the reference run the same seeded random operations; every
 * result and every field (block contents included, so zeroization is checked) must match. Then
 * the host profile runs with capacities the embedded tables cannot hold.
 */

#include "haus/host/pool.hpp"
#include "haus/pool.h"
#include "pool/common.hpp"
#include "pool/stream.hpp"

#include <algorithm>
#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

extern "C" {
void ref_comm_pool_init(haus_comm_pool_t *pool);
uint8_t *ref_comm_pool_acquire(haus_comm_pool_t *pool, size_t min_bytes);
bool ref_comm_pool_release(haus_comm_pool_t *pool, uint8_t *ptr);
void ref_comm_pool_release_all(haus_comm_pool_t *pool);
void ref_lifetime_init(haus_lifetime_mgr_t *m, bool ble_release_permitted, uint32_t max_commissioning_ms);
bool ref_lifetime_begin_commissioning(haus_lifetime_mgr_t *m, bool needs_ble, uint64_t now_mono_ms);
bool ref_lifetime_end_commissioning(haus_lifetime_mgr_t *m, haus_comm_pool_t *pool, bool still_required);
void ref_conn_pool_init(haus_conn_pool_t *cp);
haus_conn_slot_t *ref_conn_pool_acquire(haus_conn_pool_t *cp, uint32_t device_id, uint8_t proto_tag,
                                        bool critical, uint64_t now_mono_ms, int *evicted_fd);
void ref_backoff_init(haus_backoff_t *b, uint32_t base_ms, uint32_t max_ms);
void ref_backoff_reset(haus_backoff_t *b);
uint32_t ref_backoff_record_failure(haus_backoff_t *b, uint64_t now_mono_ms);
bool ref_backoff_ready(const haus_backoff_t *b, uint64_t now_mono_ms);
}

namespace {

namespace pool = haus::pool;
using namespace pooltest;


/** Index of an acquired block, or -1 for nullptr. */
long index(const uint8_t *got, const uint8_t *first, std::size_t bytes) {
    return got == nullptr ? -1 : static_cast<long>((got - first) / static_cast<std::ptrdiff_t>(bytes));
}

void sameBlocks(const haus_comm_pool_t &a, const haus_comm_pool_t &r, pool::HostBlocks &h) {
    check(a.peak_used == r.peak_used && a.peak_used == h.peak_used, "peak");
    check(a.alloc_failures == r.alloc_failures && a.alloc_failures == h.alloc_failures, "failures");
    for (std::size_t i = 0; i < HAUS_COMM_POOL_SLOTS; ++i) {
        check(a.in_use[i] == r.in_use[i] && a.in_use[i] == h.in_use[i], "in use");
        const auto hb = pool::block(h, i);
        check(std::memcmp(a.blocks[i], r.blocks[i], HAUS_COMM_BLOCK_BYTES) == 0 &&
                  std::memcmp(a.blocks[i], hb.data(), HAUS_COMM_BLOCK_BYTES) == 0,
              "block contents");
    }
}

bool same(const haus_lifetime_mgr_t &a, const haus_lifetime_mgr_t &b) {
    return a.phase == b.phase && a.ble_active == b.ble_active && a.ble_release_permitted == b.ble_release_permitted &&
           a.commissioning_cycles == b.commissioning_cycles && a.ble_releases == b.ble_releases &&
           a.phase_entered_mono_ms == b.phase_entered_mono_ms && a.max_commissioning_ms == b.max_commissioning_ms;
}

/** Scratch blocks and the commissioning lifetime that frees them. */
void blocks(uint64_t seed) {
    gSeed = seed;
    gPart = "blocks";
    Random rng{seed | 1U};
    haus_comm_pool_t a{}, r{};
    pool::HostBlocks h(HAUS_COMM_POOL_SLOTS, HAUS_COMM_BLOCK_BYTES);
    haus_lifetime_mgr_t la{}, lr{}, lh{};
    // Initialisation must clear every field, whatever the memory held.
    std::memset(&a, 0xA5, sizeof a);
    std::memset(&r, 0x5A, sizeof r);
    std::memset(&la, 0xA5, sizeof la);
    std::memset(&lr, 0x5A, sizeof lr);
    std::ranges::fill(h.storage, uint8_t{0xA5});
    std::ranges::fill(h.in_use, uint8_t{1});
    h.peak_used = 7U;
    h.alloc_failures = 9U;
    pool::reset(h);
    haus_comm_pool_init(&a);
    ref_comm_pool_init(&r);
    haus_lifetime_init(&la, true, 0U);
    ref_lifetime_init(&lr, true, 0U);
    pool::init(lh, true, 0U);
    uint64_t now = 0U;
    for (gStep = 0; gStep < 3000; ++gStep, ++gOps) {
        now += rng.below(5000);
        const uint32_t pick = rng.below(100);
        if (pick < 40U) {
            static constexpr std::size_t kSizes[] = {0U, 1U, 255U, 256U, HAUS_COMM_BLOCK_BYTES, HAUS_COMM_BLOCK_BYTES + 1U};
            const std::size_t want = rng.chance(2) ? kSizes[rng.below(6)] : rng.below(700);
            const long ia = index(haus_comm_pool_acquire(&a, want), a.blocks[0], HAUS_COMM_BLOCK_BYTES);
            const long ir = index(ref_comm_pool_acquire(&r, want), r.blocks[0], HAUS_COMM_BLOCK_BYTES);
            const long ih = index(pool::acquire(h, want), h.storage.data(), h.size);
            check(ia == ir && ia == ih, "acquire");
            if (ia >= 0) { // the caller writes secrets into the block
                const auto i = static_cast<std::size_t>(ia);
                const std::size_t at = rng.below(HAUS_COMM_BLOCK_BYTES);
                const auto v = static_cast<uint8_t>(1U + rng.below(255));
                a.blocks[i][at] = r.blocks[i][at] = pool::block(h, i)[at] = v;
            }
        } else if (pick < 75U) {
            const uint32_t slot = rng.below(HAUS_COMM_POOL_SLOTS + 2U); // past the end: foreign pointers
            const std::size_t offset = rng.chance(8) ? 1U : 0U;          // inside a block, not its start
            uint8_t foreign[4] = {};
            const auto at = [&](uint8_t *first, std::size_t bytes) {
                return slot < HAUS_COMM_POOL_SLOTS ? first + slot * bytes + offset
                       : slot == HAUS_COMM_POOL_SLOTS ? foreign
                                                       : nullptr;
            };
            const bool ra = haus_comm_pool_release(&a, at(a.blocks[0], HAUS_COMM_BLOCK_BYTES));
            const bool rr = ref_comm_pool_release(&r, at(r.blocks[0], HAUS_COMM_BLOCK_BYTES));
            const bool rh = pool::release(h, at(h.storage.data(), h.size));
            check(ra == rr && ra == rh, "release");
        } else if (pick < 78U) {
            haus_comm_pool_init(&a);
            ref_comm_pool_init(&r);
            pool::reset(h);
        } else if (pick < 80U) {
            haus_comm_pool_release_all(&a);
            ref_comm_pool_release_all(&r);
            pool::releaseAll(h);
        } else if (pick < 90U) {
            const bool ble = rng.chance(2);
            const bool ba = haus_lifetime_begin_commissioning(&la, ble, now);
            check(ba == ref_lifetime_begin_commissioning(&lr, ble, now) &&
                      ba == pool::beginCommissioning(lh, ble, now),
                  "begin commissioning");
        } else if (pick < 98U) {
            const bool still = rng.chance(3);
            const bool withPool = !rng.chance(6);
            const bool ea = haus_lifetime_end_commissioning(&la, withPool ? &a : nullptr, still);
            const bool er = ref_lifetime_end_commissioning(&lr, withPool ? &r : nullptr, still);
            const bool eh = pool::endCommissioning(lh, withPool ? &h : static_cast<pool::HostBlocks *>(nullptr), still);
            check(ea == er && ea == eh, "end commissioning");
        } else {
            const bool permitted = rng.chance(2);
            const uint32_t max = rng.chance(2) ? 0U : rng.below(1000000);
            haus_lifetime_init(&la, permitted, max);
            ref_lifetime_init(&lr, permitted, max);
            pool::init(lh, permitted, max);
        }
        sameBlocks(a, r, h);
        check(same(la, lr) && same(la, lh), "lifetime");
    }
    check(haus_comm_pool_acquire(nullptr, 1U) == nullptr && !haus_comm_pool_release(&a, nullptr) &&
              !haus_lifetime_begin_commissioning(nullptr, true, 0U) &&
              !haus_lifetime_end_commissioning(nullptr, &a, false),
          "null arguments");
}

bool same(const haus_conn_slot_t &a, const haus_conn_slot_t &b) {
    return a.in_use == b.in_use && a.critical_automation == b.critical_automation && a.proto_tag == b.proto_tag &&
           a.device_id == b.device_id && a.fd == b.fd && a.last_used_mono_ms == b.last_used_mono_ms;
}

/** Connection pool: reuse, LRU eviction (ties and the UINT64_MAX edge), critical slots. */
void connections(uint64_t seed) {
    gSeed = seed;
    gPart = "connections";
    Random rng{seed | 1U};
    haus_conn_pool_t a{}, r{};
    pool::HostConnections h(HAUS_CONN_POOL_CAP);
    std::memset(&a, 0xA5, sizeof a);
    std::memset(&r, 0x5A, sizeof r);
    haus_conn_pool_init(&a);
    ref_conn_pool_init(&r);
    uint64_t now = rng.chance(4) ? UINT64_MAX - 20000U : 0U;
    int fd = 3;
    const uint32_t devices = 3U + rng.below(10);
    for (gStep = 0; gStep < 3000; ++gStep, ++gOps) {
        if (!rng.chance(4)) now = rng.chance(16) ? UINT64_MAX : std::min(now + rng.below(50), UINT64_MAX - 1U);
        const uint32_t device = rng.chance(20) ? 0U : 1U + rng.below(devices);
        const auto proto = static_cast<uint8_t>(1U + rng.below(rng.chance(4) ? 5U : 2U));
        const bool critical = rng.chance(5);
        int ea = 99, er = 99;
        haus_conn_slot_t *ga = haus_conn_pool_acquire(&a, device, proto, critical, now, &ea);
        haus_conn_slot_t *gr = ref_conn_pool_acquire(&r, device, proto, critical, now, rng.chance(8) ? nullptr : &er);
        const pool::Acquired gh = pool::acquire(h, device, proto, critical, now);
        check((ga == nullptr) == (gr == nullptr) && (ga == nullptr) == (gh.slot == nullptr), "acquire result");
        if (ga != nullptr) {
            const long ia = ga - a.slots;
            check(ia == gr - r.slots && ia == gh.slot - h.slots.data(), "acquire slot");
            check(ea == gh.evictedFd && (er == 99 || er == ea), "evicted descriptor");
            if (a.slots[ia].fd < 0 && rng.chance(2)) { // the caller opens a socket for a new slot
                a.slots[ia].fd = r.slots[ia].fd = h.slots[static_cast<std::size_t>(ia)].fd = fd++;
            }
        } else {
            check(ea == -1 && gh.evictedFd == -1, "no eviction without a slot");
        }
        for (std::size_t i = 0; i < HAUS_CONN_POOL_CAP; ++i)
            check(same(a.slots[i], r.slots[i]) && same(a.slots[i], h.slots[i]), "slot");
        check(a.evictions == r.evictions && a.evictions == h.evictions, "evictions");
        check(a.rejected == r.rejected && a.rejected == h.rejected, "rejected");
    }
}

bool same(const haus_backoff_t &a, const haus_backoff_t &b) {
    return a.base_ms == b.base_ms && a.max_ms == b.max_ms && a.failures == b.failures &&
           a.next_retry_mono_ms == b.next_retry_mono_ms;
}

/** Reconnect backoff, including bases near UINT32_MAX and long failure streaks. */
void backoff(uint64_t seed) {
    gSeed = seed;
    gPart = "backoff";
    Random rng{seed | 1U};
    haus_backoff_t a{}, r{}, h{};
    std::memset(&a, 0xA5, sizeof a);
    std::memset(&r, 0x5A, sizeof r);
    uint64_t now = 0U;
    for (gStep = 0; gStep < 2000; ++gStep, ++gOps) {
        now += rng.below(100000);
        const uint32_t pick = rng.below(100);
        if (pick < 5U || gStep == 0) {
            static constexpr uint32_t kBases[] = {0U, 1U, 1000U, 65535U, UINT32_MAX / 3U, UINT32_MAX};
            const uint32_t base = rng.chance(2) ? kBases[rng.below(6)] : static_cast<uint32_t>(rng.next());
            const uint32_t max = rng.chance(2) ? kBases[rng.below(6)] : static_cast<uint32_t>(rng.next());
            haus_backoff_init(&a, base, max);
            ref_backoff_init(&r, base, max);
            pool::init(h, base, max);
        } else if (pick < 10U) {
            haus_backoff_reset(&a);
            ref_backoff_reset(&r);
            pool::reset(h);
        } else if (pick < 70U) {
            const uint32_t wa = haus_backoff_record_failure(&a, now);
            check(wa == ref_backoff_record_failure(&r, now) && wa == pool::recordFailure(h, now), "wait");
        } else {
            const uint64_t at = now + rng.below(200000);
            const bool ra = haus_backoff_ready(&a, at);
            check(ra == ref_backoff_ready(&r, at) && ra == pool::ready(h, at), "ready");
        }
        check(same(a, r) && same(a, h), "backoff state");
    }
    check(haus_backoff_record_failure(nullptr, 0U) == 0U && !haus_backoff_ready(nullptr, 0U), "null backoff");
}

/** The host profile with capacities the embedded tables cannot hold. */
void large() {
    gPart = "large";
    gStep = 0;
    pool::HostBlocks blocks(16U, 4096U);
    std::vector<uint8_t *> held;
    for (int i = 0; i < 16; ++i) held.push_back(pool::acquire(blocks, 4096U));
    check(held.back() != nullptr && pool::acquire(blocks, 1U) == nullptr && blocks.peak_used == 16U, "16 large blocks");
    check(pool::acquire(blocks, 4097U) == nullptr && blocks.alloc_failures == 2U, "block size bound");
    held[9][4095] = 7U;
    check(pool::release(blocks, held[9]) && held[9][4095] == 0U && pool::acquire(blocks, 4096U) == held[9],
          "large block zeroized and reused");
    pool::HostConnections conns(64U);
    for (uint32_t d = 1; d <= 64U; ++d) check(pool::acquire(conns, d, 3U, d <= 32U, d).slot != nullptr, "64 slots");
    check(conns.evictions == 0U, "no eviction below capacity");
    const pool::Acquired evicted = pool::acquire(conns, 100U, 3U, false, 1000U);
    check(evicted.slot == &conns.slots[32] && conns.evictions == 1U, "oldest non-critical slot evicted");
    for (uint32_t d = 200; d < 232U; ++d) pool::acquire(conns, d, 3U, true, 2000U); // every slot critical
    check(pool::acquire(conns, 300U, 3U, false, 3000U).slot == nullptr && conns.rejected == 1U, "all critical");
    pool::HostBlocks tiny(0U, 0U);
    check(tiny.in_use.size() == 1U && pool::acquire(tiny, 1U) != nullptr, "capacity floor");
}

} // namespace

int main() {
    for (uint64_t seed = 1; seed <= 100; ++seed) {
        const uint64_t s = seed * 0x9E3779B97F4A7C15ULL;
        blocks(s);
        connections(s);
        backoff(s);
        pooltest::json(s);
    }
    large();
    std::printf("pool differential passed: %llu operations; C ABI == host == C11 (blocks, lifetime, connections, "
                "backoff, JSON stream); large host OK\n",
                static_cast<unsigned long long>(gOps));
    return 0;
}
