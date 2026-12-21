/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * HAP as a controller: the TLV types and methods of pairing, the errors an exchange reports,
 * identities and peers, and the request helper the pairing exchanges share.
 */

#pragma once

#include "haus/net/hap/message.hpp"
#include "haus/wire/tlv8.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <expected>
#include <span>
#include <string_view>

namespace haus::hap {

/** Pairing identifiers: a controller's UUID is 36 bytes, an accessory's "XX:XX:XX:XX:XX:XX" 17. */
inline constexpr std::size_t kIdMax = 64U;

namespace tlv {
inline constexpr std::uint8_t kMethod = 0x00U, kIdentifier = 0x01U, kSalt = 0x02U, kPublicKey = 0x03U,
                              kProof = 0x04U, kEncrypted = 0x05U, kState = 0x06U, kError = 0x07U,
                              kRetryDelay = 0x08U, kSignature = 0x0aU, kPermissions = 0x0bU;
}

enum class Method : std::uint8_t {
    PairSetup = 0,
    PairSetupWithAuth = 1,
    PairVerify = 2,
    AddPairing = 3,
    RemovePairing = 4,
    ListPairings = 5,
};

/** The accessory's kTLVError codes. */
enum class TlvError : std::uint8_t {
    Unknown = 1,
    Authentication = 2,
    Backoff = 3,
    MaxPeers = 4,
    MaxTries = 5,
    Unavailable = 6,
    Busy = 7,
};

enum class Fault : std::uint8_t {
    Transport,      // the connection failed or ended, or the session broke
    Malformed,      // the accessory's answer is not what HAP prescribes
    Http,           // an HTTP status other than the answer's
    Accessory,      // the accessory reported a TLV error
    Authentication, // a proof, tag or signature failed, or another accessory answered
    Crypto,         // the platform's cryptography failed
    Input,          // the caller's code, identifier or buffer is not acceptable
};

struct Error {
    Fault fault = Fault::Transport;
    std::uint8_t tlvError = 0U;    // Fault::Accessory
    std::uint16_t status = 0U;     // Fault::Http
    std::uint32_t retryDelay = 0U; // seconds, with TlvError::Backoff
    std::int32_t hapStatus = 0;    // Fault::Http: the HAP status of a characteristics answer
};

template <class T> using Result = std::expected<T, Error>;

constexpr std::unexpected<Error> fail(Fault f) { return std::unexpected(Error{f, 0U, 0U, 0U}); }

/** A pairing identifier: 1 to 64 bytes of printable ASCII. */
struct Id {
    std::array<char, kIdMax> bytes{};
    std::uint8_t size = 0U;

    constexpr std::string_view view() const { return {bytes.data(), size}; }
    constexpr std::span<const std::uint8_t> raw() const {
        return {reinterpret_cast<const std::uint8_t *>(bytes.data()), size};
    }
    constexpr bool operator==(const Id &other) const { return view() == other.view(); }

    static constexpr std::optional<Id> from(std::string_view s) {
        if (s.empty() || s.size() > kIdMax) return std::nullopt;
        Id id{};
        for (std::size_t i = 0; i < s.size(); ++i) {
            if (s[i] < 0x21 || s[i] > 0x7e) return std::nullopt;
            id.bytes[i] = s[i];
        }
        id.size = static_cast<std::uint8_t>(s.size());
        return id;
    }
};

/** The controller: its pairing identifier and Ed25519 key pair (the seed is the secret). */
struct Identity {
    Id id;
    std::array<std::uint8_t, 32> seed{};
    std::array<std::uint8_t, 32> pub{};
};

/** A paired party: its identifier, long-term Ed25519 key and, in a pairing list, its role. */
struct Peer {
    Id id;
    std::array<std::uint8_t, 32> pub{};
    bool admin = false;
};

/** A setup code as SRP needs it, "XXX-XX-XXX", from that form or eight digits. */
struct SetupCode {
    std::array<char, 11> text{}; // with a terminator for the C ABI

