/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The LAN protocols of the regional drivers: what Haus sends to Govee, TP-Link Kasa, Sonoff, WiZ,
 * Yeelight, LIFX, Broadlink, HomeWizard, BleBox, ECHONET Lite and Xiaomi miIO devices, and which
 * replies it takes. Frames and parsers only: haus/net/lan.h runs them over the platform's UDP and
 * TCP and the HTTP client, and a host can run them over its own transport. The sizes are the
 * caller's; replies are read as the C string functions read them, up to their first NUL.
 */

#pragma once

#include "haus/wire/text.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <optional>
#include <span>
#include <string_view>

namespace haus::lan {

namespace detail {

/** Index just past the first `"key":` in `json` (and an opening quote when `quoted`), or npos. */
constexpr std::size_t value(std::string_view json, std::string_view key, bool quoted) {
    const std::size_t n = key.size() + (quoted ? 4U : 3U);
    for (std::size_t i = 0; n <= json.size() && i <= json.size() - n; ++i) {
        bool same = json[i] == '"';
        for (std::size_t k = 0; same && k < key.size(); ++k) same = json[i + 1U + k] == key[k];
        const std::size_t end = i + 1U + key.size();
        if (same && json[end] == '"' && json[end + 1U] == ':' && (!quoted || json[end + 2U] == '"')) return i + n;
    }
    return wire::npos;
}

/** The string value of `key`: the characters up to the closing quote, at least one. */
constexpr std::optional<std::string_view> text(std::string_view json, std::string_view key) {
    const std::size_t at = value(json, key, true);
    if (at == wire::npos) return std::nullopt;
    for (std::size_t end = at; end < json.size(); ++end) {
        if (json[end] == '"') {
            if (end == at) return std::nullopt;
            return std::string_view{json.data() + at, end - at};
        }
    }
    return std::nullopt;
}

/** The number value of `key`, read as strtol reads one. */
constexpr std::optional<std::int64_t> number(std::string_view json, std::string_view key) {
    const std::size_t at = value(json, key, false);
    if (at == wire::npos) return std::nullopt;
    return wire::integer({json.data() + at, json.size() - at});
}

/** An optional field: absent or not a number leaves `out` alone; outside its type fails. */
template <class T> constexpr bool field(std::string_view json, std::string_view key, T &out) {
    const auto v = number(json, key);
    if (!v) return true;
    if (*v < 0 || static_cast<std::uint64_t>(*v) > std::numeric_limits<T>::max()) return false;
    out = static_cast<T>(*v);
    return true;
}

constexpr std::uint8_t clamp(std::uint8_t v, std::uint8_t lo, std::uint8_t hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

constexpr void le32(std::span<std::uint8_t> out, std::uint32_t v) {
    for (std::size_t i = 0; i < 4U; ++i) out[i] = static_cast<std::uint8_t>(v >> (8U * i));
}

} // namespace detail

/* Govee LAN API: JSON datagrams to UDP 4003 of the device. */

constexpr std::size_t goveeTurn(std::span<char> out, bool on) {
    wire::Text w{out};
    w.text(R"({"msg":{"cmd":"turn","data":{"value":)");
    w.put(on ? '1' : '0');
    w.text("}}}");
    return w.finish();
}

/** Brightness 1..100; values outside are clamped. */
constexpr std::size_t goveeBrightness(std::span<char> out, std::uint8_t value) {
    wire::Text w{out};
    w.text(R"({"msg":{"cmd":"brightness","data":{"value":)");
    w.decimal(detail::clamp(value, 1U, 100U));
    w.text("}}}");
    return w.finish();
}

constexpr std::size_t goveeColor(std::span<char> out, std::uint8_t r, std::uint8_t g, std::uint8_t b,
                                 std::uint16_t kelvin) {
    wire::Text w{out};
    w.text(R"({"msg":{"cmd":"colorwc","data":{"color":{"r":)");
    w.decimal(r);
    w.text(R"(,"g":)");
    w.decimal(g);
    w.text(R"(,"b":)");
    w.decimal(b);
    w.text(R"(},"colorTemInKelvin":)");
    w.decimal(kelvin);
    w.text("}}}");
    return w.finish();
}

inline constexpr std::string_view kGoveeStatusRequest = R"({"msg":{"cmd":"devStatus","data":{}}})";

struct GoveeScan {
    std::string_view ip, device, sku;
};

/** A scan reply: it names "scan" and has non-empty ip, device and sku strings. */
constexpr std::optional<GoveeScan> goveeScan(std::string_view reply) {
    reply = wire::cstr(reply);
    if (wire::find(reply, R"("scan")") == wire::npos) return std::nullopt;
    const auto ip = detail::text(reply, "ip");
    const auto device = detail::text(reply, "device");
    const auto sku = detail::text(reply, "sku");
    if (!ip || !device || !sku) return std::nullopt;
    return GoveeScan{*ip, *device, *sku};
}

struct GoveeStatus {
    bool on = false;
    std::uint8_t brightness = 0U, r = 0U, g = 0U, b = 0U;
    std::uint16_t kelvin = 0U;
};

/**
 * The status in a devStatus reply. onOff is required and is 0 or 1; brightness, r, g, b and
 * colorTemInKelvin are optional (0 when absent). A value that does not fit its field fails.
 */
constexpr std::optional<GoveeStatus> goveeStatus(std::string_view reply) {
    reply = wire::cstr(reply);
    const auto on = detail::number(reply, "onOff");
    if (!on || (*on != 0 && *on != 1)) return std::nullopt;
    GoveeStatus s;
    s.on = *on == 1;
    if (!detail::field(reply, "brightness", s.brightness) || !detail::field(reply, "r", s.r) ||
        !detail::field(reply, "g", s.g) || !detail::field(reply, "b", s.b) ||
        !detail::field(reply, "colorTemInKelvin", s.kelvin))
        return std::nullopt;
    return s;
}

/* TP-Link Kasa: TCP 9999, a 4-byte big-endian length, then JSON under an autokey XOR from 171. */

constexpr void kasaEncode(std::span<const std::uint8_t> in, std::span<std::uint8_t> out) {
    std::uint8_t key = 171U;
    for (std::size_t i = 0; i < in.size() && i < out.size(); ++i) key = out[i] = static_cast<std::uint8_t>(key ^ in[i]);
}

constexpr void kasaDecode(std::span<const std::uint8_t> in, std::span<std::uint8_t> out) {
    std::uint8_t key = 171U;
    for (std::size_t i = 0; i < in.size() && i < out.size(); ++i) {
        const std::uint8_t c = in[i];
        out[i] = static_cast<std::uint8_t>(key ^ c);
        key = c;
    }
}

/** A command frame; 0 for an empty command or one that does not fit. */
constexpr std::size_t kasaFrame(std::string_view json, std::span<std::uint8_t> out) {
    const std::uint64_t size = json.size(); // the length field has 32 bits
    if (json.empty() || out.size() < 4U || json.size() > out.size() - 4U || (size >> 32U) != 0U) return 0U;
    const auto len = static_cast<std::uint32_t>(json.size());
    for (std::size_t i = 0; i < 4U; ++i) out[i] = static_cast<std::uint8_t>(len >> (24U - 8U * i));
    std::uint8_t key = 171U;
    for (std::size_t i = 0; i < json.size(); ++i)
        key = out[4U + i] = static_cast<std::uint8_t>(key ^ static_cast<std::uint8_t>(json[i]));
    return 4U + json.size();
}

/** The size of the reply frame whose first bytes arrived: 4 plus its length; 0 before 4 bytes. */
constexpr std::uint64_t kasaExpected(std::span<const std::uint8_t> got) {
    if (got.size() < 4U) return 0U;
    return 4U + ((std::uint64_t{got[0]} << 24U) | (std::uint64_t{got[1]} << 16U) | (std::uint64_t{got[2]} << 8U) |
                 std::uint64_t{got[3]});
}

/* Sonoff LAN (DIY mode): HTTP POST of a JSON body. */

inline constexpr char kSonoffPath[] = "/zeroconf/switch";

/** A device id goes into the body as it is: no quote, backslash or control character. */
constexpr bool sonoffId(std::string_view id) {
    for (const char c : id)
        if (c == '"' || c == '\\' || static_cast<unsigned char>(c) < 0x20U || c == 0x7F) return false;
    return true;
}

constexpr std::size_t sonoffBody(std::span<char> out, std::string_view id, bool on) {
    wire::Text w{out};
    if (!sonoffId(id)) {
        (void)w.finish();
        return 0U;
    }
    w.text(R"({"deviceid":")");
    w.text(id);
    w.text(R"(","data":{"switch":")");
    w.text(on ? "on" : "off");
    w.text(R"("}})");
    return w.finish();
}

constexpr bool sonoffDone(std::string_view reply) {
    return wire::find(wire::cstr(reply), R"("error":0)") != wire::npos;
}

/* WiZ: JSON-RPC datagrams to UDP 38899. */

/** Dimming 10..100; values outside are clamped. */
constexpr std::size_t wizPilot(std::span<char> out, bool on, std::uint8_t dimming) {
    wire::Text w{out};
    w.text(R"({"method":"setPilot","params":{"state":)");
    w.text(on ? "true" : "false");
    w.text(R"(,"dimming":)");
    w.decimal(detail::clamp(dimming, 10U, 100U));
    w.text("}}");
    return w.finish();
}

constexpr bool wizDone(std::string_view reply) {
    return wire::find(wire::cstr(reply), R"("success":true)") != wire::npos;
}

/* Yeelight: JSON lines over TCP 55443. */

constexpr std::size_t yeelightPower(std::span<char> out, bool on) {
    wire::Text w{out};
    w.text(R"({"id":1,"method":"set_power","params":[")");
    w.text(on ? "on" : "off");
    w.text("\",\"smooth\",300]}\r\n");
    return w.finish();
}

constexpr bool yeelightDone(std::string_view reply) { return wire::find(wire::cstr(reply), R"("ok")") != wire::npos; }

/* LIFX: binary datagrams to UDP 56700. */

inline constexpr std::size_t kLifxSetPowerSize = 42U;

/** Light::SetPower (117) for every device on the address (target 0), protocol 1024. */
constexpr void lifxSetPower(std::span<std::uint8_t, kLifxSetPowerSize> out, std::uint32_t source, bool on,
                            std::uint32_t durationMs) {
    for (auto &b : out) b = 0U;
    out[0] = static_cast<std::uint8_t>(kLifxSetPowerSize);
    out[3] = 0x14U; // protocol 1024, addressable
    detail::le32(out.subspan(4U, 4U), source);
    out[32] = 117U;
    out[36] = on ? 0xFFU : 0x00U;
    out[37] = on ? 0xFFU : 0x00U;
    detail::le32(out.subspan(38U, 4U), durationMs);
}

/* Broadlink: the 48-byte hello to UDP 80. */

inline constexpr std::size_t kBroadlinkHelloSize = 48U;

constexpr void broadlinkHello(std::span<std::uint8_t, kBroadlinkHelloSize> out, std::span<const std::uint8_t, 4> ip,
                              std::uint16_t port) {
    for (auto &b : out) b = 0U;
    for (std::size_t i = 0; i < 4U; ++i) out[0x18U + i] = ip[i];
    out[0x1CU] = static_cast<std::uint8_t>(port & 0xFFU);
    out[0x1DU] = static_cast<std::uint8_t>(port >> 8U);
    out[0x26U] = 6U; // hello
    std::uint32_t sum = 0xBEAFU;
    for (const auto b : out) sum += b;
    out[0x20U] = static_cast<std::uint8_t>(sum & 0xFFU);
    out[0x21U] = static_cast<std::uint8_t>((sum >> 8U) & 0xFFU);
}

/* HomeWizard: HTTP GET /api/v1/data. */

inline constexpr char kHomewizardPath[] = "/api/v1/data";

/** active_power_w in watts, its integer part; it must be a number that fits 32 bits. */
constexpr std::optional<std::int32_t> homewizardPower(std::string_view body) {
    const auto v = detail::number(wire::cstr(body), "active_power_w");
    if (!v || *v < std::numeric_limits<std::int32_t>::min() || *v > std::numeric_limits<std::int32_t>::max())
        return std::nullopt;
    return static_cast<std::int32_t>(*v);
}

/* BleBox: HTTP GET /s/1 or /s/0. */

constexpr const char *bleboxPath(bool on) { return on ? "/s/1" : "/s/0"; }

/* ECHONET Lite: binary datagrams to UDP 3610. */

/** A frame from the controller object (05 FF 01) with one property; 0 when it does not fit. */
constexpr std::size_t echonetFrame(std::span<std::uint8_t> out, std::uint16_t tid, std::span<const std::uint8_t, 3> deoj,
                                   std::uint8_t esv, std::uint8_t epc, std::span<const std::uint8_t> edt) {
    if (edt.size() > 0xFFU || out.size() < 14U + edt.size()) return 0U;
    const std::array<std::uint8_t, 14> head{
        0x10U,   0x81U,   static_cast<std::uint8_t>(tid >> 8U), static_cast<std::uint8_t>(tid & 0xFFU),
        0x05U,   0xFFU,   0x01U, // controller
        deoj[0], deoj[1], deoj[2], esv, 1U, epc, static_cast<std::uint8_t>(edt.size())};
    for (std::size_t i = 0; i < head.size(); ++i) out[i] = head[i];
    for (std::size_t i = 0; i < edt.size(); ++i) out[14U + i] = edt[i];
    return 14U + edt.size();
}

/** A Set_Res (ESV 0x71) reply. */
constexpr bool echonetSetDone(std::span<const std::uint8_t> reply) {
    return reply.size() >= 12U && reply[0] == 0x10U && reply[1] == 0x81U && reply[10] == 0x71U;
}

/* Xiaomi miIO: the 32-byte hello to UDP 54321. */

inline constexpr std::size_t kXiaomiHelloSize = 32U;

constexpr void xiaomiHello(std::span<std::uint8_t, kXiaomiHelloSize> out) {
    for (auto &b : out) b = 0xFFU;
    out[0] = 0x21U;
    out[1] = 0x31U;
    out[2] = 0x00U;
    out[3] = 0x20U;
}

/** The device id in a hello reply. */
constexpr std::optional<std::uint32_t> xiaomiDevice(std::span<const std::uint8_t> reply) {
    if (reply.size() < 32U || reply[0] != 0x21U || reply[1] != 0x31U) return std::nullopt;
    return (std::uint32_t{reply[8]} << 24U) | (std::uint32_t{reply[9]} << 16U) | (std::uint32_t{reply[10]} << 8U) |
           std::uint32_t{reply[11]};
}

} // namespace haus::lan
