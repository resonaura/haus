/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The accessory database a HAP accessory serves at /accessories, read as it streams: every
 * characteristic with its accessory, service, type, format and permissions goes into a bounded
 * table. Camera services (haus/camera.hpp) are left out and counted, so a bridge's other
 * accessories stay usable and no camera workload starts on the device. Member order within
 * objects is free, as JSON allows.
 */

#pragma once

#include "haus/camera.hpp"
#include "haus/net/hap.h"
#include "haus/wire/json.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string_view>

namespace haus::hap {

enum class Format : std::uint8_t { Unknown, Bool, UInt8, UInt16, UInt32, UInt64, Int, Float, String, Tlv8, Data };

namespace perm {
inline constexpr std::uint8_t kRead = 1U, kWrite = 2U, kNotify = 4U, kHidden = 8U, kTimed = 16U, kAuth = 32U,
                              kWriteResponse = 64U;
}

using Characteristic = haus_hap_characteristic_t;
using Census = haus_hap_census_t;

namespace detail {

/** A JSON number that is an integer of 1 to 2^64 − 1. */
constexpr std::optional<std::uint64_t> positive(std::string_view t) {
    if (t.empty() || t.size() > 20U || t[0] == '0') return std::nullopt;
    std::uint64_t v = 0U;
    for (const char c : t) {
        if (c < '0' || c > '9') return std::nullopt;
        const auto d = static_cast<std::uint64_t>(c - '0');
        if (v > (UINT64_MAX - d) / 10U) return std::nullopt;
        v = v * 10U + d;
    }
    return v;
}

constexpr Format format(std::string_view t) {
    constexpr std::array<std::pair<std::string_view, Format>, 10> kNames{{{"bool", Format::Bool},
                                                                         {"uint8", Format::UInt8},
                                                                         {"uint16", Format::UInt16},
                                                                         {"uint32", Format::UInt32},
                                                                         {"uint64", Format::UInt64},
                                                                         {"int", Format::Int},
                                                                         {"float", Format::Float},
                                                                         {"string", Format::String},
                                                                         {"tlv8", Format::Tlv8},
                                                                         {"data", Format::Data}}};
    for (const auto &[name, f] : kNames)
        if (t == name) return f;
    return Format::Unknown;
}

constexpr std::uint8_t permission(std::string_view t) {
    constexpr std::array<std::pair<std::string_view, std::uint8_t>, 7> kNames{{{"pr", perm::kRead},
                                                                              {"pw", perm::kWrite},
                                                                              {"ev", perm::kNotify},
                                                                              {"hd", perm::kHidden},
                                                                              {"tw", perm::kTimed},
                                                                              {"aa", perm::kAuth},
                                                                              {"wr", perm::kWriteResponse}}};
    for (const auto &[name, p] : kNames)
        if (t == name) return p;
    return 0U;
}

} // namespace detail

/** A json::Visitor over /accessories. */
class Database {
public:
    constexpr explicit Database(std::span<Characteristic> table) : table_(table) {}

    constexpr std::span<const Characteristic> kept() const { return table_.first(size_); }
    constexpr const Census &census() const { return census_; }
    /** The document had the structure HAP prescribes. */
    constexpr bool ok() const { return ok_ && seenRoot_ && seenList_; }

    constexpr void open(std::string_view key, bool object) {
        const Ctx parent = depth_ == 0U ? Ctx::None : stack_[depth_ - 1U];
        Ctx next = Ctx::Skip;
        if (parent == Ctx::None && object) next = Ctx::Root;
        else if (parent == Ctx::Root && key == "accessories" && !object) next = Ctx::Accessories;
        else if (parent == Ctx::Accessories && object) next = Ctx::Accessory;
        else if (parent == Ctx::Accessory && key == "services" && !object) next = Ctx::Services;
        else if (parent == Ctx::Services && object) next = Ctx::Service;
        else if (parent == Ctx::Service && key == "characteristics" && !object) next = Ctx::Chars;
        else if (parent == Ctx::Chars && object) next = Ctx::Char;
        else if (parent == Ctx::Char && key == "perms" && !object) next = Ctx::Perms;
        else if (parent == Ctx::None || parent == Ctx::Accessories || parent == Ctx::Services || parent == Ctx::Chars ||
                 parent == Ctx::Perms)
            ok_ = false; // a scalar list or a wrong shape where HAP has objects
        if (depth_ == stack_.size()) {
            ok_ = false;
            return;
        }
        stack_[depth_++] = next;
        switch (next) {
        case Ctx::Root: seenRoot_ = true; break;
        case Ctx::Accessories: seenList_ = true; break;
        case Ctx::Accessory:
            ++census_.accessories;
            acc_ = Scope{};
            acc_.first = size_;
            break;
        case Ctx::Service:
            ++census_.services;
            svc_ = Scope{};
            svc_.first = size_;
            break;
        case Ctx::Char:
            ++census_.characteristics;
            cur_ = Characteristic{};
            haveIid_ = haveType_ = havePerms_ = haveFormat_ = false;
            break;
        default: break;
        }
    }

