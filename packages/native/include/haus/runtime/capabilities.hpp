/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Device capability descriptor of the native core. The product sheet of each hardware profile is
 * a constexpr table; the rule and device limits come from the capacities this build compiles
 * (HAUS_MAX_RULES, HAUS_STATE_MAX_ENDPOINTS), so the descriptor cannot promise more than the
 * engine holds. The JSON writer is constexpr and never leaves a truncated document behind.
 */

#pragma once

#include "haus/automation.h"
#include "haus/runtime/capabilities.h"
#include "haus/state.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::runtime {

using Mask = std::array<std::uint8_t, HAUS_CAP_MASK_BYTES>;

inline constexpr Mask kDesignNanoWroom = HAUS_CAP_DESIGN_NANO_WROOM;
inline constexpr Mask kDesignNanoS3 = HAUS_CAP_DESIGN_NANO_S3;
inline constexpr Mask kDesignMiniP4C6 = HAUS_CAP_DESIGN_MINI_P4_C6;
inline constexpr Mask kDesignMiniP4C5 = HAUS_CAP_DESIGN_MINI_P4_C5;

/** What a hardware profile is, independent of how a build sizes its tables. */
struct Sheet {
    const char *product;
    const char *chip;
    std::uint16_t flashMib;
    std::uint16_t psramMib;
    std::uint16_t rules;   // rule capacity the product is specified for
    std::uint16_t devices; // endpoint capacity the product is specified for
    std::uint32_t radios;
    std::uint32_t controllers;
    const Mask *design;
};

inline constexpr std::uint32_t kMiniControllers = HAUS_CAP_CTRL_LOCAL_HTTP | HAUS_CAP_CTRL_HAP_IP |
                                                  HAUS_CAP_CTRL_MATTER_WIFI | HAUS_CAP_CTRL_MATTER_ONNET |
                                                  HAUS_CAP_CTRL_MQTT | HAUS_CAP_CTRL_KITSUNE_SANDBOX |
                                                  HAUS_CAP_CTRL_KITSUNE_DRIVER_V1;

constexpr Sheet sheet(int profile) {
    switch (profile) {
    case HAUS_PROFILE_MINI_P4_C5:
        return {"mini", "esp32p4", 32U, 32U, 192U, 64U,
                HAUS_CAP_RADIO_WIFI_24 | HAUS_CAP_RADIO_WIFI_5 | HAUS_CAP_RADIO_BLE | HAUS_CAP_EXT_THREAD_BR |
                    HAUS_CAP_PROV_SOFTAP,
                kMiniControllers, &kDesignMiniP4C5};
    case HAUS_PROFILE_MINI_P4_C6:
        return {"mini", "esp32p4", 32U, 32U, 192U, 64U,
                HAUS_CAP_RADIO_WIFI_24 | HAUS_CAP_RADIO_BLE | HAUS_CAP_EXT_THREAD_BR | HAUS_CAP_PROV_SOFTAP,
                kMiniControllers, &kDesignMiniP4C6};
    case HAUS_PROFILE_NANO_S3:
        // Phase 76 §25: no Bluetooth Classic or BLE; SoftAP/LAN provisioning, on-network Matter.
        return {"nano", "esp32s3", 16U, 8U, 192U, 64U,
                HAUS_CAP_RADIO_WIFI_24 | HAUS_CAP_EXT_THREAD_BR | HAUS_CAP_PROV_SOFTAP,
                HAUS_CAP_CTRL_LOCAL_HTTP | HAUS_CAP_CTRL_HAP_IP | HAUS_CAP_CTRL_MATTER_WIFI |
                    HAUS_CAP_CTRL_MATTER_ONNET | HAUS_CAP_CTRL_MQTT | HAUS_CAP_CTRL_KITSUNE_DRIVER_V1,
                &kDesignNanoS3};
    default:
        // Phase 76 §25: WROOM-32, 4 MiB flash, no PSRAM, no Bluetooth; up to 96 simple rules.
        return {"nano", "esp32", 4U, 0U, 96U, 24U,
                HAUS_CAP_RADIO_WIFI_24 | HAUS_CAP_EXT_THREAD_BR | HAUS_CAP_PROV_SOFTAP,
                HAUS_CAP_CTRL_LOCAL_HTTP | HAUS_CAP_CTRL_HAP_IP | HAUS_CAP_CTRL_MQTT |
                    HAUS_CAP_CTRL_KITSUNE_DRIVER_V1 | HAUS_CAP_CTRL_MATTER_ONNET,
                &kDesignNanoWroom};
    }
}

