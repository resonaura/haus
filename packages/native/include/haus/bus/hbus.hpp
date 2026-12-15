/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Haus Mini HBus v2 between the main MCU and its coprocessor: COBS framing, CRC-16/CCITT-FALSE,
 * per-session HKDF keys and truncated HMAC-SHA256 tags bound to the trust domain and both boot
 * epochs, and the coprocessor supervisor. Constexpr and heap-free; the C ABI is haus/bus/hbus.h.
 *
 * Two differences from the retired C11 code, both fixes:
 * - unpack refuses a frame whose payload exceeds HAUS_HBUS_MAX_PAYLOAD. Unauthenticated frames
 *   could decode with up to 272 payload bytes, spilling into the tag field;
 * - the watchdog's reset count is cleared by an accepted heartbeat or health frame instead of
 *   by every handshake, so a coprocessor that comes back and stalls again is eventually given
 *   up on (FAULTED). Before, the count never passed one. The count saturates instead of wrapping.
 */

#pragma once

#include "haus/bus/hbus.h"
#include "haus/crypto/sha256.hpp"

#include <algorithm>
#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <span>

namespace haus::hbus {

inline constexpr std::size_t kMaxPayload = HAUS_HBUS_MAX_PAYLOAD;
inline constexpr std::size_t kHeader = HAUS_HBUS_HEADER_BYTES;
inline constexpr std::size_t kMac = HAUS_HBUS_MAC_BYTES;
inline constexpr std::size_t kCrc = HAUS_HBUS_CRC_BYTES;
inline constexpr std::size_t kMaxRaw = HAUS_HBUS_MAX_RAW;
inline constexpr std::uint16_t kFlagAuth = HAUS_HBUS_FLAG_AUTH;

using crypto::Bytes;
using Key = std::span<const std::uint8_t, 32>;
using KeyOut = std::span<std::uint8_t, 32>;
using Nonce = std::span<const std::uint8_t, 16>;
using MacOut = std::span<std::uint8_t, kMac>;

/** What authenticates a frame: the session key and the context the tag is bound to. */
struct Session {
    Key key;
    haus_trust_domain_t domain;
    std::uint32_t hostEpoch;
    std::uint32_t cpEpoch;
};

namespace detail {

inline constexpr std::array<std::uint8_t, 20> kSessionInfo = {
    'h', 'a', 'u', 's', '.', 'h', 'b', 'u', 's', '.', 's', 'e', 's', 's', 'i', 'o', 'n', '.', 'v', '2'};

constexpr void putLe32(std::span<std::uint8_t> out, std::size_t at, std::uint32_t value) {
    for (std::size_t i = 0; i < 4U; ++i) out[at + i] = static_cast<std::uint8_t>(value >> (i * 8U));
}

constexpr std::uint32_t le32(Bytes in, std::size_t at) {
    return std::uint32_t{in[at]} | (std::uint32_t{in[at + 1U]} << 8) | (std::uint32_t{in[at + 2U]} << 16) |
           (std::uint32_t{in[at + 3U]} << 24);
}

constexpr std::uint16_t le16(Bytes in, std::size_t at) {
    return static_cast<std::uint16_t>(in[at] | (in[at + 1U] << 8));
}

constexpr bool nonzero(Key key) {
    std::uint8_t acc = 0U;
    for (const std::uint8_t b : key) acc = static_cast<std::uint8_t>(acc | b);
    return acc != 0U;
}

/** Clears a struct, padding included, the way the C code's memset did. */
template <class T> constexpr void clear(T &object) {
    if consteval {
        object = T{};
    } else {
        std::memset(&object, 0, sizeof(T));
    }
}

} // namespace detail

// Framing.

constexpr std::uint16_t crc16(Bytes data) {
    std::uint16_t crc = 0xffffU;
    for (const std::uint8_t byte : data) {
        crc = static_cast<std::uint16_t>(crc ^ (byte << 8));
        for (unsigned b = 0; b < 8U; ++b)
            crc = (crc & 0x8000U) != 0U ? static_cast<std::uint16_t>((crc << 1) ^ 0x1021U)
                                        : static_cast<std::uint16_t>(crc << 1);
    }
    return crc;
}

/** Encoded length, or 0 for empty input or when the output (at least len + 2) is too small. */
constexpr std::size_t cobsEncode(Bytes in, std::span<std::uint8_t> out) {
    if (in.empty() || out.size() < in.size() + 2U) return 0U;
    std::size_t write = 1U;
    std::size_t codeAt = 0U;
    std::uint8_t code = 1U;
    for (const std::uint8_t byte : in) {
        if (write >= out.size()) return 0U;
        if (byte == 0U) {
            out[codeAt] = code;
            code = 1U;
            codeAt = write++;
            continue;
        }
        out[write++] = byte;
        if (++code == 0xffU) {
            out[codeAt] = code;
            code = 1U;
            codeAt = write++;
        }
    }
    if (codeAt >= out.size()) return 0U;
    out[codeAt] = code;
    return write;
}

/** Decoded length, or 0 for malformed input or when the output is too small. */
constexpr std::size_t cobsDecode(Bytes in, std::span<std::uint8_t> out) {
    std::size_t read = 0U;
    std::size_t write = 0U;
    while (read < in.size()) {
        const std::uint8_t code = in[read++];
        if (code == 0U || read + (code - 1U) > in.size()) return 0U;
        for (std::uint8_t i = 1U; i < code; ++i) {
            if (in[read] == 0U || write >= out.size()) return 0U;
            out[write++] = in[read++];
        }
        if (code < 0xffU && read < in.size()) {
            if (write >= out.size()) return 0U;
            out[write++] = 0U;
        }
    }
    return write;
}

// Session keys and tags.

constexpr bool deriveSessionKey(haus_trust_domain_t domain, Key root, Nonce hostNonce, Nonce cpNonce,
                                std::uint32_t hostEpoch, std::uint32_t cpEpoch, std::uint32_t sessionId,
                                KeyOut out) {
    if (domain != HAUS_DOMAIN_DEV && domain != HAUS_DOMAIN_PROD) return false;
    if (!detail::nonzero(root)) return false;
    std::array<std::uint8_t, 45> salt{};
    salt[0] = static_cast<std::uint8_t>(domain);
    std::ranges::copy(hostNonce, salt.begin() + 1);
    std::ranges::copy(cpNonce, salt.begin() + 17);
    detail::putLe32(salt, 33U, hostEpoch);
    detail::putLe32(salt, 37U, cpEpoch);
    detail::putLe32(salt, 41U, sessionId);
    return crypto::hkdf(salt, root, detail::kSessionInfo, out);
}

constexpr void computeMac(Key key, haus_trust_domain_t domain, std::uint32_t hostEpoch, std::uint32_t cpEpoch,
                          Bytes body, MacOut out) {
    std::array<std::uint8_t, 9> prefix{};
    prefix[0] = static_cast<std::uint8_t>(domain);
    detail::putLe32(prefix, 1U, hostEpoch);
    detail::putLe32(prefix, 5U, cpEpoch);
    crypto::Digest full{};
    haus_hmac_sha256_ctx_t h{};
    crypto::init(h, key);
    crypto::update(h, prefix);
    crypto::update(h, body);
    crypto::finish(h, full);
    std::ranges::copy(Bytes{full}.first(kMac), out.begin());
    crypto::zeroize(full);
}

// Frames.

/** Encoded length, or 0. With a session the AUTH flag is set and the tag appended. */
constexpr std::size_t pack(const haus_hbus_frame_t &f, const Session *session, std::span<std::uint8_t> out) {
    if (f.payload_len > kMaxPayload) return 0U;
    std::array<std::uint8_t, kMaxRaw> raw{};
    const std::uint16_t flags = session != nullptr ? static_cast<std::uint16_t>(f.flags | kFlagAuth) : f.flags;
    raw[0] = f.abi_version;
    raw[1] = f.msg_type;
    raw[2] = static_cast<std::uint8_t>(flags & 0xffU);
    raw[3] = static_cast<std::uint8_t>(flags >> 8);
    detail::putLe32(raw, 4U, f.session_id);
    detail::putLe32(raw, 8U, f.seq);
    std::ranges::copy(Bytes{f.payload}.first(f.payload_len), raw.begin() + kHeader);
    std::size_t pos = kHeader + f.payload_len;
    if (session != nullptr) {
        computeMac(session->key, session->domain, session->hostEpoch, session->cpEpoch, Bytes{raw}.first(pos),
                   MacOut{raw.data() + pos, kMac});
        pos += kMac;
    }
    const std::uint16_t crc = crc16(Bytes{raw}.first(pos));
    raw[pos] = static_cast<std::uint8_t>(crc & 0xffU);
    raw[pos + 1U] = static_cast<std::uint8_t>(crc >> 8);
    return cobsEncode(Bytes{raw}.first(pos + kCrc), out);
}

/**
 * Decodes and checks one frame. With a session only frames with a valid tag are accepted;
 * without one a tag is returned unverified. `out` is written only on success.
 */
constexpr bool unpack(Bytes encoded, const Session *session, haus_hbus_frame_t &out) {
    if (encoded.empty()) return false;
    std::array<std::uint8_t, kMaxRaw> raw{};
    const std::size_t rawLen = cobsDecode(encoded, raw);
    if (rawLen < kHeader + kCrc) return false;
    const std::size_t noCrc = rawLen - kCrc;
    if (detail::le16(raw, noCrc) != crc16(Bytes{raw}.first(noCrc))) return false;
    const std::uint16_t flags = detail::le16(raw, 2U);
    const bool hasAuth = (flags & kFlagAuth) != 0U;
    if (session != nullptr && !hasAuth) return false;
    std::size_t bodyLen = noCrc;
    bool verified = false;
    if (hasAuth) {
        if (noCrc < kHeader + kMac) return false;
        bodyLen = noCrc - kMac;
        if (session != nullptr) {
            std::array<std::uint8_t, kMac> expected{};
            computeMac(session->key, session->domain, session->hostEpoch, session->cpEpoch,
                       Bytes{raw}.first(bodyLen), expected);
            verified = crypto::equal(expected, Bytes{raw}.subspan(bodyLen, kMac));
            crypto::zeroize(expected);
            if (!verified) return false;
        }
    }
    if (bodyLen - kHeader > kMaxPayload) return false;
    detail::clear(out);
    out.abi_version = raw[0];
    out.msg_type = raw[1];
    out.flags = flags;
    out.session_id = detail::le32(raw, 4U);
    out.seq = detail::le32(raw, 8U);
    out.payload_len = static_cast<std::uint16_t>(bodyLen - kHeader);
    std::ranges::copy(Bytes{raw}.subspan(kHeader, out.payload_len), std::begin(out.payload));
    if (hasAuth) std::ranges::copy(Bytes{raw}.subspan(bodyLen, kMac), std::begin(out.mac));
    out.authenticated = verified;
    return true;
}

// Coprocessor supervisor.

constexpr void init(haus_cp_supervisor_t &sup, std::uint32_t sessionId, std::uint32_t heartbeatTimeoutMs,
                    std::uint8_t maxResets) {
    detail::clear(sup);
    sup.state = HAUS_CP_STATE_NEGOTIATING;
    sup.domain = HAUS_DOMAIN_DEV;
    sup.session_id = sessionId != 0U ? sessionId : 1U;
    sup.host_boot_epoch = 1U;
    sup.cp_boot_epoch = 1U;
    sup.heartbeat_timeout_ms = heartbeatTimeoutMs != 0U ? heartbeatTimeoutMs : 15000U;
    sup.max_resets = maxResets != 0U ? maxResets : 3U;
}

namespace detail {

constexpr bool compatible(std::uint8_t peerMin, std::uint8_t peerMax) {
    return peerMax >= HAUS_HBUS_ABI_MIN && peerMin <= HAUS_HBUS_ABI_MAX;
}

constexpr void online(haus_cp_supervisor_t &sup, std::uint8_t peerMax, std::uint32_t peerCaps, std::uint64_t now) {
    sup.negotiated_abi = peerMax < HAUS_HBUS_ABI_MAX ? peerMax : static_cast<std::uint8_t>(HAUS_HBUS_ABI_MAX);
    sup.peer_caps = peerCaps;
    sup.state = HAUS_CP_STATE_ONLINE;
    sup.last_heartbeat_mono_ms = now;
}

} // namespace detail

/** Authenticated handshake: derives and installs the session key, then goes online. */
constexpr bool establish(haus_cp_supervisor_t &sup, haus_trust_domain_t domain, Key root, Nonce hostNonce,
                         Nonce cpNonce, std::uint32_t hostEpoch, std::uint32_t cpEpoch, std::uint8_t peerMin,
                         std::uint8_t peerMax, std::uint32_t peerCaps, std::uint64_t now) {
    if (!detail::compatible(peerMin, peerMax) || hostEpoch == 0U || cpEpoch == 0U) return false;
    std::array<std::uint8_t, 32> derived{};
    if (!deriveSessionKey(domain, root, hostNonce, cpNonce, hostEpoch, cpEpoch, sup.session_id, derived))
        return false;
    sup.domain = domain;
    sup.host_boot_epoch = hostEpoch;
    sup.cp_boot_epoch = cpEpoch;
    std::ranges::copy(derived, std::begin(sup.session_key));
    crypto::zeroize(derived);
    sup.session_authenticated = true;
    sup.last_rx_seq = 0U;
    detail::online(sup, peerMax, peerCaps, now);
    return true;
}

/** Unauthenticated handshake (development links): ABI and capabilities only. */
constexpr bool negotiate(haus_cp_supervisor_t &sup, std::uint8_t peerMin, std::uint8_t peerMax,
                         std::uint32_t peerCaps, std::uint64_t now) {
    if (!detail::compatible(peerMin, peerMax)) return false;
    detail::online(sup, peerMax, peerCaps, now);
    return true;
}

constexpr bool accept(haus_cp_supervisor_t &sup, const haus_hbus_frame_t &f, std::uint64_t now) {
    if (sup.state != HAUS_CP_STATE_ONLINE) return false;
    if (sup.session_authenticated && !f.authenticated) return false;
    if (f.abi_version != sup.negotiated_abi || f.session_id != sup.session_id) return false;
    if (f.seq <= sup.last_rx_seq) return false;
    sup.last_rx_seq = f.seq;
    if (f.msg_type == HAUS_HBUS_MSG_HEARTBEAT || f.msg_type == HAUS_HBUS_MSG_HEALTH) {
        sup.last_heartbeat_mono_ms = now;
        sup.consecutive_resets = 0U;
    }
    return true;
}

constexpr void onReboot(haus_cp_supervisor_t &sup, bool hostRebooted, std::uint32_t nextSessionId) {
    crypto::zeroize(std::span<std::uint8_t>{sup.session_key});
    sup.session_authenticated = false;
    sup.signed_ota_armed = false;
    sup.last_rx_seq = 0U;
    if (hostRebooted) ++sup.host_boot_epoch;
    else ++sup.cp_boot_epoch;
    sup.session_id = nextSessionId != 0U ? nextSessionId : sup.session_id + 1U;
    sup.state = HAUS_CP_STATE_NEGOTIATING;
}

/** True when the coprocessor missed its heartbeat and is being reset; false otherwise, including
 *  when it has now been reset more than max_resets times without a heartbeat (FAULTED). */
constexpr bool watchdogTick(haus_cp_supervisor_t &sup, std::uint64_t now, std::uint32_t nextSessionId) {
    if (sup.state != HAUS_CP_STATE_ONLINE) return false;
    if (now < sup.last_heartbeat_mono_ms || now - sup.last_heartbeat_mono_ms <= sup.heartbeat_timeout_ms)
        return false;
    if (sup.consecutive_resets < UINT8_MAX) ++sup.consecutive_resets;
    onReboot(sup, false, nextSessionId);
    if (sup.consecutive_resets > sup.max_resets) {
        sup.state = HAUS_CP_STATE_FAULTED;
        return false;
    }
    sup.state = HAUS_CP_STATE_STUCK_RESETTING;
    return true;
}

constexpr bool allowOta(haus_cp_supervisor_t &sup, bool manifestVerified) {
    if (sup.state != HAUS_CP_STATE_ONLINE || !sup.session_authenticated || !sup.signed_ota_armed ||
        !manifestVerified) {
        ++sup.blocked_ota_attempts;
        return false;
    }
    return true;
}

} // namespace haus::hbus
