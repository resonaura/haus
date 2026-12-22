/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * MQTT 3.1.1 client core: packet builders, a packet reader that keeps the stream in step, the
 * PUBLISH parser and the client exchanges over any byte stream. A client supplies the buffers
 * and an inbox for messages that arrive while it waits for an acknowledgement: the C record
 * (haus/net/mqtt.h) or a host session with larger buffers (haus/host/mqtt.hpp). Constant
 * expressions; no heap, exceptions or RTTI.
 */

#pragma once

#include "haus/net/mqtt.h"

#include <algorithm>
#include <array>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>

namespace haus::mqtt {

using Bytes = std::span<const std::uint8_t>;

inline constexpr std::uint8_t kConnect = 0x10U;
inline constexpr std::uint8_t kConnack = 0x20U;
inline constexpr std::uint8_t kPublish = 0x30U;
inline constexpr std::uint8_t kPuback = 0x40U;
inline constexpr std::uint8_t kSubscribe = 0x82U;
inline constexpr std::uint8_t kSuback = 0x90U;
inline constexpr std::uint8_t kUnsubscribe = 0xA2U;
inline constexpr std::uint8_t kUnsuback = 0xB0U;
inline constexpr std::uint8_t kPingreq = 0xC0U;
inline constexpr std::uint8_t kPingresp = 0xD0U;
inline constexpr std::uint8_t kDisconnect = 0xE0U;
inline constexpr std::size_t kMaxRemaining = 268435455U;
/** Packets read while waiting for one acknowledgement before the wait gives up. */
inline constexpr unsigned kMaxInterleaved = 16U;

/** Largest bodies a client sends; the C record's are fixed, a host chooses its own. */
struct Limits {
    std::size_t connect = 512U;
    std::size_t publish = HAUS_MQTT_BUF_SIZE - 8U;
    std::size_t subscribe = 256U;
    std::size_t payload = HAUS_MQTT_MAX_PAYLOAD;
};

namespace detail {

/** Bytes written into a span, counting those that did not fit. */
struct Out {
    std::span<std::uint8_t> out;
    std::size_t size = 0U;

