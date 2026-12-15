/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Camera workload classifier of the native core: constexpr over string views, heap-free. The
 * C ABI (haus/camera.h) maps null strings to absent values. Classification reads protocol facts
 * only, so a device cannot pass by renaming itself.
 */

#pragma once

#include "haus/camera.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string_view>

namespace haus::camera {

inline constexpr std::array<std::uint32_t, HAUS_CAMERA_MATTER_DT_COUNT> kDeviceTypes = HAUS_CAMERA_MATTER_DT_LIST;
inline constexpr std::array<std::uint32_t, HAUS_CAMERA_MATTER_CLUSTER_COUNT> kClusters =
    HAUS_CAMERA_MATTER_CLUSTER_LIST;
inline constexpr std::array<std::uint32_t, HAUS_CAMERA_HOMEKIT_CATEGORY_COUNT> kCategories =
    HAUS_CAMERA_HOMEKIT_CATEGORY_LIST;
inline constexpr std::array<std::uint32_t, HAUS_CAMERA_HAP_SERVICE_COUNT> kServices = HAUS_CAMERA_HAP_SERVICE_LIST;
inline constexpr std::array<std::string_view, HAUS_CAMERA_SERVICE_TYPE_COUNT> kServiceTypes =
    HAUS_CAMERA_SERVICE_TYPE_LIST;
inline constexpr std::array<std::string_view, HAUS_CAMERA_PLATFORM_COUNT> kPlatforms = HAUS_CAMERA_PLATFORM_LIST;

namespace detail {

constexpr bool space(char c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == '\v'; }
constexpr char lower(char c) { return c >= 'A' && c <= 'Z' ? static_cast<char>(c - 'A' + 'a') : c; }

constexpr std::string_view trim(std::string_view s) {
    while (!s.empty() && space(s.front())) s.remove_prefix(1);
    while (!s.empty() && space(s.back())) s.remove_suffix(1);
    return s;
}

/** ASCII case-insensitive equality with a lowercase `want`. */
constexpr bool equalsLower(std::string_view s, std::string_view want) {
    if (s.size() != want.size()) return false;
    for (std::size_t i = 0; i < s.size(); ++i)
        if (lower(s[i]) != want[i]) return false;
    return true;
}

/**
 * Whether `s` ends with lowercase `suffix`, ASCII case-insensitive. Indexes instead of
 * `substr`, whose bounds check calls into libstdc++ even without exceptions, which a unit linked
 * by a C driver cannot resolve.
 */
constexpr bool endsWithLower(std::string_view s, std::string_view suffix) {
    if (s.size() < suffix.size()) return false;
    const std::size_t at = s.size() - suffix.size();
    for (std::size_t i = 0; i < suffix.size(); ++i)
        if (lower(s[at + i]) != suffix[i]) return false;
    return true;
}

template <std::size_t N> constexpr bool contains(const std::array<std::uint32_t, N> &set, std::uint32_t v) {
    for (const std::uint32_t x : set)
        if (x == v) return true;
    return false;
}

/** A C string as a view; nullopt for null. */
constexpr std::optional<std::string_view> text(const char *s) {
    if (s == nullptr) return std::nullopt;
    return std::string_view{s};
}

} // namespace detail

constexpr bool serviceTypeIs(std::string_view type, std::string_view want) {
    std::string_view t = detail::trim(type);
    while (!t.empty() && t.back() == '.') t.remove_suffix(1);
    constexpr std::string_view local = ".local";
    if (detail::endsWithLower(t, local)) t.remove_suffix(local.size());
    return detail::equalsLower(t, want);
}

constexpr bool nameIs(std::string_view name, std::string_view want) {
    return detail::equalsLower(detail::trim(name), want);
}

constexpr std::optional<std::uint32_t> hapServiceCode(std::string_view text) {
    constexpr std::string_view base = "-0000-1000-8000-0026bb765291";
    std::string_view t = detail::trim(text);
    if (t.size() > base.size() && detail::endsWithLower(t, base)) t.remove_suffix(base.size());
    if (t.empty() || t.size() > 8U) return std::nullopt;
    std::uint32_t value = 0U;
    for (const char raw : t) {
        const char c = detail::lower(raw);
        std::uint32_t digit = 0U;
        if (c >= '0' && c <= '9') digit = static_cast<std::uint32_t>(c - '0');
        else if (c >= 'a' && c <= 'f') digit = static_cast<std::uint32_t>(c - 'a' + 10);
        else return std::nullopt;
        value = (value << 4U) | digit;
    }
    return value;
}

namespace detail {

/** A decimal TXT value of 1..10 digits up to UINT32_MAX into `out`; `out` untouched otherwise. */
constexpr bool number(std::string_view text, std::uint32_t &out) {
    const std::string_view t = trim(text);
    if (t.empty() || t.size() > 10U) return false;
    std::uint64_t value = 0U;
    for (const char c : t) {
        if (c < '0' || c > '9') return false;
        value = value * 10U + static_cast<std::uint64_t>(c - '0');
    }
    if (value > UINT32_MAX) return false;
    out = static_cast<std::uint32_t>(value);
    return true;
}

} // namespace detail

constexpr std::optional<std::uint32_t> txtNumber(std::string_view text) {
    std::uint32_t value = 0U;
    if (!detail::number(text, value)) return std::nullopt;
    return value;
}

namespace detail {

template <class T> constexpr std::span<const T> list(const T *items, std::size_t count) {
    return items != nullptr ? std::span<const T>{items, count} : std::span<const T>{};
}

} // namespace detail

constexpr std::uint32_t classify(const haus_camera_evidence_t &ev) {
    std::uint32_t signals = 0U;
    for (const std::uint32_t t : detail::list(ev.matter_device_types, ev.matter_device_type_count))
        if (detail::contains(kDeviceTypes, t)) signals |= HAUS_CAMERA_SIGNAL_MATTER_DEVICE_TYPE;
    for (const std::uint32_t c : detail::list(ev.matter_clusters, ev.matter_cluster_count))
        if (detail::contains(kClusters, c)) signals |= HAUS_CAMERA_SIGNAL_MATTER_CLUSTER;
    if (ev.homekit_category >= 0 && detail::contains(kCategories, static_cast<std::uint32_t>(ev.homekit_category)))
        signals |= HAUS_CAMERA_SIGNAL_HOMEKIT_CATEGORY;
    for (const char *s : detail::list(ev.hap_services, ev.hap_service_count)) {
        if (s == nullptr) continue;
        const std::optional<std::uint32_t> code = hapServiceCode(s);
        if (code && detail::contains(kServices, *code)) signals |= HAUS_CAMERA_SIGNAL_HAP_SERVICE;
    }
    for (const char *s : detail::list(ev.service_types, ev.service_type_count)) {
        if (s == nullptr) continue;
        for (const std::string_view want : kServiceTypes)
            if (serviceTypeIs(s, want)) signals |= HAUS_CAMERA_SIGNAL_SERVICE_TYPE;
    }
    for (const char *s : detail::list(ev.platforms, ev.platform_count)) {
        if (s == nullptr) continue;
        for (const std::string_view want : kPlatforms)
            if (nameIs(s, want)) signals |= HAUS_CAMERA_SIGNAL_PLATFORM;
    }
    return signals;
}

/** An advertisement: service type and Matter `DT` / HAP `ci` TXT values, each possibly absent. */
constexpr std::uint32_t classifyAdvert(const char *serviceType, const char *dt, const char *ci) {
    const std::optional<std::string_view> type = detail::text(serviceType);
    const auto is = [&](std::string_view want) { return type && serviceTypeIs(*type, want); };
    const bool matter = is("_matterc._udp") || is("_matterd._udp") || is("_matter._tcp");
    const bool hap = is("_hap._tcp") || is("_hap._udp");
    std::uint32_t deviceType = 0U;
    const bool hasDeviceType = matter && dt != nullptr && detail::number(dt, deviceType);
    std::uint32_t categoryValue = 0U;
    const bool hasCategory = hap && ci != nullptr && detail::number(ci, categoryValue) && categoryValue <= INT32_MAX;
    const char *const types[] = {serviceType};
    const haus_camera_evidence_t ev{hasDeviceType ? &deviceType : nullptr,
                                    hasDeviceType ? std::size_t{1} : std::size_t{0},
                                    nullptr,
                                    0U,
                                    hasCategory ? static_cast<std::int32_t>(categoryValue) : -1,
                                    nullptr,
                                    0U,
                                    types,
                                    type ? std::size_t{1} : std::size_t{0},
                                    nullptr,
                                    0U};
    return classify(ev);
}

} // namespace haus::camera
