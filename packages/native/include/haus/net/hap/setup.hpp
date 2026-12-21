/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Pair Setup as a controller (HAP, M1 to M6): SRP-6a with the accessory's setup code, then the
 * exchange of long-term Ed25519 keys under the SRP session key. The accessory's identifier and
 * key come back as a Peer once its signature verifies.
 */

#pragma once

#include "haus/crypto/pairing.h"
#include "haus/crypto/secure.hpp"
#include "haus/net/hap/types.hpp"

#include <array>
#include <cstdint>
#include <span>
#include <string_view>

namespace haus::hap {

/** Buffers for one pairing exchange: the request TLV and the answer. */
struct PairingWork {
    std::array<std::uint8_t, 1024> request{};
    std::array<std::uint8_t, 2048> answer{}; // an accessory with an authentication chip sends its certificate in M4
};

struct SetupOptions {
    std::string_view host;     // the Host header
    bool withAuth = false;     // Method 1 for accessories that advertise hardware authentication
    std::optional<Id> expect;  // the identifier discovery advertised, when known
};

namespace detail {

inline std::array<std::uint8_t, 12> labelNonce(std::string_view label) {
    std::array<std::uint8_t, 12> n{};
    for (std::size_t i = 0; i < 8U && i < label.size(); ++i) n[4U + i] = static_cast<std::uint8_t>(label[i]);
    return n;
}

inline bool derive(std::span<const std::uint8_t> ikm, std::string_view salt, std::string_view info,
                   std::span<std::uint8_t> out) {
    return haus_hap_hkdf_sha512(reinterpret_cast<const std::uint8_t *>(salt.data()), salt.size(), ikm.data(),
                                ikm.size(), reinterpret_cast<const std::uint8_t *>(info.data()), info.size(),
                                out.data(), out.size());
}

/** X || id || key, the message HAP signs in M5, M6 and Pair Verify. */
struct Signed {
    std::array<std::uint8_t, 32 + kIdMax + 32> bytes{};
    std::size_t size = 0U;