    static constexpr std::optional<SetupCode> from(std::string_view s) {
        std::array<char, 8> digits{};
        std::size_t n = 0U;
        const bool dashed = s.size() == 10U && s[3] == '-' && s[6] == '-';
        if (!dashed && s.size() != 8U) return std::nullopt;
        for (std::size_t i = 0; i < s.size(); ++i) {
            if (dashed && (i == 3U || i == 6U)) continue;
            if (s[i] < '0' || s[i] > '9') return std::nullopt;
            digits[n++] = s[i];
        }
        std::uint32_t val = 0U;
        for (std::size_t i = 0; i < 8U; ++i) val = val * 10U + static_cast<std::uint32_t>(digits[i] - '0');
        const bool banned =
            val == 0U || val == 11111111U || val == 22222222U || val == 33333333U || val == 44444444U ||
            val == 55555555U || val == 66666666U || val == 77777777U || val == 88888888U || val == 99999999U ||
            val == 12345678U || val == 87654321U;
        if (banned) {
            digits.fill('\0');
            return std::nullopt;
        }
        SetupCode c{};
        std::size_t k = 0U;
        for (std::size_t i = 0; i < 8U; ++i) {
            if (i == 3U || i == 5U) c.text[k++] = '-';
            c.text[k++] = digits[i];
        }
        if (!std::is_constant_evaluated()) {
            volatile char *vp = digits.data();
            for (std::size_t i = 0; i < digits.size(); ++i) vp[i] = '\0';
        }
        return c;
    }
};

/** The answer to a pairing request is either its TLV body or the accessory's error. */
constexpr Result<std::span<const std::uint8_t>> pairingAnswer(std::span<const std::uint8_t> body,
                                                              std::uint8_t state) {
    if (!tlv8::valid(body)) return fail(Fault::Malformed);
    if (const auto e = tlv8::byte(body, tlv::kError)) {
        Error err{Fault::Accessory, *e, 0U, 0U};
        std::array<std::uint8_t, 4> delay{};
        if (const auto n = tlv8::read(body, tlv::kRetryDelay, delay); n && *n >= 1U)
            for (std::size_t i = *n; i-- > 0U;) err.retryDelay = (err.retryDelay << 8U) | delay[i];
        return std::unexpected(err);
    }
    if (tlv8::byte(body, tlv::kState) != state) return fail(Fault::Malformed);
    return body;
}

inline constexpr std::string_view kPairingType = "application/pairing+tlv8";

/**
 * POSTs a pairing TLV and reads the answer into `reader`: the response must be 200 and carry
 * `state`. Notifications before it go to `onEvent(body)`, which says whether it could read one;
 * one it could not makes the answer Malformed.
 */
template <ByteStream S, class OnEvent>
Result<std::span<const std::uint8_t>> post(S &s, Reader &reader, std::string_view path, std::string_view host,
                                           std::span<const std::uint8_t> body, std::uint8_t state, OnEvent &&onEvent) {
    std::array<char, 192> head{};
    const std::size_t n = request("POST", path, host, kPairingType, body.size(), head);
    if (n == 0U) return fail(Fault::Input);
    if (!s.sendAll(std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(head.data()), n)) ||
        !s.sendAll(body))
        return fail(Fault::Transport);
    for (;;) {
        const auto m = reader.next(s);
        if (!m) return fail(m.error() == ReadFault::Stream ? Fault::Transport : Fault::Malformed);
        if (m->kind == MessageKind::Event) {
            if (!onEvent(m->body)) return fail(Fault::Malformed);
            continue;
        }
        if (m->status == 200U) return pairingAnswer(m->body, state);
        // Some accessories send their TLV error with a 4xx status (470 for a non-admin).
        auto answer = pairingAnswer(m->body, state);
        Error err{Fault::Http, 0U, m->status, 0U};
        if (!answer && answer.error().fault == Fault::Accessory) {
            err = answer.error();
            err.status = m->status;
        }
        return std::unexpected(err);
    }
}

} // namespace haus::hap
