/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of the bounded resources (haus/pool.h) over haus/pool.hpp. */

#include "haus/pool.hpp"

#include <string_view>

namespace {

namespace pool = haus::pool;

static_assert([] {
    haus_backoff_t b{};
    pool::init(b, 1000U, 60000U);
    const std::uint32_t expect[] = {1000U, 2000U, 4000U, 8000U, 16000U, 32000U, 60000U, 60000U};
    for (const std::uint32_t wait : expect)
        if (pool::recordFailure(b, 5U) != wait) return false;
    for (int i = 0; i < 300; ++i) pool::recordFailure(b, 5U);
    if (b.failures != UINT8_MAX || pool::recordFailure(b, 10U) != 60000U || b.next_retry_mono_ms != 60010U)
        return false;
    if (pool::ready(b, 60009U) || !pool::ready(b, 60010U)) return false;
    pool::init(b, 0U, 10U);
    return b.base_ms == 1000U && b.max_ms == 1000U && pool::recordFailure(b, 0U) == 1000U;
}(), "backoff doubles from the base, caps at the maximum and saturates its failure count");

static_assert([] {
    haus_comm_pool_t p{};
    pool::reset(p);
    std::uint8_t *got[HAUS_COMM_POOL_SLOTS] = {};
    for (std::uint8_t *&g : got) g = pool::acquire(p, HAUS_COMM_BLOCK_BYTES);
    if (pool::acquire(p, 1U) != nullptr || pool::acquire(p, 0U) != nullptr) return false;
    if (pool::acquire(p, HAUS_COMM_BLOCK_BYTES + 1U) != nullptr || p.alloc_failures != 3U) return false;
    got[1][7] = 0xA5U;
    if (!pool::release(p, got[1]) || pool::release(p, got[1]) || got[1][7] != 0U) return false;
    if (pool::acquire(p, 8U) != got[1] || p.peak_used != HAUS_COMM_POOL_SLOTS) return false;
    pool::releaseAll(p);
    return pool::acquire(p, 8U) == got[0];
}(), "scratch blocks: bounded, zeroized on release, first free block reused");

static_assert([] {
    haus_conn_pool_t c{};
    pool::reset(c);
    for (std::uint32_t d = 1; d <= HAUS_CONN_POOL_CAP; ++d) {
        const auto got = pool::acquire(c, d, 1U, d == 1U, 100U + d);
        if (got.slot == nullptr || got.evictedFd != HAUS_INVALID_SOCKET) return false;
        got.slot->fd = static_cast<haus_socket_t>(10U + d);
    }
    if (pool::acquire(c, 3U, 1U, false, 500U).slot != &c.slots[2]) return false; // reuse refreshes LRU
    const auto evicted = pool::acquire(c, 99U, 2U, false, 600U); // device 1 is critical: evict 2
    if (evicted.slot != &c.slots[1] || evicted.evictedFd != static_cast<haus_socket_t>(12U) || c.evictions != 1U)
        return false;
    // Five critical devices take the remaining non-critical slots; then every slot is critical.
    for (std::uint32_t d = 200; d < 200U + HAUS_CONN_POOL_CAP - 1U; ++d) pool::acquire(c, d, 1U, true, 700U);
    return pool::acquire(c, 300U, 1U, false, 800U).slot == nullptr && c.rejected == 1U &&
           pool::acquire(c, 0U, 1U, false, 800U).slot == nullptr;
}(), "connections: reuse, LRU eviction of non-critical slots, rejection when all are critical");

constexpr bool extract(const char *key, std::string_view json, std::size_t chunk, std::string_view want) {
    haus_json_stream_t s{};
    pool::init(s, key, 0U);
    for (std::size_t at = 0; at < json.size(); at += chunk) {
        const std::string_view part = json.substr(at, chunk);
        std::uint8_t bytes[64] = {};
        for (std::size_t i = 0; i < part.size(); ++i) bytes[i] = static_cast<std::uint8_t>(part[i]);
        pool::feed(s, std::span<const std::uint8_t>(bytes, part.size()));
    }
    return pool::found(s) == !want.empty() && std::string_view(s.value, want.empty() ? 0U : s.value_len) == want;
}

static_assert(extract("key", R"({"a":1, "keyx":2, "key" : "va\"l", "key":3})", 1U, "va\"l"));
static_assert(extract("key", R"({"key":42,"b":1})", 5U, "42"));
static_assert(extract("key", R"({"key":})", 3U, ""));
static_assert(extract("key", "{\"key\":\t7\t}", 4U, "7\t"), "a tab ends no bare value");
constexpr std::string_view k63 = R"({"k":"012345678901234567890123456789012345678901234567890123456789012"})";
constexpr std::string_view k64 = R"({"k":"0123456789012345678901234567890123456789012345678901234567890123"})";
static_assert(extract("k", k63, 64U, k63.substr(6, 63)) && extract("k", k64, 64U, ""),
              "a 63-byte value fits with its terminator; a 64-byte one fails");

} // namespace

