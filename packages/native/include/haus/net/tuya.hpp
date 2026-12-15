/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Tuya LAN 3.3 and 3.4 frames, generic over the AES-128-ECB cipher so the framing is proven at
 * compile time with a stand-in; the C ABI (haus/net/tuya.h) passes the platform's AES. A frame
 * is 0x000055AA, sequence, command, the length of what follows, a return code (device frames
 * only), the payload, a CRC-32 (3.3) or HMAC-SHA256 (3.4) of everything before it, and
 * 0x0000AA55. The payload is PKCS#7-padded ciphertext, after a clear "3.3" header for 3.3
 * control commands; 3.4 puts its version header inside the ciphertext. No embedded sizes: callers
 * bring the buffers.
 */

#pragma once

#include "haus/crypto/secure.hpp"
#include "haus/crypto/sha256.hpp"
#include "haus/wire/text.hpp"

#include <concepts>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string_view>

namespace haus::tuya {

using Bytes = std::span<const std::uint8_t>;
using Key = std::span<const std::uint8_t, 16>;

enum class Version : std::uint8_t { k33 = 33, k34 = 34 };

inline constexpr std::uint32_t kControl = 0x07U, kDpQuery = 0x0aU, kControlNew = 0x0dU, kDpQueryNew = 0x10U;
inline constexpr std::uint32_t kPrefix = 0x000055AAU, kSuffix = 0x0000AA55U;
/** A version header: "3.3" or "3.4" and twelve zero bytes. */
inline constexpr std::size_t kHeader = 15U;

/** AES-128-ECB over whole blocks, `in` and `out` the same size and possibly the same bytes. */
template <class C>
concept Cipher = requires(C &cipher, Key key, Bytes in, std::span<std::uint8_t> out) {
    { cipher(true, key, in, out) } -> std::convertible_to<bool>;
};

namespace detail {

constexpr void be32(std::span<std::uint8_t> out, std::uint32_t v) {
    for (std::size_t i = 0; i < 4U; ++i) out[i] = static_cast<std::uint8_t>(v >> (24U - 8U * i));
}

constexpr std::uint32_t be32(Bytes in) {
    return (std::uint32_t{in[0]} << 24U) | (std::uint32_t{in[1]} << 16U) | (std::uint32_t{in[2]} << 8U) |
           std::uint32_t{in[3]};
}

constexpr void header(std::span<std::uint8_t> out, Version v) {
    for (std::size_t i = 0; i < kHeader; ++i) out[i] = 0U;
    out[0] = '3';
    out[1] = '.';
    out[2] = v == Version::k34 ? '4' : '3';
}

constexpr std::size_t check(Version v) { return v == Version::k34 ? 32U : 4U; }

} // namespace detail

constexpr std::uint32_t crc32(Bytes data) {
    std::uint32_t c = 0xFFFFFFFFU;
    for (const std::uint8_t b : data) {
        c ^= b;
        for (int i = 0; i < 8; ++i) c = (c & 1U) != 0U ? 0xEDB88320U ^ (c >> 1U) : c >> 1U;
    }
    return ~c;
}

/** The length of the frame that starts with `got`, once its 16-byte header is in; 0 before. */
constexpr std::uint64_t expected(Bytes got) {
    return got.size() < 16U ? 0U : 16U + std::uint64_t{detail::be32(got.subspan(12U, 4U))};
}

/** Whether a frame of `cmd` carries the clear version header before its ciphertext (3.3 control). */
constexpr bool clearHeader(Version v, std::uint32_t cmd) {
    return v == Version::k33 && (cmd == kControl || cmd == kControlNew);
}

/** The length of the frame `encode` writes for a payload of `size` bytes. */
constexpr std::size_t frameSize(Version v, std::uint32_t cmd, std::size_t size) {
    const std::size_t plain = (v == Version::k34 ? kHeader : 0U) + size;
    return 16U + (clearHeader(v, cmd) ? kHeader : 0U) + plain + 16U - plain % 16U + detail::check(v) + 4U;
}

/**
 * Writes the frame of `payload` into `out` and returns its length, or 0 when it does not fit or
 * the cipher fails. The plaintext is laid out in `out` and encrypted there, so no copy is left.
 */
template <Cipher C>
constexpr std::size_t encode(Version v, std::uint32_t seq, std::uint32_t cmd, Bytes payload, Key key,
                             std::span<std::uint8_t> out, C &&cipher) {
    if (payload.size() > out.size() || frameSize(v, cmd, payload.size()) > out.size()) return 0U;
    const std::size_t total = frameSize(v, cmd, payload.size());
    detail::be32(out.subspan(0U, 4U), kPrefix);
    detail::be32(out.subspan(4U, 4U), seq);
    detail::be32(out.subspan(8U, 4U), cmd);
    detail::be32(out.subspan(12U, 4U), static_cast<std::uint32_t>(total - 16U));
    std::size_t at = 16U;
    if (clearHeader(v, cmd)) {
        detail::header(out.subspan(at), v);
        at += kHeader;
    }
    const std::size_t body = at;
    if (v == Version::k34) {
        detail::header(out.subspan(at), v);
        at += kHeader;
    }
    for (const std::uint8_t b : payload) out[at++] = b;
    const auto pad = static_cast<std::uint8_t>(16U - (at - body) % 16U);
    for (std::size_t i = 0; i < pad; ++i) out[at++] = pad;
    const auto sealed = out.subspan(body, at - body);
    if (!cipher(true, key, sealed, sealed)) {
        crypto::zeroize(out.first(total));
        return 0U;
    }
    if (v == Version::k34) {
        crypto::hmac(key, out.first(at), out.subspan(at).first<crypto::kDigestBytes>());
        at += crypto::kDigestBytes;
    } else {
        detail::be32(out.subspan(at, 4U), crc32(out.first(at)));
        at += 4U;
    }
    detail::be32(out.subspan(at, 4U), kSuffix);
    return at + 4U;
}

struct Opened {
    std::uint32_t retcode = 0U;
    /** Whether the frame carried ciphertext; without it the payload is empty. */
    bool sealed = false;
    /** The payload in the caller's scratch: no padding, no version header. */
    Bytes payload;
};

/**
 * Checks a device frame (markers, length, CRC-32 or HMAC, the HMAC before any decryption) and
 * opens its payload into `scratch`, which must hold the ciphertext. Padding must be well formed;
 * a leading version header is dropped.
 */
template <Cipher C>
constexpr std::optional<Opened> open(Version v, Bytes frame, Key key, std::span<std::uint8_t> scratch, C &&cipher) {
    const std::size_t tail = detail::check(v);
    if (frame.size() < 20U + tail + 4U) return std::nullopt;
    if (detail::be32(frame.first(4U)) != kPrefix || detail::be32(frame.last(4U)) != kSuffix) return std::nullopt;
    if (16U + std::uint64_t{detail::be32(frame.subspan(12U, 4U))} != frame.size()) return std::nullopt;
    const std::size_t at = frame.size() - 4U - tail;
    if (v == Version::k34) {
        const crypto::Digest mac = crypto::hmac(key, frame.first(at));
        if (!crypto::equal(mac, frame.subspan(at, crypto::kDigestBytes))) return std::nullopt;
    } else if (crc32(frame.first(at)) != detail::be32(frame.subspan(at, 4U))) {
        return std::nullopt;
    }
    Opened opened;
    opened.retcode = detail::be32(frame.subspan(16U, 4U));
    Bytes sealed = frame.subspan(20U, at - 20U);
    if (v == Version::k33 && sealed.size() >= kHeader && sealed[0] == '3' && sealed[1] == '.' && sealed[2] == '3')
        sealed = sealed.subspan(kHeader);
    if (sealed.empty()) return opened;
    if (sealed.size() % 16U != 0U || sealed.size() > scratch.size()) return std::nullopt;
    const auto plain = scratch.first(sealed.size());
    if (!cipher(false, key, sealed, plain)) return std::nullopt;
    const std::uint8_t pad = plain[plain.size() - 1U];
    if (pad == 0U || pad > 16U) return std::nullopt;
    for (std::size_t i = 0; i < pad; ++i)
        if (plain[plain.size() - 1U - i] != pad) return std::nullopt;
    Bytes payload = Bytes{plain}.first(plain.size() - pad);
    if (payload.size() >= kHeader && payload[0] == '3' && payload[1] == '.' && (payload[2] == '3' || payload[2] == '4'))
        payload = payload.subspan(kHeader);
    opened.sealed = true;
    opened.payload = payload;
    return opened;
}

/**
 * The control body: 3.4 wraps the data points, 3.3 names the device, whose id must then be plain
 * (wire::plain). `dps` is a JSON object, inserted as it is. 0 when refused or it does not fit.
 */
constexpr std::size_t controlBody(std::span<char> out, Version v, std::string_view id, std::string_view dps) {
    wire::Text w{out};
    if (v == Version::k34) {
        w.text(R"({"protocol":5,"t":1,"data":{"dps":)");
        w.text(dps);
        w.text("}}");
        return w.finish();
    }
    if (!wire::plain(id)) {
        (void)w.finish();
        return 0U;
    }
    w.text(R"({"devId":")");
    w.text(id);
    w.text(R"(","uid":")");
    w.text(id);
    w.text(R"(","t":"1","dps":)");
    w.text(dps);
    w.put('}');
    return w.finish();
}

/** The data point query body; the id must be plain. 0 when refused or it does not fit. */
constexpr std::size_t queryBody(std::span<char> out, std::string_view id) {
    wire::Text w{out};
    if (!wire::plain(id)) {
        (void)w.finish();
        return 0U;
    }
    w.text(R"({"gwId":")");
    w.text(id);
    w.text(R"(","devId":")");
    w.text(id);
    w.text(R"(","uid":")");
    w.text(id);
    w.text(R"(","t":"1"})");
    return w.finish();
}

} // namespace haus::tuya
