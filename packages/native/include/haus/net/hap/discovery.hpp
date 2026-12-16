/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * A HAP accessory's _hap._tcp advertisement: its pairing identifier, configuration number,
 * category, and the flags that say whether it is paired and how Pair Setup must start. Cameras
 * and video doorbells are recognised here, before any connection, from the category alone
 * (haus/camera.hpp), so a device without camera support refuses them at the earliest point.
 */

#pragma once

#include "haus/camera.hpp"
#include "haus/net/hap/types.hpp"

#include <cstdint>
#include <optional>
#include <string_view>

namespace haus::hap {

struct Advert {
    Id id;
    std::uint32_t configNumber = 0U; // c#: changes when the accessory database does
    std::uint32_t stateNumber = 0U;  // s#
    std::uint32_t category = 0U;     // ci
    std::uint8_t features = 0U;      // ff
    std::uint8_t status = 0U;        // sf

    constexpr bool paired() const { return (status & 0x01U) == 0U; }
    /** Hardware authentication: Pair Setup then uses Method 1. */
    constexpr bool hardwareAuth() const { return (features & 0x01U) != 0U; }
    constexpr bool camera() const {
        for (const std::uint32_t c : camera::kCategories)
            if (category == c) return true;
        return false;
    }
};

namespace detail {

constexpr std::optional<std::uint32_t> txtNumber(std::string_view t) {
    if (t.empty() || t.size() > 10U) return std::nullopt;
    std::uint64_t v = 0U;
    for (const char c : t) {
        if (c < '0' || c > '9') return std::nullopt;
        v = v * 10U + static_cast<std::uint64_t>(c - '0');
    }
    if (v > UINT32_MAX) return std::nullopt;
    return static_cast<std::uint32_t>(v);
}

/** "XX:XX:XX:XX:XX:XX" with hexadecimal digits, the form HAP gives the device identifier. */
constexpr bool deviceId(std::string_view t) {
    if (t.size() != 17U) return false;
    for (std::size_t i = 0; i < t.size(); ++i) {
        const char c = t[i];
        const bool hex = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
        if (i % 3U == 2U ? c != ':' : !hex) return false;
    }
    return true;
}

} // namespace detail

/**
 * From a TXT lookup (`txt(key)` gives the value or nullopt): nullopt when id, c#, sf or ci is
 * missing or malformed. ff and s# default to 0 and 1.
 */
template <class Lookup> constexpr std::optional<Advert> advert(Lookup &&txt) {
    const std::optional<std::string_view> id = txt("id"), config = txt("c#"), status = txt("sf"), category = txt("ci"),
                                          features = txt("ff"), state = txt("s#");
    if (!id || !config || !status || !category || !detail::deviceId(*id)) return std::nullopt;
    const auto c = detail::txtNumber(*config), sf = detail::txtNumber(*status), ci = detail::txtNumber(*category);
    const auto ff = features ? detail::txtNumber(*features) : std::optional<std::uint32_t>(0U);
    const auto sn = state ? detail::txtNumber(*state) : std::optional<std::uint32_t>(1U);
    if (!c || *c == 0U || !sf || *sf > 0xffU || !ci || !ff || *ff > 0xffU || !sn) return std::nullopt;
    Advert a{};
    a.id = *Id::from(*id);
    a.configNumber = *c;
    a.stateNumber = *sn;
    a.category = *ci;
    a.features = static_cast<std::uint8_t>(*ff);
    a.status = static_cast<std::uint8_t>(*sf);
    return a;
}

} // namespace haus::hap
