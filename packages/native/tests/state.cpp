/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the C++23 state cache and delta codec against the C11 header code it
 * replaced (tests/reference/state.c, linked under ref_* names). Cache updates, frames and
 * decoder verdicts must match the reference byte for byte. The one intended difference: when a
 * frame does not fit, the reference has already cleared the dirty bits of the endpoints it wrote
 * (losing those changes); the C++23 encoder leaves the cache untouched. The test checks exactly
 * that, then resynchronises the reference.
 */

#include "haus/host/state.hpp"
#include "haus/state.h"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iterator>
#include <span>
#include <vector>

extern "C" {
void ref_state_cache_init(haus_state_cache_t *c);
haus_ep_state_slot_t *ref_state_find_or_alloc(haus_state_cache_t *c, uint32_t endpoint_id);
bool ref_state_apply_field(haus_state_cache_t *c, uint32_t endpoint_id, uint8_t field_idx,
                           int32_t value, bool is_edge_event, uint64_t source_ts_ms);
size_t ref_delta_encode(haus_state_cache_t *c, uint8_t *buf, size_t cap);
bool ref_delta_decode(const uint8_t *buf, size_t len, uint32_t *out_home_rev,
                      haus_decoded_delta_ep_t *out_eps, size_t max_eps, size_t *out_ep_count);
}

namespace {

namespace st = haus::state;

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
    std::fprintf(stderr, "state differential FAILED: seed=%llu step=%d %s\n",
                 static_cast<unsigned long long>(seed), step, what);
    std::exit(1);
}

bool sameSlot(const haus_ep_state_slot_t &a, const haus_ep_state_slot_t &b) {
    if (a.in_use != b.in_use) return false;
    if (a.in_use == 0U) return true;
    return a.dirty_mask == b.dirty_mask && a.available == b.available && a.edge_mask == b.edge_mask &&
           a.endpoint_id == b.endpoint_id && a.rev == b.rev && a.source_ts_ms == b.source_ts_ms &&
           std::memcmp(a.reported, b.reported, sizeof(a.reported)) == 0 &&
           std::memcmp(a.desired, b.desired, sizeof(a.desired)) == 0;
}

template <typename A> bool sameCache(const A &a, const haus_state_cache_t &b) {
    if (std::size(a.slots) != HAUS_STATE_MAX_ENDPOINTS) return false;
    for (size_t i = 0; i < HAUS_STATE_MAX_ENDPOINTS; ++i)
        if (!sameSlot(a.slots[i], b.slots[i])) return false;
    return a.home_revision == b.home_revision && a.delta_packets_emitted == b.delta_packets_emitted &&
           a.skipped_unchanged == b.skipped_unchanged && a.rejected_stale == b.rejected_stale &&
           a.edge_events_preserved == b.edge_events_preserved;
}

/** True when `kept` still has every dirty bit of `before` (nothing was lost). */
template <typename A> bool keptDirty(const A &kept, const haus_state_cache_t &before) {
    for (size_t i = 0; i < HAUS_STATE_MAX_ENDPOINTS; ++i)
        if ((kept.slots[i].dirty_mask & before.slots[i].dirty_mask) != before.slots[i].dirty_mask)
            return false;
    return true;
}

bool sameDecoded(const haus_decoded_delta_ep_t *a, const haus_decoded_delta_ep_t *b, size_t n) {
    for (size_t i = 0; i < n; ++i)
        if (a[i].endpoint_id != b[i].endpoint_id || a[i].ep_rev != b[i].ep_rev ||
            a[i].changed_mask != b[i].changed_mask ||
            std::memcmp(a[i].values, b[i].values, sizeof(a[i].values)) != 0)
            return false;
    return true;
}

unsigned long long accepted = 0;
unsigned long long rejected = 0;
unsigned long long overflows = 0;

/** Both decoders on the same bytes: same verdict and, when accepted, the same endpoints. */
void decodeBoth(uint64_t seed, int step, std::span<const uint8_t> bytes, size_t maxEps) {
    std::array<haus_decoded_delta_ep_t, HAUS_STATE_MAX_ENDPOINTS> a{};
    std::array<haus_decoded_delta_ep_t, HAUS_STATE_MAX_ENDPOINTS> b{};
    std::array<haus_decoded_delta_ep_t, HAUS_STATE_MAX_ENDPOINTS> c{};
    uint32_t revA = 0, revB = 0;
    size_t nA = 0, nB = 0;
    const bool okA = haus_delta_decode(bytes.data(), bytes.size(), &revA, a.data(), maxEps, &nA);
    const bool okB = ref_delta_decode(bytes.data(), bytes.size(), &revB, b.data(), maxEps, &nB);
    const auto frame = st::decode(bytes, std::span(c).first(maxEps));
    if (okA != okB || frame.has_value() != okB) fail(seed, step, "decode verdict");
    if (!okB) {
        ++rejected;
        return;
    }
    ++accepted;
    if (revA != revB || nA != nB || frame->homeRevision != revB || frame->endpoints != nB ||
        !sameDecoded(a.data(), b.data(), nB) || !sameDecoded(c.data(), b.data(), nB))
        fail(seed, step, "decoded frame");
}

