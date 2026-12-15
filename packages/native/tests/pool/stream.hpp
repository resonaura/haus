/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Streaming JSON extractor part of the bounded-resource differential test: JSON-like text (real
 * documents and byte noise) is fed in random chunks to the C ABI build and the C11 reference,
 * whose every field must match. A stream with a 256-byte value buffer, the generic template's
 * other capacity, must agree with them wherever both buffers can hold the value.
 */

#pragma once

#include "common.hpp"
#include "haus/pool.h"
#include "haus/pool.hpp"

#include <array>
#include <cstring>
#include <string>
#include <string_view>

extern "C" {
void ref_json_stream_init(haus_json_stream_t *s, const char *key, size_t max_stream_bytes);
void ref_json_stream_feed(haus_json_stream_t *s, const uint8_t *chunk, size_t len);
bool ref_json_stream_found(const haus_json_stream_t *s);
}

namespace pooltest {

/** Same fields as haus_json_stream_t with a larger value buffer. */
struct WideStream {
    const char *key = nullptr;
    std::size_t key_len = 0U;
    std::uint8_t state = 0U;
    std::size_t matched = 0U;
    bool in_quotes = false;
    bool escaped = false;
    std::array<char, 256> value{};
    std::size_t value_len = 0U;
    std::size_t total_seen = 0U;
    std::size_t max_stream_bytes = 0U;
};

static_assert(haus::pool::Stream<WideStream>);

inline bool same(const haus_json_stream_t &a, const haus_json_stream_t &b) {
    const bool terminated = a.state == haus::pool::kFound;
    return a.key == b.key && a.key_len == b.key_len && a.state == b.state && a.matched == b.matched &&
           a.in_quotes == b.in_quotes && a.escaped == b.escaped && a.value_len == b.value_len &&
           a.total_seen == b.total_seen && a.max_stream_bytes == b.max_stream_bytes &&
           std::memcmp(a.value, b.value, a.value_len + (terminated ? 1U : 0U)) == 0;
}

inline std::string token(Random &rng, const std::string &key) {
    static constexpr std::string_view kValues[] = {"42", "-7.5", "true", "null", "\"on\"", "\"a\\\"b\"", "\"\\\\\"",
                                                   "\"\"", "{}", "[1,2]", "\"x\ty\"", "1e3", "12\"3\"", "a\"b"};
    switch (rng.below(10)) {
    case 0: return std::string(1U + rng.below(80), static_cast<char>('a' + rng.below(3))); // long bare value
    case 1: return "\"" + std::string(50U + rng.below(30), 'v') + "\"";                    // near the 64-byte edge
    case 2: return std::string(kValues[rng.below(14)]);
    default: {
        std::string text = "\"";
        text += rng.chance(2) ? key : key.substr(0, rng.below(static_cast<uint32_t>(key.size()) + 1U)) + "z";
        text += "\"";
        text += std::string(rng.below(3), rng.chance(2) ? ' ' : '\t');
        text += rng.chance(10) ? "" : ":";
        text += std::string(rng.below(3), ' ');
        return text;
    }
    }
}

inline std::string document(Random &rng, const std::string &key) {
    static constexpr char kNoise[] = {'"', '\\', ':', ',', '{', '}', '[', ']', ' ', '\t', '\n', '\r', 'k', 'e', 'y', '1'};
    std::string text = rng.chance(2) ? "{" : "";
    const uint32_t parts = 1U + rng.below(12);
    for (uint32_t i = 0; i < parts; ++i) {
        if (rng.chance(6)) {
            for (uint32_t n = rng.below(12); n > 0U; --n) text += kNoise[rng.below(sizeof kNoise)];
        } else {
            text += token(rng, key);
        }
        static constexpr std::string_view kSeparators[] = {",", ", ", "]", "}", "\n", "\r", "\t,"};
        text += kSeparators[rng.below(7)];
    }
    if (rng.chance(4)) text += std::string(1U, static_cast<char>(rng.below(256))); // any byte
    return text + "}";
}

inline void json(uint64_t seed) {
    gSeed = seed;
    gPart = "json";
    Random rng{seed | 1U};
    static constexpr const char *kKeys[] = {"key", "k", "state", "on_off", "", nullptr};
    for (gStep = 0; gStep < 400; ++gStep, ++gOps) {
        const char *key = kKeys[rng.below(6)];
        const std::string text = document(rng, key != nullptr ? key : "key");
        const std::size_t limit = rng.chance(4) ? rng.below(static_cast<uint32_t>(text.size()) + 8U) : 0U;
        haus_json_stream_t a{}, r{};
        std::memset(&a, 0xA5, sizeof a); // init must clear every field
        std::memset(&r, 0x5A, sizeof r);
        WideStream w{};
        haus_json_stream_init(&a, key, limit);
        ref_json_stream_init(&r, key, limit);
        haus::pool::init(w, key, limit);
        check(same(a, r), "init");
        const auto *bytes = reinterpret_cast<const uint8_t *>(text.data());
        for (std::size_t at = 0; at < text.size();) {
            const std::size_t len = std::min<std::size_t>(rng.chance(3) ? 1U : 1U + rng.below(24), text.size() - at);
            haus_json_stream_feed(&a, bytes + at, len);
            ref_json_stream_feed(&r, bytes + at, len);
            haus::pool::feed(w, std::span<const uint8_t>(bytes + at, len));
            check(same(a, r), "fields after a chunk");
            at += len;
        }
        haus_json_stream_feed(&a, nullptr, 3U);
        ref_json_stream_feed(&r, nullptr, 3U);
        check(same(a, r) && haus_json_stream_found(&a) == ref_json_stream_found(&r), "found");
        const std::string_view va(a.value, a.value_len);
        const std::string_view vw(w.value.data(), w.value_len);
        if (haus_json_stream_found(&a))
            check(haus::pool::found(w) && vw == va, "a wide buffer finds the same value");
        if (haus::pool::found(w) && w.value_len < sizeof a.value - 1U)
            check(haus_json_stream_found(&a) && vw == va, "a value that fits is found by both");
    }
    check(!haus_json_stream_found(nullptr), "null stream");
    haus_json_stream_init(nullptr, "key", 0U);
    haus_json_stream_feed(nullptr, nullptr, 0U);
}

} // namespace pooltest
