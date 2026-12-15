/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the Nano/Mini health frames: the C ABI build (src/health), the C++
 * API and the retired C11 code (tests/reference/health.c: the firmware reply and what
 * nano-main did inline). Requests, replies and frames of every size around the expected one,
 * with any version byte, zero and nonzero nonces and random reasons and heaps; outputs start
 * from the same fill so that a refused call that writes anything is caught. Round trips check
 * that what the main MCU sends comes back decoded.
 */

#include "haus/runtime/health.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

extern "C" {
bool ref_health_request(uint32_t nonce, uint8_t out[HAUS_REQUEST_BYTES]);
bool ref_health_reply(const uint8_t *request, size_t size, uint8_t reason, uint32_t heap,
                      uint8_t out[HAUS_HEALTH_BYTES]);
bool ref_health_parse(const uint8_t *frame, size_t size, haus_health_status_t *out);
}

namespace {

namespace diag = haus::diagnostics;

struct Random {
    uint64_t state;
    uint64_t next() {
        state ^= state >> 12U;
        state ^= state << 25U;
        state ^= state >> 27U;
        return state * 2685821657736338717ULL;
    }
    uint32_t below(uint32_t bound) { return static_cast<uint32_t>(next() % bound); }
    bool chance(uint32_t oneIn) { return below(oneIn) == 0U; }
    uint8_t byte() { return static_cast<uint8_t>(next() >> 56U); }
};

uint64_t gSeed = 0;
uint64_t gOps = 0;
uint64_t gAccepted[3] = {};
uint64_t gRefused[3] = {};

void check(bool ok, const char *what) {
    if (ok) return;
    std::fprintf(stderr, "health differential FAILED: seed=%llu %s\n", static_cast<unsigned long long>(gSeed),
                 what);
    std::exit(1);
}

bool same(const haus_health_status_t &a, const haus_health_status_t &b) {
    return a.nonce == b.nonce && a.reason == b.reason && a.heap == b.heap;
}

uint32_t nonce(Random &rng) {
    switch (rng.below(5)) {
    case 0: return 0U;
    case 1: return 1U << rng.below(32);
    case 2: return 0xFFFFFFFFU;
    default: return static_cast<uint32_t>(rng.next());
    }
}

size_t size(Random &rng, size_t expected) {
    if (rng.chance(2)) return expected;
    return rng.chance(2) ? expected + rng.below(3) - 1U : rng.below(24);
}

uint8_t version(Random &rng) {
    if (!rng.chance(4)) return HAUS_HEALTH_VERSION;
    return rng.chance(2) ? static_cast<uint8_t>(HAUS_HEALTH_VERSION + rng.below(3) - 1U) : rng.byte();
}

void requestOp(Random &rng) {
    const uint32_t n = nonce(rng);
    std::array<uint8_t, HAUS_REQUEST_BYTES> a{}, c{}, r{};
    const uint8_t fill = rng.byte();
    a.fill(fill);
    c.fill(fill);
    r.fill(fill);
    const bool oa = haus_health_request(n, a.data());
    const bool oc = diag::request(n, c);
    const bool orr = ref_health_request(n, r.data());
    check(oa == oc && oa == orr && a == c && a == r, "request");
    check(oa == (n != 0U), "a request needs a nonzero nonce");
    (oa ? gAccepted : gRefused)[0]++;
    check(!haus_health_request(n, nullptr), "request without output");
}

void replyOp(Random &rng) {
    std::vector<uint8_t> req(size(rng, HAUS_REQUEST_BYTES) + 1U);
    for (uint8_t &b : req) b = rng.byte();
    req[0] = version(rng);
    const size_t n = req.size() - 1U;
    const uint8_t reason = rng.byte();
    const uint32_t heap = static_cast<uint32_t>(rng.next());
    std::array<uint8_t, HAUS_HEALTH_BYTES> a{}, c{}, r{};
    const uint8_t fill = rng.byte();
    a.fill(fill);
    c.fill(fill);
    r.fill(fill);
    const bool oa = haus_health_reply(req.data(), n, reason, heap, a.data());
    const bool oc = diag::reply(std::span<const uint8_t>{req.data(), n}, reason, heap, c);
    const bool orr = ref_health_reply(req.data(), n, reason, heap, r.data());
    check(oa == oc && oa == orr && a == c && a == r, "reply");
    (oa ? gAccepted : gRefused)[1]++;
    check(!haus_health_reply(nullptr, n, reason, heap, a.data()) &&
              !haus_health_reply(req.data(), n, reason, heap, nullptr),
          "reply without request or output");
}

void parseOp(Random &rng) {
    std::vector<uint8_t> frame(size(rng, HAUS_HEALTH_BYTES) + 1U);
    for (uint8_t &b : frame) b = rng.byte();
    frame[0] = version(rng);
    if (frame.size() > 5U && rng.chance(4)) std::memset(frame.data() + 1, 0, 4); // zero nonce
    const size_t n = frame.size() - 1U;
    const haus_health_status_t fill{static_cast<uint32_t>(rng.next()), rng.byte(), static_cast<uint32_t>(rng.next())};
    haus_health_status_t a = fill, c = fill, r = fill;
    const bool oa = haus_health_parse(frame.data(), n, &a);
    const bool oc = diag::parse(std::span<const uint8_t>{frame.data(), n}, c);
    const bool orr = ref_health_parse(frame.data(), n, &r);
    check(oa == oc && oa == orr && same(a, c) && same(a, r), "parse");
    if (!oa) check(same(a, fill), "a refused frame leaves the status alone");
    (oa ? gAccepted : gRefused)[2]++;
    check(!haus_health_parse(nullptr, n, &a) && !haus_health_parse(frame.data(), n, nullptr),
          "parse without frame or output");
}

void roundTrip(Random &rng) {
    const uint32_t n = nonce(rng) | 1U;
    const uint8_t reason = rng.byte();
    const uint32_t heap = static_cast<uint32_t>(rng.next());
    std::array<uint8_t, HAUS_REQUEST_BYTES> req{};
    std::array<uint8_t, HAUS_HEALTH_BYTES> rep{};
    haus_health_status_t s{};
    check(haus_health_request(n, req.data()) && haus_health_reply(req.data(), req.size(), reason, heap, rep.data()) &&
              haus_health_parse(rep.data(), rep.size(), &s),
          "round trip");
    check(s.nonce == n && s.reason == reason && s.heap == heap, "round trip decodes what was sent");
    // The wire is little endian whatever the host.
    check(req[1] == static_cast<uint8_t>(n) && req[4] == static_cast<uint8_t>(n >> 24U) &&
              rep[6] == static_cast<uint8_t>(heap) && rep[9] == static_cast<uint8_t>(heap >> 24U),
          "little endian");
}

} // namespace

int main() {
    for (gSeed = 1; gSeed <= 400; ++gSeed) {
        Random rng{gSeed * 0x9e3779b97f4a7c15ULL + 11U};
        for (int i = 0; i < 250; ++i, gOps += 4) {
            requestOp(rng);
            replyOp(rng);
            parseOp(rng);
            roundTrip(rng);
        }
    }
    for (int i = 0; i < 3; ++i) check(gAccepted[i] > 0U && gRefused[i] > 0U, "every outcome was reached");
    std::printf("health differential passed: %llu operations; C ABI == C++ == C11 (request, reply, parse); "
                "accepted/refused: request %llu/%llu, reply %llu/%llu, parse %llu/%llu; round trips decode\n",
                static_cast<unsigned long long>(gOps), static_cast<unsigned long long>(gAccepted[0]),
                static_cast<unsigned long long>(gRefused[0]), static_cast<unsigned long long>(gAccepted[1]),
                static_cast<unsigned long long>(gRefused[1]), static_cast<unsigned long long>(gAccepted[2]),
                static_cast<unsigned long long>(gRefused[2]));
    return 0;
}