void run(uint64_t seed, int steps) {
    static haus_state_cache_t impl;
    static haus_state_cache_t ref;
    haus_state_cache_init(&impl);
    ref_state_cache_init(&ref);
    st::Host host;
    Random rng{seed | 1U};
    uint64_t now = 1;
    const uint32_t endpoints = 4 + rng.below(HAUS_STATE_MAX_ENDPOINTS + 8);
    std::vector<uint8_t> frame(256);
    std::vector<uint8_t> refFrame(256);
    std::vector<uint8_t> hostFrame(256);
    for (int step = 0; step < steps; ++step) {
        now += rng.below(500);
        const uint32_t pick = rng.below(10);
        if (pick < 7) {
            const uint32_t endpoint = rng.below(endpoints);
            const auto field = static_cast<uint8_t>(rng.below(HAUS_STATE_FIELDS_PER_EP + 2));
            const int32_t value = rng.below(4) == 0 ? static_cast<int32_t>(rng.next())
                                                    : static_cast<int32_t>(rng.below(5)) - 2;
            const bool edge = rng.below(6) == 0;
            const uint64_t ts = rng.below(8) == 0 ? 0 : now - rng.below(3) * rng.below(2000);
            const bool expected = ref_state_apply_field(&ref, endpoint, field, value, edge, ts);
            if (haus_state_apply_field(&impl, endpoint, field, value, edge, ts) != expected ||
                st::apply(host, endpoint, field, value, edge, ts) != expected)
                fail(seed, step, "apply");
        } else if (pick < 9) {
            const size_t cap = rng.below(3) == 0 ? rng.below(40) : 256;
            const haus_state_cache_t before = ref;
            const size_t expected = ref_delta_encode(&ref, refFrame.data(), cap);
            const size_t got = haus_delta_encode(&impl, frame.data(), cap);
            const size_t hostGot = st::encode(host, std::span(hostFrame).first(cap));
            if (got != expected || hostGot != expected) fail(seed, step, "encode size");
            if (expected > 0U) {
                if (std::memcmp(frame.data(), refFrame.data(), expected) != 0 ||
                    std::memcmp(hostFrame.data(), refFrame.data(), expected) != 0)
                    fail(seed, step, "frame bytes");
                decodeBoth(seed, step, std::span<const uint8_t>(frame).first(expected), HAUS_STATE_MAX_ENDPOINTS);
            } else if (!sameCache(ref, before)) {
                // Reference lost dirty bits on overflow; the port must not have.
                ++overflows;
                if (!sameCache(impl, before) || !sameCache(host, before) || !keptDirty(impl, before))
                    fail(seed, step, "overflow must leave the cache unchanged");
                ref = before;
            }
        } else {
            // Untrusted input: random bytes, or a valid-looking header with random tails.
            const size_t len = rng.below(48);
            std::vector<uint8_t> bytes(len);
            for (auto &b : bytes) b = static_cast<uint8_t>(rng.next());
            if (len >= 2 && rng.below(2) == 0) {
                bytes[0] = HAUS_DELTA_MAGIC;
                bytes[1] = HAUS_DELTA_VERSION;
                for (size_t i = 2; i < len; ++i)
                    if (rng.below(3) != 0) bytes[i] &= 0x7fU; // mostly short varints
            }
            decodeBoth(seed, step, bytes, rng.below(6));
        }
        if (!sameCache(impl, ref)) fail(seed, step, "cache");
        if (!sameCache(host, ref)) fail(seed, step, "host profile cache");
    }
}

/** Valid frames from the encoder, then every truncation and single-byte corruption of them. */
void mutations() {
    haus_state_cache_t cache{};
    haus_state_cache_init(&cache);
    for (uint32_t ep = 1; ep <= 5; ++ep)
        for (uint8_t f = 0; f < HAUS_STATE_FIELDS_PER_EP; ++f)
            static_cast<void>(haus_state_apply_field(&cache, ep * 1000U, f,
                                                     static_cast<int32_t>(ep * 7919U) * (f % 2 ? -1 : 1),
                                                     f == 1, 1));
    std::array<uint8_t, 256> frame{};
    const size_t size = haus_delta_encode(&cache, frame.data(), frame.size());
    if (size == 0) fail(0, -2, "mutation seed frame");
    for (size_t cut = 0; cut <= size; ++cut) decodeBoth(0, static_cast<int>(cut), std::span(frame).first(cut), 8);
    for (size_t i = 0; i < size; ++i)
        for (unsigned flip = 0; flip < 8; ++flip) {
            auto copy = frame;
            copy[i] = static_cast<uint8_t>(copy[i] ^ (1U << flip));
            decodeBoth(0, static_cast<int>(i), std::span(copy).first(size), 8);
        }
}