extern "C" void haus_comm_pool_init(haus_comm_pool_t *p) {
    if (p != nullptr) pool::reset(*p);
}

extern "C" uint8_t *haus_comm_pool_acquire(haus_comm_pool_t *p, size_t min_bytes) {
    return p != nullptr ? pool::acquire(*p, min_bytes) : nullptr;
}

extern "C" bool haus_comm_pool_release(haus_comm_pool_t *p, uint8_t *ptr) {
    return p != nullptr && pool::release(*p, ptr);
}

extern "C" void haus_comm_pool_release_all(haus_comm_pool_t *p) {
    if (p != nullptr) pool::releaseAll(*p);
}

extern "C" void haus_lifetime_init(haus_lifetime_mgr_t *m, bool ble_release_permitted,
                                   uint32_t max_commissioning_ms) {
    if (m != nullptr) pool::init(*m, ble_release_permitted, max_commissioning_ms);
}

extern "C" bool haus_lifetime_begin_commissioning(haus_lifetime_mgr_t *m, bool needs_ble, uint64_t now_mono_ms) {
    return m != nullptr && pool::beginCommissioning(*m, needs_ble, now_mono_ms);
}

extern "C" bool haus_lifetime_end_commissioning(haus_lifetime_mgr_t *m, haus_comm_pool_t *p,
                                                bool ble_still_required_by_devices) {
    return m != nullptr && pool::endCommissioning(*m, p, ble_still_required_by_devices);
}

extern "C" void haus_conn_pool_init(haus_conn_pool_t *cp) {
    if (cp != nullptr) pool::reset(*cp);
}

extern "C" haus_conn_slot_t *haus_conn_pool_acquire(haus_conn_pool_t *cp, uint32_t device_id, uint8_t proto_tag,
                                                    bool critical, uint64_t now_mono_ms, haus_socket_t *evicted_fd) {
    if (evicted_fd != nullptr) *evicted_fd = HAUS_INVALID_SOCKET;
    if (cp == nullptr) return nullptr;
    const pool::Acquired got = pool::acquire(*cp, device_id, proto_tag, critical, now_mono_ms);
    if (evicted_fd != nullptr) *evicted_fd = got.evictedFd;
    return got.slot;
}

extern "C" void haus_backoff_init(haus_backoff_t *b, uint32_t base_ms, uint32_t max_ms) {
    if (b != nullptr) pool::init(*b, base_ms, max_ms);
}

extern "C" void haus_backoff_reset(haus_backoff_t *b) {
    if (b != nullptr) pool::reset(*b);
}

extern "C" uint32_t haus_backoff_record_failure(haus_backoff_t *b, uint64_t now_mono_ms) {
    return b != nullptr ? pool::recordFailure(*b, now_mono_ms) : 0U;
}

extern "C" bool haus_backoff_ready(const haus_backoff_t *b, uint64_t now_mono_ms) {
    return b != nullptr && pool::ready(*b, now_mono_ms);
}

extern "C" void haus_json_stream_init(haus_json_stream_t *s, const char *key, size_t max_stream_bytes) {
    if (s != nullptr) pool::init(*s, key, max_stream_bytes);
}

extern "C" void haus_json_stream_feed(haus_json_stream_t *s, const uint8_t *chunk, size_t len) {
    if (s != nullptr && chunk != nullptr) pool::feed(*s, std::span<const std::uint8_t>(chunk, len));
}

extern "C" bool haus_json_stream_found(const haus_json_stream_t *s) { return s != nullptr && pool::found(*s); }