    constexpr void close(bool) {
        if (depth_ == 0U) return;
        const Ctx ctx = stack_[--depth_];
        if (ctx == Ctx::Char) endCharacteristic();
        else if (ctx == Ctx::Service) endService();
        else if (ctx == Ctx::Accessory) endAccessory();
    }

    constexpr void scalar(std::string_view key, json::Scalar kind, std::string_view text, bool cut) {
        const Ctx ctx = depth_ == 0U ? Ctx::None : stack_[depth_ - 1U];
        const bool number = kind == json::Scalar::Number, string = kind == json::Scalar::String && !cut;
        if (ctx == Ctx::Accessory && key == "aid") {
            acc_.id = number ? detail::positive(text) : std::nullopt;
            ok_ = ok_ && acc_.id.has_value();
        } else if (ctx == Ctx::Service && key == "iid") {
            svc_.id = number ? detail::positive(text) : std::nullopt;
            ok_ = ok_ && svc_.id.has_value();
        } else if (ctx == Ctx::Service && key == "type") {
            if (svc_.typed) ok_ = false;
            svc_.typed = string;
            if (string) svc_.type = camera::hapServiceCode(text);
            ok_ = ok_ && string;
        } else if (ctx == Ctx::Char && key == "iid") {
            const auto v = number ? detail::positive(text) : std::nullopt;
            haveIid_ = v.has_value();
            cur_.iid = v.value_or(0U);
            ok_ = ok_ && haveIid_;
        } else if (ctx == Ctx::Char && key == "type") {
            haveType_ = string;
            cur_.type = string ? camera::hapServiceCode(text).value_or(0U) : 0U;
            ok_ = ok_ && string;
        } else if (ctx == Ctx::Char && key == "format") {
            haveFormat_ = string;
            cur_.format = static_cast<std::uint8_t>(string ? detail::format(text) : Format::Unknown);
            ok_ = ok_ && string;
        } else if (ctx == Ctx::Perms) {
            havePerms_ = true;
            if (string) cur_.perms = static_cast<std::uint8_t>(cur_.perms | detail::permission(text));
            else ok_ = false;
        } else if (ctx == Ctx::Accessories || ctx == Ctx::Services || ctx == Ctx::Chars || ctx == Ctx::None) {
            ok_ = false; // HAP has objects in these lists
        }
    }

private:
    enum class Ctx : std::uint8_t { None, Root, Accessories, Accessory, Services, Service, Chars, Char, Perms, Skip };

    struct Scope {
        std::optional<std::uint64_t> id;
        std::optional<std::uint32_t> type;
        bool typed = false;
        bool hasCamera = false;
        std::size_t first = 0U; // the table entries it added start here
    };

    constexpr void endCharacteristic() {
        if (!haveIid_ || !haveType_ || !havePerms_ || !haveFormat_) {
            ok_ = false;
            return;
        }
        if (size_ == table_.size()) {
            ++census_.dropped;
            return;
        }
        table_[size_++] = cur_;
    }

    constexpr void endService() {
        if (!svc_.id || !svc_.typed) ok_ = false;
        const std::uint32_t type = svc_.type.value_or(0U);
        bool cameraService = false;
        for (const std::uint32_t c : camera::kServices) cameraService = cameraService || (svc_.type && type == c);
        if (cameraService) { // its characteristics leave the table again and taint parent accessory
            ++census_.camera_services;
            acc_.hasCamera = true;
            size_ = svc_.first;
            return;
        }
        for (std::size_t i = svc_.first; i < size_; ++i) {
            table_[i].service = type;
            table_[i].service_iid = svc_.id.value_or(0U);
        }
    }

    constexpr void endAccessory() {
        if (!acc_.id) {
            ok_ = false;
            return;
        }
        if (acc_.hasCamera) { // exclude all services of a multi-service camera accessory on bridges
            size_ = acc_.first;
            return;
        }
        for (std::size_t i = acc_.first; i < size_; ++i) table_[i].aid = *acc_.id;
        // An accessory's instance ids are unique across its services and characteristics.
        for (std::size_t i = acc_.first; i < size_; ++i)
            for (std::size_t k = i + 1U; k < size_; ++k)
                if (table_[i].iid == table_[k].iid) ok_ = false;
        for (std::size_t i = 0; i < acc_.first; ++i)
            if (table_[i].aid == *acc_.id) ok_ = false; // aid repeated across accessories
    }

    std::span<Characteristic> table_;
    std::size_t size_ = 0U;
    std::array<Ctx, 12> stack_{};
    std::size_t depth_ = 0U;
    Census census_{};
    Scope acc_{}, svc_{};
    Characteristic cur_{};
    bool haveIid_ = false, haveType_ = false, havePerms_ = false, haveFormat_ = false;
    bool ok_ = true, seenRoot_ = false, seenList_ = false;
};

} // namespace haus::hap
