/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Endpoint state cache and binary delta frames of the shared native core (Phase 78 §5.2, §7.2).
 * The cache drops unchanged and stale reports, keeps edge events, and emits only dirty fields.
 * Frames: magic, version, varint home revision, varint endpoint count, then per endpoint varint
 * id, varint revision, changed mask and one zigzag varint per changed field.
 * Generic over where the slots live: the fixed haus_state_cache_t (C ABI) or haus::state::Host.
 */

#pragma once

#include "haus/state.h"

#include <algorithm>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <expected>
#include <optional>
#include <span>
#include <type_traits>

namespace haus::state {

using Clock = std::uint64_t;

template <typename C>
concept Cache = requires(C &c) {
    std::span<haus_ep_state_slot_t>(c.slots);
    { c.home_revision } -> std::convertible_to<std::uint32_t>;
    { c.delta_packets_emitted } -> std::convertible_to<std::uint32_t>;
    { c.skipped_unchanged } -> std::convertible_to<std::uint32_t>;
    { c.rejected_stale } -> std::convertible_to<std::uint32_t>;
    { c.edge_events_preserved } -> std::convertible_to<std::uint32_t>;
};

inline constexpr std::size_t kFields = HAUS_STATE_FIELDS_PER_EP;
static_assert(kFields <= 8U, "changed masks are one byte on the wire");

/** Why a frame was rejected. */
enum class DecodeError : std::uint8_t {
    Header,           // too short, wrong magic or version
    Truncated,        // a varint or mask runs past the end, or is longer than five bytes
    TooManyEndpoints, // more endpoints than the caller can hold
    ZeroEndpoint,     // endpoint id 0 is reserved
    TrailingBytes,    // bytes left after the last endpoint
};

struct Frame {
    std::uint32_t homeRevision = 0;
    std::size_t endpoints = 0;
};

namespace detail {

constexpr std::uint32_t zigzag(std::int32_t v) {
    return (static_cast<std::uint32_t>(v) << 1U) ^ (v < 0 ? ~0U : 0U);
}

constexpr std::int32_t unzigzag(std::uint32_t u) {
    return static_cast<std::int32_t>((u >> 1U) ^ (0U - (u & 1U)));
}

static_assert(zigzag(0) == 0U && zigzag(-1) == 1U && zigzag(1) == 2U && zigzag(-2) == 3U);
static_assert(unzigzag(zigzag(INT32_MIN)) == INT32_MIN && unzigzag(zigzag(INT32_MAX)) == INT32_MAX);

constexpr std::uint8_t bit(std::size_t field) { return static_cast<std::uint8_t>(1U << field); }

/** Appends to a fixed buffer; the first write that does not fit poisons it. */
class Writer {
  public:
    constexpr explicit Writer(std::span<std::uint8_t> out) : out_(out) {}

    constexpr void byte(std::uint8_t value) {
        if (!ok_ || pos_ == out_.size()) {
            ok_ = false;
            return;
        }
        out_[pos_++] = value;
    }

    constexpr void varint(std::uint32_t value) {
        do {
            const auto low = static_cast<std::uint8_t>(value & 0x7fU);
            value >>= 7U;
            byte(value != 0U ? static_cast<std::uint8_t>(low | 0x80U) : low);
        } while (value != 0U && ok_);
    }

    constexpr bool ok() const { return ok_; }
    constexpr std::size_t size() const { return pos_; }

  private:
    std::span<std::uint8_t> out_;
    std::size_t pos_ = 0;
    bool ok_ = true;
};

/** Reads from untrusted bytes without ever indexing past the end. */
class Reader {
  public:
    constexpr explicit Reader(std::span<const std::uint8_t> in) : in_(in) {}

    constexpr std::optional<std::uint8_t> byte() {
        if (pos_ == in_.size()) return std::nullopt;
        return in_[pos_++];
    }

    /** LEB128, at most five bytes; bits beyond 32 are dropped as the original decoder did. */
    constexpr std::optional<std::uint32_t> varint() {
        std::uint32_t value = 0U;
        for (unsigned shift = 0U; shift < 35U && pos_ < in_.size(); shift += 7U) {
            const std::uint8_t b = in_[pos_++];
            value |= static_cast<std::uint32_t>(b & 0x7fU) << shift;
            if ((b & 0x80U) == 0U) return value;
        }
        return std::nullopt;
    }

    constexpr bool done() const { return pos_ == in_.size(); }

