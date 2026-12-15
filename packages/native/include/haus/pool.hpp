/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Bounded resources of the shared native core (Phase 78 §5.2): commissioning scratch blocks,
 * the commissioning/BLE lifetime, the connection pool, reconnect backoff and the streaming JSON
 * value extractor. Block and connection tables are generic over their storage: the fixed C
 * structs on Nano/Mini, tables sized at runtime on hosts (haus/host/pool.hpp). No heap,
 * exceptions or RTTI in this header.
 */

#pragma once

#include "haus/pool.h"

#include <algorithm>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string>

namespace haus::pool {

constexpr std::span<std::uint8_t> block(haus_comm_pool_t &p, std::size_t i) { return p.blocks[i]; }
constexpr std::span<const std::uint8_t> block(const haus_comm_pool_t &p, std::size_t i) { return p.blocks[i]; }

/** Scratch blocks: `in_use` flags, `block(p, i)` storage and the two counters. */
template <typename P>
concept Blocks = requires(P &p, std::size_t i) {
    std::span<std::uint8_t>(p.in_use);
    { block(p, i) } -> std::same_as<std::span<std::uint8_t>>;
    { p.peak_used } -> std::convertible_to<std::uint32_t>;
    { p.alloc_failures } -> std::convertible_to<std::uint32_t>;
};

/** Connection slots and the two counters. */
template <typename C>
concept Connections = requires(C &c) {
    std::span<haus_conn_slot_t>(c.slots);
    { c.evictions } -> std::convertible_to<std::uint32_t>;
    { c.rejected } -> std::convertible_to<std::uint32_t>;
};

/** Overwrites secrets in a way the optimizer must keep (volatile stores outside constant evaluation). */
constexpr void zeroize(std::span<std::uint8_t> bytes) {
    if consteval {
        std::ranges::fill(bytes, std::uint8_t{0});
    } else {
        volatile std::uint8_t *p = bytes.data();
        for (std::size_t i = 0; i < bytes.size(); ++i) p[i] = 0U;
    }
}

// Scratch blocks.

template <Blocks P> constexpr void reset(P &p) {
    for (std::size_t i = 0; i < std::size(p.in_use); ++i) {
        std::ranges::fill(block(p, i), std::uint8_t{0});
        p.in_use[i] = 0U;
    }
    p.peak_used = 0U;
    p.alloc_failures = 0U;
}

/** A free block of at least `minBytes`, or nullptr (counted as a failure). */
template <Blocks P> constexpr std::uint8_t *acquire(P &p, std::size_t minBytes) {
    const std::size_t slots = std::size(p.in_use);
    if (minBytes == 0U || slots == 0U || minBytes > block(p, 0).size()) {
        ++p.alloc_failures;
        return nullptr;
    }
    std::uint32_t used = 0U;
    std::size_t free = slots;
    for (std::size_t i = 0; i < slots; ++i) {
        if (p.in_use[i] != 0U) ++used;
        else if (free == slots) free = i;
    }
    if (free == slots) {
        ++p.alloc_failures;
        return nullptr;
    }
    p.in_use[free] = 1U;
    p.peak_used = std::max<std::uint32_t>(p.peak_used, used + 1U);
    return block(p, free).data();
}

/** Zeroizes and frees the block; false when `ptr` is not an acquired block. */
template <Blocks P> constexpr bool release(P &p, const std::uint8_t *ptr) {
    if (ptr == nullptr) return false;
    for (std::size_t i = 0; i < std::size(p.in_use); ++i) {
        if (block(p, i).data() != ptr || p.in_use[i] == 0U) continue;
        zeroize(block(p, i));
        p.in_use[i] = 0U;
        return true;
    }
    return false;
}

template <Blocks P> constexpr void releaseAll(P &p) {
    for (std::size_t i = 0; i < std::size(p.in_use); ++i) {
        if (p.in_use[i] == 0U) continue;
        zeroize(block(p, i));
        p.in_use[i] = 0U;
    }
}

// Commissioning lifetime.

inline constexpr std::uint32_t kDefaultCommissioningMs = 180000U;

constexpr void init(haus_lifetime_mgr_t &m, bool blePermitted, std::uint32_t maxCommissioningMs) {
    m = haus_lifetime_mgr_t{};
    m.phase = HAUS_LIFE_STEADY;
    m.ble_release_permitted = blePermitted;
    m.max_commissioning_ms = maxCommissioningMs != 0U ? maxCommissioningMs : kDefaultCommissioningMs;
}

constexpr bool beginCommissioning(haus_lifetime_mgr_t &m, bool needsBle, std::uint64_t now) {
    if (m.phase == HAUS_LIFE_COMMISSIONING) return false;
    m.phase = HAUS_LIFE_COMMISSIONING;
    if (needsBle) m.ble_active = true;
    ++m.commissioning_cycles;
    m.phase_entered_mono_ms = now;
    return true;
}

/** Frees the scratch blocks (if any); true when the BLE controller memory may be released. */
template <Blocks P> constexpr bool endCommissioning(haus_lifetime_mgr_t &m, P *pool, bool bleStillRequired) {
    if (pool != nullptr) releaseAll(*pool);
    m.phase = HAUS_LIFE_STEADY;
    if (!m.ble_active || !m.ble_release_permitted || bleStillRequired) return false;
    m.ble_active = false;
    ++m.ble_releases;
    return true;
}

// Connection pool.

template <Connections C> constexpr void reset(C &c) {
    for (haus_conn_slot_t &slot : c.slots) {
        slot = haus_conn_slot_t{};
        slot.fd = -1;
    }
    c.evictions = 0U;
    c.rejected = 0U;
}

struct Acquired {
    haus_conn_slot_t *slot = nullptr;
    int evictedFd = -1; // for the caller to close
};

/**
 * The slot for (device, protocol): the existing one, the first free one or the least recently
 * used non-critical one (the earliest such slot on a tie). No slot when every slot is critical.
 */
template <Connections C>
constexpr Acquired acquire(C &c, std::uint32_t device, std::uint8_t proto, bool critical, std::uint64_t now) {
    if (device == 0U) return {};
    const std::size_t slots = std::size(c.slots);
    std::size_t free = slots;
    std::size_t lru = slots;
    std::uint64_t oldest = UINT64_MAX;
    for (std::size_t i = 0; i < slots; ++i) {
        haus_conn_slot_t &slot = c.slots[i];
        if (slot.in_use != 0U && slot.device_id == device && slot.proto_tag == proto) {
            slot.last_used_mono_ms = now;
            if (critical) slot.critical_automation = 1U;
            return {&slot, -1};
        }
        if (slot.in_use == 0U && free == slots) free = i;
        if (slot.in_use != 0U && slot.critical_automation == 0U && slot.last_used_mono_ms < oldest) {
            oldest = slot.last_used_mono_ms;
            lru = i;
        }
    }
    Acquired out;
    std::size_t pick = free;
    if (pick == slots) {
        if (lru == slots) {
            ++c.rejected;
            return {};
        }
        pick = lru;
        out.evictedFd = c.slots[pick].fd;
        ++c.evictions;
    }
    haus_conn_slot_t &slot = c.slots[pick];
    slot = haus_conn_slot_t{};
    slot.in_use = 1U;
    slot.critical_automation = critical ? 1U : 0U;
    slot.proto_tag = proto;
    slot.device_id = device;
    slot.fd = -1;
    slot.last_used_mono_ms = now;
    out.slot = &slot;
    return out;
}

// Reconnect backoff.

inline constexpr std::uint32_t kDefaultBackoffMs = 1000U;

constexpr void init(haus_backoff_t &b, std::uint32_t baseMs, std::uint32_t maxMs) {
    b.base_ms = baseMs != 0U ? baseMs : kDefaultBackoffMs;
    b.max_ms = std::max(maxMs, b.base_ms);
    b.failures = 0U;
    b.next_retry_mono_ms = 0U;
}

constexpr void reset(haus_backoff_t &b) {
    b.failures = 0U;
    b.next_retry_mono_ms = 0U;
}

/** Records a failure and returns the wait: base × 2^failures (shift capped at 16), at most max. */
constexpr std::uint32_t recordFailure(haus_backoff_t &b, std::uint64_t now) {
    const std::uint32_t shift = std::min<std::uint32_t>(b.failures, 16U);
    const std::uint64_t wait = std::min<std::uint64_t>(std::uint64_t{b.base_ms} << shift, b.max_ms);
    if (b.failures < UINT8_MAX) ++b.failures;
    b.next_retry_mono_ms = now + wait;
    return static_cast<std::uint32_t>(wait);
}

constexpr bool ready(const haus_backoff_t &b, std::uint64_t now) { return now >= b.next_retry_mono_ms; }

// Streaming JSON value extractor: finds the first `"key": value` (quoted or bare) in a stream.

/** Stream state with a value buffer of any size (the C struct holds 64 bytes). */
template <typename S>
concept Stream = requires(S &s) {
    std::span<char>(s.value);
    { s.key } -> std::convertible_to<const char *>;
    { s.key_len } -> std::convertible_to<std::size_t>;
    { s.state } -> std::convertible_to<std::uint8_t>;
};

enum Phase : std::uint8_t { kScan = 0, kKey = 1, kColon = 2, kValue = 3, kFound = 4, kFailed = 5 };

inline constexpr std::size_t kDefaultStreamBytes = 32768U;

template <Stream S> constexpr void init(S &s, const char *key, std::size_t maxBytes) {
    s = S{};
    s.key = key;
    s.key_len = key != nullptr ? std::char_traits<char>::length(key) : 0U;
    s.max_stream_bytes = maxBytes != 0U ? maxBytes : kDefaultStreamBytes;
}

namespace detail {

constexpr bool space(char ch) { return ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n'; }

/** Ends a bare value (a tab does not: it stays part of the value, as on the C side). */
constexpr bool bareEnd(char ch) {
    return ch == ',' || ch == '}' || ch == ']' || ch == ' ' || ch == '\r' || ch == '\n';
}

template <Stream S> constexpr void append(S &s, char ch) {
    if (s.value_len + 1U >= std::size(s.value)) {
        s.state = kFailed;
        return;
    }
    s.value[s.value_len++] = ch;
}

template <Stream S> constexpr void value(S &s, char ch) {
    if (s.value_len == 0U && !s.in_quotes && space(ch)) return;
    if (s.value_len == 0U && !s.in_quotes && ch == '"') {
        s.in_quotes = true;
        return;
    }
    if (!s.in_quotes) {
        if (bareEnd(ch)) {
            s.value[s.value_len] = '\0';
            s.state = s.value_len > 0U ? kFound : kFailed;
            return;
        }
        append(s, ch);
        return;
    }
    if (s.escaped) {
        s.escaped = false; // the escaped character is kept as written
    } else if (ch == '\\') {
        s.escaped = true;
        return;
    } else if (ch == '"') {
        s.value[s.value_len] = '\0';
        s.state = kFound;
        return;
    }
    append(s, ch);
}

} // namespace detail

/** Feeds the next chunk; stops at the value, a malformed key/value or past `max_stream_bytes`. */
template <Stream S> constexpr void feed(S &s, std::span<const std::uint8_t> chunk) {
    if (s.key == nullptr || s.key_len == 0U || s.state >= kFound) return;
    for (std::size_t i = 0; i < chunk.size() && s.state < kFound; ++i) {
        if (++s.total_seen > s.max_stream_bytes) {
            s.state = kFailed;
            return;
        }
        const char ch = static_cast<char>(chunk[i]);
        switch (s.state) {
        case kScan:
            if (ch == '"') {
                s.state = kKey;
                s.matched = 0U;
            }
            break;
        case kKey:
            if (ch == '"') s.state = s.matched == s.key_len ? kColon : kScan;
            else if (s.matched < s.key_len && ch == s.key[s.matched]) ++s.matched;
            else s.matched = s.key_len + 1U; // mismatch: wait for the closing quote
            break;
        case kColon:
            if (detail::space(ch)) break;
            if (ch == ':') {
                s.state = kValue;
                s.value_len = 0U;
                s.in_quotes = false;
                s.escaped = false;
            } else {
                s.state = kScan;
            }
            break;
        case kValue:
            detail::value(s, ch);
            break;
        default:
            break;
        }
    }
}

template <Stream S> constexpr bool found(const S &s) { return s.state == kFound; }

} // namespace haus::pool
