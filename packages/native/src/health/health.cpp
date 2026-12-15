/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of the Nano/Mini health frames (haus/runtime/health.h) over haus/runtime/health.hpp. */

#include "haus/runtime/health.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>

namespace {

namespace diag = haus::diagnostics;

using Bytes = std::array<std::uint8_t, HAUS_HEALTH_BYTES>;

constexpr bool same(std::span<const std::uint8_t> a, std::span<const std::uint8_t> b) {
    if (a.size() != b.size()) return false;
    for (std::size_t i = 0; i < a.size(); ++i)
        if (a[i] != b[i]) return false;
    return true;
}

static_assert([] {
    // The golden frame of firmware/nano/fixtures/health.c, built and read back.
    std::array<std::uint8_t, HAUS_REQUEST_BYTES> req{};
    Bytes out{};
    diag::Status s{};
    const Bytes golden = {1, 0xfe, 0, 0, 1, 9, 0x78, 0x56, 0x34, 0x12};
    return diag::request(0x010000feU, req) && same(req, std::span{golden}.first(HAUS_REQUEST_BYTES)) &&
           diag::reply(req, 9U, 0x12345678U, out) && same(out, golden) && diag::parse(out, s) &&
           s.nonce == 0x010000feU && s.reason == 9U && s.heap == 0x12345678U;
}(), "request, reply and parse agree with the golden frame, little endian");

static_assert([] {
    std::array<std::uint8_t, HAUS_REQUEST_BYTES> req{};
    Bytes out{};
    out.fill(0xA5U);
    const Bytes before = out;
    std::array<std::uint8_t, HAUS_HEALTH_BYTES + 1U> big{};
    big[0] = HAUS_HEALTH_VERSION;
    diag::Status s{7U, 7U, 7U};
    if (diag::request(0U, req) || req[0] != 0U) return false;
    if (diag::reply(std::span{big}.first(HAUS_REQUEST_BYTES - 1U), 1U, 1U, out) ||
        diag::reply(std::span{big}.first(HAUS_REQUEST_BYTES + 1U), 1U, 1U, out) || !same(out, before))
        return false;
    big[0] = HAUS_HEALTH_VERSION + 1;
    if (diag::reply(std::span{big}.first(HAUS_REQUEST_BYTES), 1U, 1U, out) || !same(out, before)) return false;
    // Replies: other sizes, other versions and a zero nonce are refused without touching `s`.
    Bytes frame = {HAUS_HEALTH_VERSION, 0, 0, 0, 0, 3, 1, 0, 0, 0};
    if (diag::parse(frame, s)) return false;
    frame[4] = 0x80U;
    if (diag::parse(std::span{frame}.first(HAUS_HEALTH_BYTES - 1U), s) || diag::parse(big, s)) return false;
    frame[0] = 0U;
    if (diag::parse(frame, s)) return false;
    frame[0] = HAUS_HEALTH_VERSION;
    return s.nonce == 7U && s.reason == 7U && s.heap == 7U && diag::parse(frame, s) && s.nonce == 0x80000000U &&
           s.reason == 3U && s.heap == 1U;
}(), "wrong sizes, versions and zero nonces are refused and leave the outputs alone");

} // namespace

extern "C" {

bool haus_health_request(uint32_t nonce, uint8_t out[HAUS_REQUEST_BYTES]) {
    return out != nullptr && diag::request(nonce, diag::Request{out, HAUS_REQUEST_BYTES});
}

bool haus_health_reply(const uint8_t *request, size_t size, uint8_t reason, uint32_t heap,
                       uint8_t out[HAUS_HEALTH_BYTES]) {
    if (request == nullptr || out == nullptr) return false;
    return diag::reply(std::span<const uint8_t>{request, size}, reason, heap, diag::Reply{out, HAUS_HEALTH_BYTES});
}

bool haus_health_parse(const uint8_t *frame, size_t size, haus_health_status_t *out) {
    if (frame == nullptr || out == nullptr) return false;
    return diag::parse(std::span<const uint8_t>{frame, size}, *out);
}

} // extern "C"