/** The descriptor of this build: the target's sheet with this build's capacities. */
constexpr haus_capabilities_t targetCapabilities(bool nvsEncrypted) {
    const Sheet s = sheet(HAUS_TARGET_PROFILE);
    haus_capabilities_t c{};
    c.product = s.product;
    c.chip = s.chip;
    c.flash_mib = s.flashMib;
    c.psram_mib = s.psramMib;
    c.max_rules = static_cast<std::uint16_t>(HAUS_MAX_RULES);
    c.max_devices = static_cast<std::uint16_t>(HAUS_STATE_MAX_ENDPOINTS);
    c.radio_flags = s.radios;
    c.controller_flags = s.controllers;
    c.nvs_encrypted = nvsEncrypted;
    c.ab_ota = true;
    c.design_mask = s.design->data();
    return c;
}

namespace detail {

/** Appends to a fixed buffer; a full buffer has no room left for the NUL, so it fails. */
class Writer {
  public:
    constexpr explicit Writer(std::span<char> out) : out_(out) {}
    constexpr void text(std::string_view s) {
        for (const char ch : s) put(ch);
    }
    constexpr void number(std::uint64_t v) {
        std::array<char, 20> digits{};
        std::size_t n = 0;
        do {
            digits[n++] = static_cast<char>('0' + v % 10U);
            v /= 10U;
        } while (v != 0U);
        while (n > 0U) put(digits[--n]);
    }
    constexpr void boolean(bool v) { text(v ? "true" : "false"); }
    constexpr void hex(std::span<const std::uint8_t> bytes) {
        constexpr std::string_view digits = "0123456789abcdef";
        for (const std::uint8_t b : bytes) {
            put(digits[b >> 4U]);
            put(digits[b & 0x0FU]);
        }
    }
    /** Length written, or -1 (and a cleared buffer) when the text and its NUL did not fit. */
    constexpr int finish() {
        if (used_ >= out_.size()) return fail();
        out_[used_] = '\0';
        return static_cast<int>(used_);
    }
    /** Clears the whole buffer and returns -1. */
    constexpr int fail() {
        for (char &ch : out_) ch = '\0';
        return -1;
    }

  private:
    constexpr void put(char ch) {
        if (used_ < out_.size()) out_[used_++] = ch;
    }
    std::span<char> out_;
    std::size_t used_ = 0;
};

/** Strings are written unescaped, so only plain printable text without quotes is accepted. */
constexpr bool plain(const char *s) {
    if (s == nullptr) return false;
    for (; *s != '\0'; ++s)
        if (*s < 0x20 || *s > 0x7e || *s == '"' || *s == '\\') return false;
    return true;
}

} // namespace detail

constexpr int formatJson(const haus_capabilities_t &c, std::span<char> out) {
    detail::Writer w{out};
    if (c.design_mask == nullptr || !detail::plain(c.product) || !detail::plain(c.chip)) return w.fail();
    w.text(R"({"schema":"haus.caps.v1","product":")");
    w.text(c.product);
    w.text(R"(","chip":")");
    w.text(c.chip);
    w.text(R"(","flashMiB":)");
    w.number(c.flash_mib);
    w.text(R"(,"psramMiB":)");
    w.number(c.psram_mib);
    w.text(R"(,"maxRules":)");
    w.number(c.max_rules);
    w.text(R"(,"maxDevices":)");
    w.number(c.max_devices);
    w.text(R"(,"radios":)");
    w.number(c.radio_flags);
    w.text(R"(,"controllers":)");
    w.number(c.controller_flags);
    w.text(R"(,"ble":)");
    w.boolean((c.radio_flags & HAUS_CAP_RADIO_BLE) != 0U);
    w.text(R"(,"abOta":)");
    w.boolean(c.ab_ota);
    w.text(R"(,"nvsEnc":)");
    w.boolean(c.nvs_encrypted);
    w.text(R"(,"capSchema":)");
    w.number(HAUS_CAP_SCHEMA_VERSION);
    w.text(R"(,"design":")");
    w.hex(std::span<const std::uint8_t>{c.design_mask, HAUS_CAP_MASK_BYTES});
    w.text(R"("})");
    return w.finish();
}

} // namespace haus::runtime