    constexpr void u8(unsigned v) {
        if (size < out.size()) out[size] = static_cast<std::uint8_t>(v & 0xFFU);
        ++size;
    }
    constexpr void u16(unsigned v) {
        u8(v >> 8U);
        u8(v);
    }
    constexpr void bytes(Bytes b) {
        for (const std::uint8_t v : b) u8(v);
    }
    /** A length-prefixed string; false when it is longer than 65535 bytes. */
    constexpr bool text(std::string_view s) {
        if (s.size() > 0xFFFFU) return false;
        u16(static_cast<unsigned>(s.size()));
        for (const char c : s) u8(static_cast<unsigned char>(c));
        return true;
    }
};

constexpr std::size_t lengthBytes(std::size_t n) {
    return n < 128U ? 1U : n < 16384U ? 2U : n < 2097152U ? 3U : 4U;
}

constexpr std::uint16_t u16(Bytes b, std::size_t at) {
    return static_cast<std::uint16_t>((static_cast<unsigned>(b[at]) << 8U) | b[at + 1U]);
}

} // namespace detail

/**
 * Writes `header`, the remaining length and the body `write` produces into `out`. Returns the
 * packet size, or 0 when `write` refuses, the body is larger than `bodyCap` or the packet does
 * not fit.
 */
template <typename Write>
constexpr std::size_t frame(std::span<std::uint8_t> out, std::uint8_t header, std::size_t bodyCap, Write write) {
    detail::Out probe{};
    if (!write(probe)) return 0U;
    const std::size_t body = probe.size;
    if (body > bodyCap || body > kMaxRemaining) return 0U;
    const std::size_t lb = detail::lengthBytes(body);
    if (1U + lb + body > out.size()) return 0U;
    out[0] = header;
    std::size_t rest = body;
    for (std::size_t i = 0; i < lb; ++i) {
        auto b = static_cast<std::uint8_t>(rest % 128U);
        rest /= 128U;
        if (rest > 0U) b = static_cast<std::uint8_t>(b | 0x80U);
        out[1U + i] = b;
    }
    detail::Out w{out.subspan(1U + lb, body)};
    (void)write(w);
    return 1U + lb + body;
}

/** A topic name: not empty, no wildcards and no NUL (MQTT 3.1.1 §1.5.3, §4.7.3). */
constexpr bool topicName(std::string_view t) {
    return !t.empty() && t.size() <= 0xFFFFU && t.find_first_of(std::string_view{"+#\0", 3}) == std::string_view::npos;
}

/** A topic filter: '#' alone in the last level, '+' alone in its level, no NUL (§4.7.1). */
constexpr bool topicFilter(std::string_view f) {
    if (f.empty() || f.size() > 0xFFFFU) return false;
    for (std::size_t i = 0; i < f.size(); ++i) {
        const bool levelStart = i == 0U || f[i - 1U] == '/';
        const bool levelEnd = i + 1U == f.size() || f[i + 1U] == '/';
        if (f[i] == '\0') return false;
        if (f[i] == '#' && (!levelStart || i + 1U != f.size())) return false;
        if (f[i] == '+' && (!levelStart || !levelEnd)) return false;
    }
    return true;
}

/** Optional Last Will and Testament (MQTT 3.1.1 §3.1.2.5). */
struct Will {
    std::string_view topic;
    Bytes payload;
    std::uint8_t qos = 0U;
    bool retain = false;
};

/**
 * CONNECT with optional Last Will and clean-session flag. An empty user name or password is not
 * sent; a password without a user name is refused (MQTT-3.1.2-22), and so are an empty client id,
 * a NUL in a string, or an invalid will topic/QoS.
 */
constexpr std::size_t connect(std::span<std::uint8_t> out, const Limits &limits, std::string_view clientId,
                              std::string_view username, std::string_view password, std::uint16_t keepalive,
                              const Will *will = nullptr, bool cleanSession = true) {
    if (clientId.empty() || (username.empty() && !password.empty())) return 0U;
    if (clientId.find('\0') != std::string_view::npos || username.find('\0') != std::string_view::npos) return 0U;
    const bool hasWill = will != nullptr && !will->topic.empty();
    if (hasWill && (!topicName(will->topic) || will->qos > 1U || will->payload.size() > 0xFFFFU)) return 0U;
    return frame(out, kConnect, limits.connect, [&](detail::Out &w) {
        w.u16(4U);
        w.bytes(std::array<std::uint8_t, 4>{'M', 'Q', 'T', 'T'});
        w.u8(4U); // protocol level: 3.1.1
        unsigned flags = cleanSession ? 0x02U : 0x00U;
        if (hasWill) {
            flags |= 0x04U | (static_cast<unsigned>(will->qos & 3U) << 3U);
            if (will->retain) flags |= 0x20U;
        }
        if (!username.empty()) flags |= 0x80U;
        if (!password.empty()) flags |= 0x40U;
        w.u8(flags);
        w.u16(keepalive);
        if (!w.text(clientId)) return false;
        if (hasWill) {
            if (!w.text(will->topic)) return false;
            w.u16(static_cast<unsigned>(will->payload.size()));
            w.bytes(will->payload);
        }
        return (username.empty() || w.text(username)) && (password.empty() || w.text(password));
    });
}

/** PUBLISH at QoS 0 or 1 to a topic name; `id` is sent at QoS 1 only. */
constexpr std::size_t publish(std::span<std::uint8_t> out, const Limits &limits, std::string_view topic, Bytes payload,
                              std::uint8_t qos, bool retain, std::uint16_t id) {
    if (qos > 1U || payload.size() > limits.payload || !topicName(topic)) return 0U;
    const auto header = static_cast<std::uint8_t>(kPublish | (qos << 1U) | (retain ? 1U : 0U));
    return frame(out, header, limits.publish, [&](detail::Out &w) {
        if (!w.text(topic)) return false;
        if (qos == 1U) w.u16(id);
        w.bytes(payload);
        return true;
    });
}

/** SUBSCRIBE to one topic filter at QoS 0 or 1. */
constexpr std::size_t subscribe(std::span<std::uint8_t> out, const Limits &limits, std::string_view filter,
                                std::uint8_t qos, std::uint16_t id) {
    if (qos > 1U || !topicFilter(filter)) return 0U;
    return frame(out, kSubscribe, limits.subscribe, [&](detail::Out &w) {
        w.u16(id);
        if (!w.text(filter)) return false;
        w.u8(qos);
        return true;
    });
}

/** UNSUBSCRIBE from one topic filter (MQTT 3.1.1 §3.10). */
constexpr std::size_t unsubscribe(std::span<std::uint8_t> out, const Limits &limits, std::string_view filter,
                                  std::uint16_t id) {
    if (!topicFilter(filter)) return 0U;
    return frame(out, kUnsubscribe, limits.subscribe, [&](detail::Out &w) {
        w.u16(id);
        return w.text(filter);
    });
}

inline constexpr std::array<std::uint8_t, 2> kPing = {kPingreq, 0U};
inline constexpr std::array<std::uint8_t, 2> kBye = {kDisconnect, 0U};

constexpr std::array<std::uint8_t, 4> puback(std::uint16_t id) {
    return {kPuback, 2U, static_cast<std::uint8_t>(id >> 8U), static_cast<std::uint8_t>(id & 0xFFU)};
}

/** The packet id after `id`, skipping 0 (MQTT-2.3.1-1). */
constexpr std::uint16_t nextId(std::uint16_t id) { return id == 0xFFFFU ? 1U : static_cast<std::uint16_t>(id + 1U); }

/** A byte stream: send everything or fail; receive some (> 0), end (0) or fail (< 0). */
template <typename S>
concept Stream = requires(S &s, Bytes out, std::span<std::uint8_t> in) {
    { s.sendAll(out) } -> std::same_as<bool>;
    { s.recvSome(in) } -> std::same_as<int>;
};

template <Stream S> constexpr bool readExact(S &s, std::span<std::uint8_t> dst) {
    for (std::size_t got = 0; got < dst.size();) {
        const int n = s.recvSome(dst.subspan(got));
        if (n <= 0) return false;
        got += std::min(static_cast<std::size_t>(n), dst.size() - got);
    }
    return true;
}

enum class Read : std::uint8_t {
    kPacket,   // the packet's body is in `rx`
    kNothing,  // no byte came: the stream ended, failed or timed out; nothing was consumed
    kBroken,   // the stream stopped inside the packet or its length is malformed: out of step
    kTooLarge, // the body was larger than `rx`; it was read and discarded, the stream is in step
};

/** Reads one packet: its fixed header, its remaining length and its body. */
template <Stream S>
constexpr Read readPacket(S &s, std::span<std::uint8_t> rx, std::uint8_t &header, std::size_t &length) {
    std::array<std::uint8_t, 1> b{};
    length = 0U;
    if (!readExact(s, b)) return Read::kNothing;
    header = b[0];
    std::size_t scale = 1U;
    for (unsigned i = 0;; ++i) {
        if (!readExact(s, b)) return Read::kBroken;
        length += static_cast<std::size_t>(b[0] & 0x7FU) * scale;
        if ((b[0] & 0x80U) == 0U) break;
        if (i == 3U) return Read::kBroken;
        scale *= 128U;
    }
    if (length <= rx.size()) return readExact(s, rx.first(length)) ? Read::kPacket : Read::kBroken;
    std::array<std::uint8_t, 64> sink{};
    for (std::size_t left = length; left > 0U;) {
        const std::size_t n = std::min(left, sink.size());
        if (!readExact(s, std::span{sink}.first(n))) return Read::kBroken;
        left -= n;
    }
    return Read::kTooLarge;
}

/** A received PUBLISH; topic and payload point into the receive buffer. */
struct Publish {
    Bytes topic;
    Bytes payload;
    std::uint8_t qos = 0U;
    bool retain = false;
    bool dup = false;
    std::uint16_t id = 0U;
};

enum class Parse : std::uint8_t {
    kOk,
    kMalformed, // too short for its topic or id, or a NUL in the topic (MQTT-1.5.3-2)
    kQos,       // QoS 2 or 3: this client subscribes at QoS 0 and 1 only
};

constexpr Parse parsePublish(std::uint8_t header, Bytes body, Publish &out) {
    out = Publish{};
    out.dup = (header & 0x08U) != 0U;
    out.qos = static_cast<std::uint8_t>((header >> 1U) & 0x03U);
    out.retain = (header & 0x01U) != 0U;
    if (out.qos > 1U) return Parse::kQos;
    if (body.size() < 2U) return Parse::kMalformed;
    const std::size_t topicLength = detail::u16(body, 0U);
    std::size_t at = 2U + topicLength;
    if (at > body.size()) return Parse::kMalformed;
    for (std::size_t i = 2U; i < at; ++i) {
        if (body[i] == 0U) return Parse::kMalformed;
    }
    if (out.qos == 1U) {
        if (at + 2U > body.size()) return Parse::kMalformed;
        out.id = detail::u16(body, at);
        if (out.id == 0U) return Parse::kMalformed; // MQTT-2.3.1-1: QoS 1 Packet ID must be non-zero
        at += 2U;
    }
    out.topic = body.subspan(2U, topicLength);
    out.payload = body.subspan(at);
    return Parse::kOk;
}

/**
 * Where a client keeps a PUBLISH that arrives while it waits for an acknowledgement: one held
 * message, given to the next poll. `fits` says whether a message fits the client's record at
 * all; one that does not, or that comes while one is held, is dropped and counted.
 */
template <typename I>
concept Inbox = requires(I &in, const I &cin, const Publish &p) {
    { cin.fits(p) } -> std::same_as<bool>;
    { cin.full() } -> std::same_as<bool>;
    in.hold(p);
    in.drop();
};

enum class Wait : std::uint8_t {
    kReply,   // a packet other than PUBLISH is in `rx`
    kNothing, // no reply came, an oversize reply was skipped, or too many PUBLISH packets came first
    kFailed,  // acknowledging a held message failed
    kBroken,  // the stream is out of step or the broker broke the protocol: end the connection
};

/**
 * Reads up to the next packet that is not a PUBLISH, keeping a PUBLISH that comes first in
 * `inbox`: acknowledged at QoS 1 when held, not acknowledged when dropped (its ownership is not
 * taken, MQTT-4.3.2-2).
 */
template <Stream S, Inbox I>
constexpr Wait await(S &s, std::span<std::uint8_t> rx, I &inbox, std::uint8_t &header, std::size_t &length) {
    for (unsigned n = 0; n < kMaxInterleaved; ++n) {
        const Read r = readPacket(s, rx, header, length);
        if (r == Read::kNothing) return Wait::kNothing;
        if (r == Read::kBroken) return Wait::kBroken;
        const bool published = (header & 0xF0U) == kPublish;
        if (r == Read::kTooLarge) {
            if (!published) return Wait::kNothing;
            inbox.drop();
            continue;
        }
        if (!published) return Wait::kReply;
        Publish p;
        if (parsePublish(header, Bytes{rx.first(length)}, p) != Parse::kOk) return Wait::kBroken;
        if (inbox.full() || !inbox.fits(p)) {
            inbox.drop();
            continue;
        }
        if (p.qos == 1U && !s.sendAll(puback(p.id))) return Wait::kFailed;
        inbox.hold(p);
    }
    return Wait::kNothing;
}

enum class Outcome : std::uint8_t {
    kDone,
    kFailed, // the call failed; the connection is still in step
    kBroken, // end the connection
};

/** Sends CONNECT and reads the CONNACK that accepts it; anything else ends the attempt. */
template <Stream S> constexpr bool handshake(S &s, Bytes packet, std::span<std::uint8_t> rx) {
    std::uint8_t header = 0U;
    std::size_t length = 0U;
    return s.sendAll(packet) && readPacket(s, rx, header, length) == Read::kPacket && header == kConnack &&
           length == 2U && rx[1] == 0U;
}

/**
 * Sends `packet` and waits for its acknowledgement `want`: PUBACK or SUBACK with `id` (a SUBACK
 * that grants a QoS) or PINGRESP. With `want` 0 it only sends.
 */
template <Stream S, Inbox I>
constexpr Outcome request(S &s, std::span<std::uint8_t> rx, I &inbox, Bytes packet, std::uint8_t want,
                          std::uint16_t id) {
    if (!s.sendAll(packet)) return Outcome::kFailed;
    if (want == 0U) return Outcome::kDone;
    std::uint8_t header = 0U;
    std::size_t length = 0U;
    const Wait w = await(s, rx, inbox, header, length);
    if (w == Wait::kBroken) return Outcome::kBroken;
    if (w != Wait::kReply || header != want) return Outcome::kFailed;
    const Bytes body = rx.first(length);
    bool ok = length == 0U;
    if (want == kPuback || want == kUnsuback) ok = length == 2U && detail::u16(body, 0U) == id;
    if (want == kSuback) ok = length >= 3U && detail::u16(body, 0U) == id && body[2] != 0x80U;
    return ok ? Outcome::kDone : Outcome::kFailed;
}

enum class Polled : std::uint8_t {
    kMessage, // `out` holds a PUBLISH, acknowledged at QoS 1
    kNone,    // no packet, another packet, a dropped message or a failed acknowledgement
    kBroken,  // end the connection
};

/** Reads the next packet; a PUBLISH that fits the inbox's record is the message. */
template <Stream S, Inbox I>
constexpr Polled poll(S &s, std::span<std::uint8_t> rx, I &inbox, Publish &out, bool eofIsBroken = false) {
    std::uint8_t header = 0U;
    std::size_t length = 0U;
    const Read r = readPacket(s, rx, header, length);
    if (r == Read::kNothing) return eofIsBroken ? Polled::kBroken : Polled::kNone;
    if (r == Read::kBroken) return Polled::kBroken;
    if ((header & 0xF0U) != kPublish) return Polled::kNone;
    if (r == Read::kTooLarge) {
        inbox.drop();
        return Polled::kNone;
    }
    if (parsePublish(header, Bytes{rx.first(length)}, out) != Parse::kOk) return Polled::kBroken;
    if (!inbox.fits(out)) {
        inbox.drop();
        return Polled::kNone;
    }
    if (out.qos == 1U && !s.sendAll(puback(out.id))) return eofIsBroken ? Polled::kBroken : Polled::kNone;
    return Polled::kMessage;
}

} // namespace haus::mqtt