    Signed(std::span<const std::uint8_t> a, const Id &id, std::span<const std::uint8_t> b) {
        for (const std::uint8_t v : a) bytes[size++] = v;
        for (const std::uint8_t v : id.raw()) bytes[size++] = v;
        for (const std::uint8_t v : b) bytes[size++] = v;
    }
    std::span<const std::uint8_t> view() const { return {bytes.data(), size}; }
};

/** An identifier from a TLV item: 1 to 64 printable bytes. */
inline std::optional<Id> readId(std::span<const std::uint8_t> tlvs) {
    std::array<std::uint8_t, kIdMax> raw{};
    const auto n = tlv8::read(tlvs, tlv::kIdentifier, raw);
    if (!n) return std::nullopt;
    return Id::from(std::string_view(reinterpret_cast<const char *>(raw.data()), *n));
}

} // namespace detail

/** M1 to M6 on a fresh connection to an unpaired accessory. */
template <ByteStream S>
Result<Peer> pairSetup(S &s, const Identity &me, const SetupCode &code, const SetupOptions &opt, PairingWork &w) {
    const auto none = [](std::span<const std::uint8_t>) { return false; }; // no notifications before a session
    Reader reader(w.answer);
    tlv8::Writer m1(w.request);
    m1.byte(tlv::kState, 1U).byte(tlv::kMethod, static_cast<std::uint8_t>(opt.withAuth ? Method::PairSetupWithAuth
                                                                                       : Method::PairSetup));
    const auto m2 = post(s, reader, "/pair-setup", opt.host, std::span(w.request.data(), m1.size()), 2U, none);
    if (!m2) return std::unexpected(m2.error());

    std::array<std::uint8_t, 16> salt{};
    std::array<std::uint8_t, HAUS_HAP_SRP_BYTES> serverPub{};
    const auto saltLen = tlv8::read(*m2, tlv::kSalt, salt);
    // B is a 384-byte number; an accessory that drops its leading zero bytes is read padded.
    const auto pubLen = tlv8::read(*m2, tlv::kPublicKey, serverPub);
    if (saltLen != 16U || !pubLen || *pubLen == 0U) return fail(Fault::Malformed);
    if (*pubLen < serverPub.size()) {
        const std::size_t shift = serverPub.size() - *pubLen;
        for (std::size_t i = *pubLen; i-- > 0U;) serverPub[shift + i] = serverPub[i];
        for (std::size_t i = 0; i < shift; ++i) serverPub[i] = 0U;
    }

    haus_hap_srp_client_t srp{};
    struct Wipe {
        haus_hap_srp_client_t &srp;
        ~Wipe() { crypto::zeroize(srp); }
    } wipe{srp};
    if (!haus_hap_srp_client_step(code.text.data(), salt.data(), serverPub.data(), &srp))
        return fail(Fault::Authentication); // B outside (0, N)

    tlv8::Writer m3(w.request);
    m3.byte(tlv::kState, 3U).add(tlv::kPublicKey, srp.client_pub).add(tlv::kProof, srp.client_proof);
    const auto m4 = post(s, reader, "/pair-setup", opt.host, std::span(w.request.data(), m3.size()), 4U, none);
    if (!m4) return std::unexpected(m4.error());
    std::array<std::uint8_t, HAUS_HAP_SHA512_BYTES> serverProof{};
    if (tlv8::read(*m4, tlv::kProof, serverProof) != serverProof.size() ||
        !crypto::equal(serverProof, srp.expected_server_proof))
        return fail(Fault::Authentication);

    std::array<std::uint8_t, 32> key{}, x{};
    struct Wipe2 {
        std::array<std::uint8_t, 32> &a, &b;
        ~Wipe2() {
            crypto::zeroize(a);
            crypto::zeroize(b);
        }
    } wipe2{key, x};
    const std::span<const std::uint8_t> k(srp.session_key);
    if (!detail::derive(k, "Pair-Setup-Encrypt-Salt", "Pair-Setup-Encrypt-Info", key) ||
        !detail::derive(k, "Pair-Setup-Controller-Sign-Salt", "Pair-Setup-Controller-Sign-Info", x))
        return fail(Fault::Crypto);
    std::array<std::uint8_t, 64> sig{};
    detail::Signed mine(x, me.id, me.pub);
    struct WipeMine {
        std::array<std::uint8_t, sizeof(mine.bytes)> &b;
        ~WipeMine() { crypto::zeroize(b); }
    } wipeMine{mine.bytes};
    if (!haus_hap_ed25519_sign(me.seed.data(), mine.view().data(), mine.size, sig.data())) return fail(Fault::Crypto);

    // The sub-TLV is sealed in place, then wrapped.
    std::array<std::uint8_t, 2U + kIdMax + 2U + 32U + 2U + 64U + 16U> sealed{};
    tlv8::Writer sub(sealed);
    sub.add(tlv::kIdentifier, me.id.raw()).add(tlv::kPublicKey, me.pub).add(tlv::kSignature, sig);
    const std::size_t subLen = sub.size();
    const auto n5 = detail::labelNonce("PS-Msg05");
    if (subLen == 0U || !haus_hap_aead_encrypt(key.data(), n5.data(), nullptr, 0U, sealed.data(), subLen,
                                               sealed.data(), sealed.data() + subLen))
        return fail(Fault::Crypto);
    tlv8::Writer m5(w.request);
    m5.byte(tlv::kState, 5U).add(tlv::kEncrypted, std::span(sealed.data(), subLen + 16U));
    const auto m6 = post(s, reader, "/pair-setup", opt.host, std::span(w.request.data(), m5.size()), 6U, none);
    if (!m6) return std::unexpected(m6.error());

    std::array<std::uint8_t, 256> enc{}, plain{}; // identifier, key and signature, sealed
    const auto encLen = tlv8::read(*m6, tlv::kEncrypted, enc);
    const auto n6 = detail::labelNonce("PS-Msg06");
    if (!encLen || *encLen < 16U) return fail(Fault::Malformed);
    const std::size_t ptLen = *encLen - 16U;
    if (!haus_hap_aead_decrypt(key.data(), n6.data(), nullptr, 0U, enc.data(), ptLen, enc.data() + ptLen,
                               plain.data()))
        return fail(Fault::Authentication);
    const std::span<const std::uint8_t> info(plain.data(), ptLen);
    Peer peer{};
    std::array<std::uint8_t, 64> theirSig{};
    const auto id = detail::readId(info);
    if (!id || tlv8::read(info, tlv::kPublicKey, peer.pub) != 32U ||
        tlv8::read(info, tlv::kSignature, theirSig) != 64U)
        return fail(Fault::Malformed);
    peer.id = *id;
    if (!detail::derive(k, "Pair-Setup-Accessory-Sign-Salt", "Pair-Setup-Accessory-Sign-Info", x))
        return fail(Fault::Crypto);
    const detail::Signed theirs(x, peer.id, peer.pub);
    if (!haus_hap_ed25519_verify(peer.pub.data(), theirs.view().data(), theirs.size, theirSig.data()))
        return fail(Fault::Authentication);
    if (opt.expect && !(*opt.expect == peer.id)) return fail(Fault::Authentication);
    return peer;
}

} // namespace haus::hap