  private:
    std::span<const std::uint8_t> in_;
    std::size_t pos_ = 0;
};

} // namespace detail

template <Cache C> constexpr void reset(C &c) {
    if constexpr (std::is_trivially_copyable_v<C>) {
        c = C{};
    } else {
        std::ranges::fill(std::span<haus_ep_state_slot_t>(c.slots), haus_ep_state_slot_t{});
        c.home_revision = c.delta_packets_emitted = c.skipped_unchanged = 0U;
        c.rejected_stale = c.edge_events_preserved = 0U;
    }
}

/** The slot of `endpoint`, claiming the first free one; null for id 0 or a full cache. */
template <Cache C> constexpr haus_ep_state_slot_t *slot(C &c, std::uint32_t endpoint) {
    if (endpoint == 0U) return nullptr;
    haus_ep_state_slot_t *free = nullptr;
    for (auto &s : std::span<haus_ep_state_slot_t>(c.slots)) {
        if (s.in_use != 0U && s.endpoint_id == endpoint) return &s;
        if (s.in_use == 0U && free == nullptr) free = &s;
    }
    if (free == nullptr) return nullptr;
    *free = haus_ep_state_slot_t{};
    free->in_use = 1U;
    free->endpoint_id = endpoint;
    free->available = 1U;
    return free;
}

/** Records one field; true when it changed (or is an edge event) and is now dirty. */
template <Cache C>
constexpr bool apply(C &c, std::uint32_t endpoint, std::uint8_t field, std::int32_t value, bool edge,
                     Clock sourceTs) {
    if (field >= kFields) return false;
    auto *s = slot(c, endpoint);
    if (s == nullptr) return false;
    if (sourceTs > 0U && s->source_ts_ms > sourceTs) {
        ++c.rejected_stale;
        return false;
    }
    if (!edge && s->rev > 0U && s->reported[field] == value) {
        s->source_ts_ms = std::max(s->source_ts_ms, sourceTs);
        ++c.skipped_unchanged;
        return false;
    }
    s->reported[field] = value;
    s->dirty_mask |= detail::bit(field);
    if (edge) {
        s->edge_mask |= detail::bit(field);
        ++c.edge_events_preserved;
    }
    s->source_ts_ms = sourceTs;
    ++s->rev;
    ++c.home_revision;
    return true;
}

/**
 * Writes every dirty endpoint into `out` and clears their dirty and edge bits. Returns the frame
 * size, or 0 when nothing is dirty or the frame does not fit; on 0 the cache is unchanged, so
 * the next encode with a larger buffer still carries every change.
 */
template <Cache C> constexpr std::size_t encode(C &c, std::span<std::uint8_t> out) {
    std::span<haus_ep_state_slot_t> slots(c.slots);
    const auto dirty = static_cast<std::uint32_t>(std::ranges::count_if(
        slots, [](const auto &s) { return s.in_use != 0U && s.dirty_mask != 0U; }));
    if (out.size() < 6U || dirty == 0U) return 0U;

    detail::Writer w(out);
    w.byte(HAUS_DELTA_MAGIC);
    w.byte(HAUS_DELTA_VERSION);
    w.varint(c.home_revision);
    w.varint(dirty);
    for (const auto &s : slots) {
        if (s.in_use == 0U || s.dirty_mask == 0U) continue;
        w.varint(s.endpoint_id);
        w.varint(s.rev);
        w.byte(s.dirty_mask);
        for (std::size_t f = 0U; f < kFields; ++f)
            if ((s.dirty_mask & detail::bit(f)) != 0U) w.varint(detail::zigzag(s.reported[f]));
    }
    if (!w.ok()) return 0U;
    for (auto &s : slots) {
        if (s.in_use == 0U || s.dirty_mask == 0U) continue;
        s.dirty_mask = 0U;
        s.edge_mask = 0U;
    }
    ++c.delta_packets_emitted;
    return w.size();
}

/** Parses one untrusted frame into `out`; entries past the returned count are untouched. */
constexpr std::expected<Frame, DecodeError> decode(std::span<const std::uint8_t> in,
                                                   std::span<haus_decoded_delta_ep_t> out) {
    if (in.size() < 4U || in[0] != HAUS_DELTA_MAGIC || in[1] != HAUS_DELTA_VERSION)
        return std::unexpected(DecodeError::Header);
    detail::Reader r(in.subspan(2));
    const auto home = r.varint();
    const auto count = r.varint();
    if (!home || !count) return std::unexpected(DecodeError::Truncated);
    if (*count > out.size()) return std::unexpected(DecodeError::TooManyEndpoints);

    for (auto &ep : out.first(*count)) {
        ep = haus_decoded_delta_ep_t{};
        const auto id = r.varint();
        if (!id) return std::unexpected(DecodeError::Truncated);
        if (*id == 0U) return std::unexpected(DecodeError::ZeroEndpoint);
        const auto rev = r.varint();
        const auto mask = rev ? r.byte() : std::nullopt;
        if (!mask) return std::unexpected(DecodeError::Truncated);
        ep.endpoint_id = *id;
        ep.ep_rev = *rev;
        ep.changed_mask = *mask;
        for (std::size_t f = 0U; f < kFields; ++f) {
            if ((ep.changed_mask & detail::bit(f)) == 0U) continue;
            const auto value = r.varint();
            if (!value) return std::unexpected(DecodeError::Truncated);
            ep.values[f] = detail::unzigzag(*value);
        }
    }
    if (!r.done()) return std::unexpected(DecodeError::TrailingBytes);
    return Frame{*home, *count};
}

static_assert(Cache<haus_state_cache_t>);

} // namespace haus::state
