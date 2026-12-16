/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * What a controller keeps of HAP: its identity (identifier and Ed25519 seed) and each paired
 * accessory (identifier and long-term key). Records are TLV8 with a kind and a version, so they
 * are the same bytes on every target and a record of another kind, version or shape is refused.
 * The caller stores them in authenticated storage (haus/storage/snapshot.h).
 */

#pragma once

#include "haus/net/hap/types.hpp"
#include "haus/wire/tlv8.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>

namespace haus::hap::record {

inline constexpr std::uint8_t kVersion = 1U;
inline constexpr std::uint8_t kIdentity = 1U, kAccessory = 2U;

namespace item {
inline constexpr std::uint8_t kKind = 0x00U, kVersion = 0x01U, kId = 0x02U, kSeed = 0x03U, kKey = 0x04U,
                              kAdmin = 0x05U;
}

/** The largest record: kind, version, a 64-byte id, a seed and a key. */
inline constexpr std::size_t kMax = 3U + 3U + 2U + kIdMax + 2U + 32U + 2U + 32U;

namespace detail {

/** Only the expected item types, each once. */
constexpr bool only(std::span<const std::uint8_t> rec, std::initializer_list<std::uint8_t> types) {
    if (!tlv8::valid(rec)) return false;
    std::array<bool, 256> seen{};
    for (std::size_t pos = 0; pos < rec.size(); pos += 2U + rec[pos + 1U]) {
        bool known = false;
        for (const std::uint8_t t : types) known = known || t == rec[pos];
        if (!known || seen[rec[pos]]) return false;
        seen[rec[pos]] = true;
    }
    return true;
}

constexpr bool head(std::span<const std::uint8_t> rec, std::uint8_t kind) {
    return tlv8::byte(rec, item::kKind) == kind && tlv8::byte(rec, item::kVersion) == kVersion;
}

constexpr std::optional<Id> id(std::span<const std::uint8_t> rec) {
    std::array<std::uint8_t, kIdMax> raw{};
    const auto n = tlv8::read(rec, item::kId, raw);
    if (!n) return std::nullopt;
    std::array<char, kIdMax> text{};
    for (std::size_t i = 0; i < *n; ++i) text[i] = static_cast<char>(raw[i]);
    return Id::from(std::string_view(text.data(), *n));
}

} // namespace detail

constexpr std::size_t encode(const Identity &me, std::span<std::uint8_t> out) {
    tlv8::Writer w(out);
    w.byte(item::kKind, kIdentity).byte(item::kVersion, kVersion).add(item::kId, me.id.raw());
    w.add(item::kSeed, me.seed).add(item::kKey, me.pub);
    return w.size();
}

constexpr std::size_t encode(const Peer &peer, std::span<std::uint8_t> out) {
    tlv8::Writer w(out);
    w.byte(item::kKind, kAccessory).byte(item::kVersion, kVersion).add(item::kId, peer.id.raw());
    w.add(item::kKey, peer.pub).byte(item::kAdmin, peer.admin ? 1U : 0U);
    return w.size();
}

/** An identity record; its public key must be the seed's, which the caller checks (it needs the curve). */
constexpr std::optional<Identity> identity(std::span<const std::uint8_t> rec) {
    if (!detail::only(rec, {item::kKind, item::kVersion, item::kId, item::kSeed, item::kKey}) ||
        !detail::head(rec, kIdentity))
        return std::nullopt;
    Identity me{};
    const auto id = detail::id(rec);
    if (!id || tlv8::read(rec, item::kSeed, me.seed) != 32U || tlv8::read(rec, item::kKey, me.pub) != 32U)
        return std::nullopt;
    me.id = *id;
    return me;
}

constexpr std::optional<Peer> accessory(std::span<const std::uint8_t> rec) {
    if (!detail::only(rec, {item::kKind, item::kVersion, item::kId, item::kKey, item::kAdmin}) ||
        !detail::head(rec, kAccessory))
        return std::nullopt;
    Peer peer{};
    const auto id = detail::id(rec);
    const auto admin = tlv8::byte(rec, item::kAdmin);
    if (!id || tlv8::read(rec, item::kKey, peer.pub) != 32U || !admin || *admin > 1U) return std::nullopt;
    peer.id = *id;
    peer.admin = *admin == 1U;
    return peer;
}

} // namespace haus::hap::record