struct Vector {
    std::vector<uint8_t> bytes;
    bool accepted;
    const char *why;
};

/** Golden frames with the verdict the wire format requires, checked on both decoders. */
void vectors() {
    const std::vector<Vector> table = {
        {{0x48, 0x01, 0x00, 0x00}, true, "empty frame"},
        {{0x48, 0x01, 0x00}, false, "missing endpoint count"},
        {{0x49, 0x01, 0x00, 0x00}, false, "wrong magic"},
        {{0x48, 0x02, 0x00, 0x00}, false, "wrong version"},
        {{0x48, 0x01, 0x05, 0x01, 0x07, 0x01, 0x00}, true, "one endpoint, no fields"},
        {{0x48, 0x01, 0x05, 0x01, 0x00, 0x01, 0x00}, false, "endpoint id 0"},
        {{0x48, 0x01, 0x05, 0x01, 0x07, 0x01, 0x01, 0x03}, true, "field 0 = -2"},
        {{0x48, 0x01, 0x05, 0x01, 0x07, 0x01, 0x01}, false, "missing field value"},
        {{0x48, 0x01, 0x05, 0x01, 0x07, 0x01, 0x00, 0x00}, false, "trailing byte"},
        {{0x48, 0x01, 0x05, 0x02, 0x07, 0x01, 0x00}, false, "count above the endpoints present"},
        {{0x48, 0x01, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00}, false, "six-byte varint"},
        {{0x48, 0x01, 0xff, 0xff, 0xff, 0xff, 0x0f, 0x00}, true, "home revision UINT32_MAX"},
        {{0x48, 0x01, 0x00, 0x07}, false, "more endpoints than the caller holds"},
    };
    for (size_t i = 0; i < table.size(); ++i) {
        const auto &v = table[i];
        std::array<haus_decoded_delta_ep_t, 4> eps{};
        uint32_t rev = 0;
        size_t n = 0;
        const bool port = haus_delta_decode(v.bytes.data(), v.bytes.size(), &rev, eps.data(), 4, &n);
        const bool oracle = ref_delta_decode(v.bytes.data(), v.bytes.size(), &rev, eps.data(), 4, &n);
        if (port != v.accepted || oracle != v.accepted) {
            std::fprintf(stderr, "vector %zu (%s): port=%d oracle=%d\n", i, v.why, port, oracle);
            fail(0, static_cast<int>(i), "golden vector");
        }
    }
    std::array<haus_decoded_delta_ep_t, 1> one{};
    const std::array<uint8_t, 8> field{0x48, 0x01, 0x05, 0x01, 0x07, 0x01, 0x01, 0x03};
    const auto frame = st::decode(field, one);
    if (!frame || frame->homeRevision != 5U || one[0].endpoint_id != 7U || one[0].values[0] != -2)
        fail(0, -5, "golden vector values");
    if (st::decode(std::array<uint8_t, 7>{0x48, 0x01, 0x05, 0x01, 0x00, 0x01, 0x00}, one).error() !=
        st::DecodeError::ZeroEndpoint)
        fail(0, -5, "golden vector error kind");
}

} // namespace

int main() {
    if (haus_delta_encode(nullptr, nullptr, 64) != 0 || haus_state_find_or_alloc(nullptr, 1) != nullptr ||
        haus_delta_decode(nullptr, 4, nullptr, nullptr, 0, nullptr))
        fail(0, -1, "null handling");
    vectors();
    mutations();
    unsigned long long total = 0;
    for (uint64_t seed = 1; seed <= 300; ++seed) {
        run(seed * 0x94D049BB133111EBULL, 2000);
        total += 2000;
    }
    if (overflows == 0 || accepted == 0 || rejected == 0) fail(0, -3, "coverage: overflow/accept/reject");
    // A host cache wider than any embedded build.
    st::Host large(4096);
    for (uint32_t ep = 1; ep <= 4096; ++ep)
        if (!st::apply(large, ep, 0, static_cast<int32_t>(ep), false, 1)) fail(0, -4, "host apply");
    std::vector<uint8_t> frame(4096 * 12);
    const size_t size = st::encode(large, frame);
    std::vector<haus_decoded_delta_ep_t> eps(4096);
    const auto decoded = st::decode(std::span(frame).first(size), eps);
    if (st::apply(large, 4097, 0, 1, false, 1) || !decoded || decoded->endpoints != 4096 ||
        eps[4095].endpoint_id != 4096 || eps[4095].values[0] != 4096)
        fail(0, -4, "host profile capacity");
    std::printf("state differential passed: %llu operations, 300 seeds, %llu frames accepted, %llu rejected, "
                "%llu overflows kept, C++23 ABI == host profile == C11 (endpoints=%u fields=%u)\n",
                total, accepted, rejected, overflows, static_cast<unsigned>(HAUS_STATE_MAX_ENDPOINTS),
                static_cast<unsigned>(HAUS_STATE_FIELDS_PER_EP));
    return 0;
}
