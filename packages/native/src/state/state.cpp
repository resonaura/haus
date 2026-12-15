/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI of the endpoint state cache and delta codec (haus/state.h) over the shared C++23 code in
 * haus/state.hpp, instantiated for the fixed-capacity embedded cache.
 */

#include "haus/state.hpp"

#include <array>

namespace st = haus::state;

namespace {

/** A two-endpoint frame round-trips at compile time: the wire format is checked by the compiler. */
constexpr bool roundTrip() {
    haus_state_cache_t cache{};
    if (!st::apply(cache, 300U, 0U, -5, false, 10U) || !st::apply(cache, 7U, 1U, 1, true, 10U))
        return false;
    std::array<std::uint8_t, 32> frame{};
    const std::size_t size = st::encode(cache, frame);
    std::array<haus_decoded_delta_ep_t, 2> eps{};
    const auto decoded = st::decode(std::span(frame).first(size), eps);
    return size == 13U && decoded && decoded->homeRevision == 2U && decoded->endpoints == 2U &&
           eps[0].endpoint_id == 300U && eps[0].values[0] == -5 && eps[1].changed_mask == 2U &&
           cache.slots[0].dirty_mask == 0U && st::encode(cache, frame) == 0U;
}

static_assert(roundTrip());

} // namespace

extern "C" void haus_state_cache_init(haus_state_cache_t *c) {
    if (c != nullptr) st::reset(*c);
}

extern "C" haus_ep_state_slot_t *haus_state_find_or_alloc(haus_state_cache_t *c, uint32_t endpoint_id) {
    return c != nullptr ? st::slot(*c, endpoint_id) : nullptr;
}

extern "C" bool haus_state_apply_field(haus_state_cache_t *c, uint32_t endpoint_id, uint8_t field_idx,
                                       int32_t value, bool is_edge_event, uint64_t source_ts_ms) {
    return c != nullptr && st::apply(*c, endpoint_id, field_idx, value, is_edge_event, source_ts_ms);
}

extern "C" size_t haus_delta_encode(haus_state_cache_t *c, uint8_t *buf, size_t cap) {
    if (c == nullptr || buf == nullptr) return 0U;
    return st::encode(*c, std::span<std::uint8_t>(buf, cap));
}

extern "C" bool haus_delta_decode(const uint8_t *buf, size_t len, uint32_t *out_home_rev,
                                  haus_decoded_delta_ep_t *out_eps, size_t max_eps,
                                  size_t *out_ep_count) {
    if (buf == nullptr || out_home_rev == nullptr || out_eps == nullptr || out_ep_count == nullptr)
        return false;
    const auto frame = st::decode(std::span<const std::uint8_t>(buf, len),
                                  std::span<haus_decoded_delta_ep_t>(out_eps, max_eps));
    if (!frame) return false;
    *out_home_rev = frame->homeRevision;
    *out_ep_count = frame->endpoints;
    return true;
}
