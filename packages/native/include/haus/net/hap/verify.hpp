/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Pair Verify as a controller (HAP, M1 to M4): an X25519 exchange both sides sign with their
 * long-term keys, ending in the session keys. Then, over the session, an admin's management
 * of the accessory's pairings: add, remove and list.
 */

#pragma once

#include "haus/net/hap/session.hpp"
#include "haus/net/hap/setup.hpp"

#include <array>
#include <cstdint>
#include <span>
#include <string_view>

namespace haus::hap {

/** M1 to M4 on a fresh connection to an accessory paired with `me` as `peer`. */
template <ByteStream S>
Result<Keys> pairVerify(S &s, const Identity &me, const Peer &peer, std::string_view host, PairingWork &w) {
    const auto none = [](std::span<const std::uint8_t>) { return false; }; // no notifications before a session
    std::array<std::uint8_t, 32> secret{}, pub{}, shared{}, key{};
    struct Wipe {
        std::array<std::uint8_t, 32> &a, &b, &c;
        ~Wipe() {
            crypto::zeroize(a);
            crypto::zeroize(b);
            crypto::zeroize(c);
        }
    } wipe{secret, shared, key};
    if (!haus_hap_x25519_keygen(secret.data(), pub.data())) return fail(Fault::Crypto);
    Reader reader(w.answer);
    tlv8::Writer m1(w.request);
    m1.byte(tlv::kState, 1U).add(tlv::kPublicKey, pub);
    const auto m2 = post(s, reader, "/pair-verify", host, std::span(w.request.data(), m1.size()), 2U, none);
    if (!m2) return std::unexpected(m2.error());

    std::array<std::uint8_t, 32> theirPub{};
    std::array<std::uint8_t, 2U + kIdMax + 2U + 64U + 16U> enc{}, plain{};
    const auto encLen = tlv8::read(*m2, tlv::kEncrypted, enc);
    if (tlv8::read(*m2, tlv::kPublicKey, theirPub) != 32U || !encLen || *encLen < 16U) return fail(Fault::Malformed);
    if (!haus_hap_x25519_shared(secret.data(), theirPub.data(), shared.data())) return fail(Fault::Authentication);
    if (!detail::derive(shared, "Pair-Verify-Encrypt-Salt", "Pair-Verify-Encrypt-Info", key))
        return fail(Fault::Crypto);
    const std::size_t ptLen = *encLen - 16U;
    const auto n2 = detail::labelNonce("PV-Msg02");
    if (!haus_hap_aead_decrypt(key.data(), n2.data(), nullptr, 0U, enc.data(), ptLen, enc.data() + ptLen,
                               plain.data()))
        return fail(Fault::Authentication);
    const std::span<const std::uint8_t> info(plain.data(), ptLen);
    std::array<std::uint8_t, 64> sig{};
    const auto id = detail::readId(info);
    if (!id || tlv8::read(info, tlv::kSignature, sig) != 64U) return fail(Fault::Malformed);
    const detail::Signed theirs(theirPub, *id, pub);
    if (!(*id == peer.id) ||
        !haus_hap_ed25519_verify(peer.pub.data(), theirs.view().data(), theirs.size, sig.data()))
        return fail(Fault::Authentication);

    const detail::Signed mine(pub, me.id, theirPub);
    if (!haus_hap_ed25519_sign(me.seed.data(), mine.view().data(), mine.size, sig.data())) return fail(Fault::Crypto);
    tlv8::Writer sub(enc);
    sub.add(tlv::kIdentifier, me.id.raw()).add(tlv::kSignature, sig);
    const std::size_t subLen = sub.size();
    const auto n3 = detail::labelNonce("PV-Msg03");
    if (subLen == 0U ||
        !haus_hap_aead_encrypt(key.data(), n3.data(), nullptr, 0U, enc.data(), subLen, enc.data(), enc.data() + subLen))
        return fail(Fault::Crypto);
    tlv8::Writer m3(w.request);
    m3.byte(tlv::kState, 3U).add(tlv::kEncrypted, std::span(enc.data(), subLen + 16U));
    const auto m4 = post(s, reader, "/pair-verify", host, std::span(w.request.data(), m3.size()), 4U, none);
    if (!m4) return std::unexpected(m4.error());
    if (reader.pending() != 0U) return fail(Fault::Malformed); // nothing may follow M4 in the clear

    Keys keys{};
    if (!detail::derive(shared, "Control-Salt", "Control-Write-Encryption-Key", keys.write) ||
        !detail::derive(shared, "Control-Salt", "Control-Read-Encryption-Key", keys.read)) {
        crypto::zeroize(keys);
        return fail(Fault::Crypto);
    }
    return keys;
}

/** Adds a pairing (an admin's request). */
template <ByteStream S, class OnEvent>
Result<void> addPairing(S &session, Reader &reader, const Peer &peer, std::string_view host,
                        std::span<std::uint8_t> request, OnEvent &&onEvent) {
    tlv8::Writer w(request);
    w.byte(tlv::kState, 1U)
        .byte(tlv::kMethod, static_cast<std::uint8_t>(Method::AddPairing))
        .add(tlv::kIdentifier, peer.id.raw())
        .add(tlv::kPublicKey, peer.pub)
        .byte(tlv::kPermissions, peer.admin ? 1U : 0U);
    if (!w.ok()) return fail(Fault::Input);
    const auto r = post(session, reader, "/pairings", host, request.first(w.size()), 2U, onEvent);
    if (!r) return std::unexpected(r.error());
    return {};
}

/** Removes a pairing; removing the controller's own ends its access. */
template <ByteStream S, class OnEvent>
Result<void> removePairing(S &session, Reader &reader, const Id &id, std::string_view host,
                           std::span<std::uint8_t> request, OnEvent &&onEvent) {
    tlv8::Writer w(request);
    w.byte(tlv::kState, 1U)
        .byte(tlv::kMethod, static_cast<std::uint8_t>(Method::RemovePairing))
        .add(tlv::kIdentifier, id.raw());
    if (!w.ok()) return fail(Fault::Input);
    const auto r = post(session, reader, "/pairings", host, request.first(w.size()), 2U, onEvent);
    if (!r) return std::unexpected(r.error());
    return {};
}

/**
 * Lists the accessory's pairings, each to `onPeer(peer)`; the count, or Fault::Malformed for an
 * entry without an identifier, key or permission (those before it were delivered).
 */
template <ByteStream S, class OnPeer, class OnEvent>
Result<std::size_t> listPairings(S &session, Reader &reader, std::string_view host, std::span<std::uint8_t> request,
                                 OnPeer &&onPeer, OnEvent &&onEvent) {
    tlv8::Writer w(request);
    w.byte(tlv::kState, 1U).byte(tlv::kMethod, static_cast<std::uint8_t>(Method::ListPairings));
    if (!w.ok()) return fail(Fault::Input);
    const auto r = post(session, reader, "/pairings", host, request.first(w.size()), 2U, onEvent);
    if (!r) return std::unexpected(r.error());
    tlv8::Entries entries(*r);
    std::span<const std::uint8_t> entry;
    std::size_t n = 0U;
    bool first = true;
    while (entries.next(entry)) {
        // The state item opens the first entry; the others carry only the pairing.
        Peer p{};
        const auto id = detail::readId(entry);
        const auto perm = tlv8::byte(entry, tlv::kPermissions);
        if (!id || tlv8::read(entry, tlv::kPublicKey, p.pub) != 32U || !perm || *perm > 1U) {
            const bool stateOnly = !tlv8::has(entry, tlv::kIdentifier) && !tlv8::has(entry, tlv::kPublicKey) &&
                                   !tlv8::has(entry, tlv::kPermissions);
            if (first && stateOnly) {
                first = false;
                continue; // an empty list: the state alone
            }
            return fail(Fault::Malformed);
        }
        first = false;
        p.id = *id;
        p.admin = *perm == 1U;
        onPeer(static_cast<const Peer &>(p));
        ++n;
    }
    return n;
}

} // namespace haus::hap
