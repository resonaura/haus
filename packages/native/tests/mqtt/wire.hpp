/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Wire bytes of the MQTT differential test: the test's own MQTT 3.1.1 encoders (§2, §3), and
 * random topics, filters, payloads and broker packets, kept as byte strings.
 */

#pragma once

#include "../net/random.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace mqtttest {

using nettest::Random;

inline std::string length(size_t n) {
    std::string s;
    do {
        auto b = static_cast<uint8_t>(n % 128U);
        n /= 128U;
        if (n > 0U) b = static_cast<uint8_t>(b | 0x80U);
        s += static_cast<char>(b);
    } while (n > 0U);
    return s;
}
inline std::string u16(size_t v) { return {static_cast<char>((v >> 8U) & 0xFFU), static_cast<char>(v & 0xFFU)}; }
inline std::string str(std::string_view s) { return u16(s.size()) + std::string(s); }
inline std::string packet(unsigned header, std::string_view body) {
    return static_cast<char>(header) + length(body.size()) + std::string(body);
}

inline std::string connect(std::string_view id, std::string_view user, std::string_view pass, uint16_t keepalive) {
    const unsigned flags = 0x02U | (user.empty() ? 0U : 0x80U) | (pass.empty() ? 0U : 0x40U);
    std::string body = str("MQTT") + static_cast<char>(4) + static_cast<char>(flags) + u16(keepalive) + str(id);
    if (!user.empty()) body += str(user);
    if (!pass.empty()) body += str(pass);
    return packet(0x10U, body);
}
inline std::string publish(unsigned qos, bool retain, bool dup, std::string_view topic, uint16_t id,
                           std::string_view payload) {
    std::string body = str(topic);
    if (qos == 1U) body += u16(id);
    body += payload;
    return packet(0x30U | (dup ? 0x08U : 0U) | (qos << 1U) | (retain ? 1U : 0U), body);
}
inline std::string subscribe(std::string_view filter, unsigned qos, uint16_t id) {
    return packet(0x82U, u16(id) + str(filter) + static_cast<char>(qos));
}
inline std::string puback(uint16_t id) { return packet(0x40U, u16(id)); }
inline std::string suback(uint16_t id, unsigned code) { return packet(0x90U, u16(id) + static_cast<char>(code)); }
inline const std::string kPingreq = packet(0xC0U, "");
inline const std::string kPingresp = packet(0xD0U, "");
inline const std::string kDisconnect = packet(0xE0U, "");
/** What the C client reads in place of a packet the new client skips: an UNSUBACK it never waits for. */
inline const std::string kPlaceholder = packet(0xB0U, u16(1));

inline std::string letters(Random &rng, size_t min, size_t max) {
    std::string s(min + rng.below(static_cast<uint32_t>(max - min + 1U)), 'a');
    for (char &c : s) c = rng.chance(8) ? static_cast<char>('0' + rng.below(10)) : rng.letter();
    return s;
}
/** Any bytes but NUL, as a broker may send in a topic. */
inline std::string text(Random &rng, size_t n) {
    std::string s(n, 'a');
    for (char &c : s) c = rng.chance(3) ? static_cast<char>(1U + rng.below(255U)) : rng.letter();
    return s;
}
inline std::string bytes(Random &rng, size_t n) {
    std::string s(n, '\0');
    for (char &c : s) c = rng.byte();
    return s;
}
inline size_t size(Random &rng, size_t min, size_t max) { return min + rng.below(static_cast<uint32_t>(max - min + 1U)); }

/** A topic name: levels of letters, sometimes empty levels ("/a", "a//b"). */
inline std::string topicName(Random &rng) {
    std::string t;
    const uint32_t levels = 1U + rng.below(5U);
    for (uint32_t i = 0; i < levels; ++i) {
        if (i > 0U) t += '/';
        if (!rng.chance(8)) t += letters(rng, 1U, 8U);
    }
    return t.empty() ? "x" : t;
}

inline bool validFilter(std::string_view f) {
    if (f.empty()) return false;
    for (size_t i = 0; i < f.size(); ++i) {
        const bool start = i == 0U || f[i - 1U] == '/';
        const bool end = i + 1U == f.size() || f[i + 1U] == '/';
        if ((f[i] == '#' && (!start || i + 1U != f.size())) || (f[i] == '+' && (!start || !end))) return false;
    }
    return true;
}

/** A filter of letters, '+' levels and a '#' level, valid or broken in the ways §4.7.1 forbids. */
inline std::string filter(Random &rng, bool valid) {
    static constexpr std::array<std::string_view, 9> broken = {"", "a#", "a/#/b", "#/", "+a", "a+", "a/b+/c", "#a", "++"};
    if (!valid && rng.chance(2)) return std::string(rng.pick(broken));
    std::string f;
    const uint32_t levels = 1U + rng.below(4U);
    for (uint32_t i = 0; i < levels; ++i) {
        if (i > 0U) f += '/';
        const uint32_t kind = rng.below(6U);
        f += kind == 0U ? "+" : kind == 1U && i + 1U == levels ? "#" : letters(rng, 1U, 6U);
    }
    if (!valid) f.insert(rng.below(static_cast<uint32_t>(f.size() + 1U)), 1, rng.chance(2) ? '#' : '+');
    return f;
}

inline bool validTopic(std::string_view t) { return !t.empty() && t.find_first_of("+#") == std::string_view::npos; }

inline std::string badTopic(Random &rng) {
    static constexpr std::array<std::string_view, 6> pool = {"", "+", "#", "a/+", "a/#", "+/b"};
    if (rng.chance(2)) return std::string(rng.pick(pool));
    std::string t = topicName(rng);
    t.insert(rng.below(static_cast<uint32_t>(t.size() + 1U)), 1, rng.chance(2) ? '#' : '+');
    return t;
}

} // namespace mqtttest
