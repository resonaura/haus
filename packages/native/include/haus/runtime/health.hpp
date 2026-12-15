/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Nano/Mini health frames of the native core: constexpr over spans, heap-free. Results are
 * returned through out-parameters, which GCC's -Os uninitialised-value analysis accepts on
 * Xtensa where std::optional does not.
 */

#pragma once

#include "haus/runtime/health.h"
#include "haus/wire/le.hpp"

#include <cstddef>
#include <cstdint>
#include <span>

namespace haus::diagnostics {

using Status = haus_health_status_t;
using Request = std::span<std::uint8_t, HAUS_REQUEST_BYTES>;
using Reply = std::span<std::uint8_t, HAUS_HEALTH_BYTES>;

static_assert(HAUS_HEALTH_BYTES == HAUS_REQUEST_BYTES + 5U, "a reply is the request, the reason and the heap");

inline constexpr std::size_t kReason = HAUS_REQUEST_BYTES;
inline constexpr std::size_t kHeap = HAUS_REQUEST_BYTES + 1U;

constexpr bool request(std::uint32_t nonce, Request out) {
    if (nonce == 0U) return false;
    out[0] = HAUS_HEALTH_VERSION;
    wire::put32(out, 1U, nonce);
    return true;
}

constexpr bool reply(std::span<const std::uint8_t> req, std::uint8_t reason, std::uint32_t heap, Reply out) {
    if (req.size() != HAUS_REQUEST_BYTES || req[0] != HAUS_HEALTH_VERSION) return false;
    for (std::size_t i = 0; i < HAUS_REQUEST_BYTES; ++i) out[i] = req[i];
    out[kReason] = reason;
    wire::put32(out, kHeap, heap);
    return true;
}

constexpr bool parse(std::span<const std::uint8_t> frame, Status &out) {
    if (frame.size() != HAUS_HEALTH_BYTES || frame[0] != HAUS_HEALTH_VERSION) return false;
    const std::uint32_t nonce = wire::get32(frame, 1U);
    if (nonce == 0U) return false;
    out = Status{nonce, frame[kReason], wire::get32(frame, kHeap)};
    return true;
}

} // namespace haus::diagnostics
