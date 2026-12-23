/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Regional LAN smart-lighting command & polling parity (Govee, WiZ, Yeelight, LIFX).
 */

#pragma once

#include "haus/net/lan/crypto.hpp"
#include "haus/runtime/hub.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string_view>

namespace haus::lan_ext {

inline void hsvToRgb(std::uint16_t hue, std::uint8_t sat, std::uint8_t &r, std::uint8_t &g, std::uint8_t &b) {
    const std::uint32_t h = hue % 360U, s = sat, region = h / 60U, rem = ((h % 60U) * 255U) / 60U;
    const std::uint32_t p = 255U - s, q = 255U - ((s * rem) / 255U), t = 255U - ((s * (255U - rem)) / 255U);
    switch (region) {
    case 0U: r = 255U; g = static_cast<std::uint8_t>(t); b = static_cast<std::uint8_t>(p); break;
    case 1U: r = static_cast<std::uint8_t>(q); g = 255U; b = static_cast<std::uint8_t>(p); break;
    case 2U: r = static_cast<std::uint8_t>(p); g = 255U; b = static_cast<std::uint8_t>(t); break;
    case 3U: r = static_cast<std::uint8_t>(p); g = static_cast<std::uint8_t>(q); b = 255U; break;
    case 4U: r = static_cast<std::uint8_t>(t); g = static_cast<std::uint8_t>(p); b = 255U; break;
    default: r = 255U; g = static_cast<std::uint8_t>(p); b = static_cast<std::uint8_t>(q); break;
    }
}

inline bool tcpExchangeLine(const haus_net_policy_t &policy, const haus_net_addr_t &addr, std::string_view tx,
                            std::uint32_t timeoutMs, char *rx, std::size_t rxCap, std::size_t &outLen) {
    outLen = 0U;
    const haus_socket_t fd = haus_net_tcp_connect(&policy, &addr, HAUS_NET_CAP_HTTP, timeoutMs);
    if (!haus_socket_valid(fd)) return false;
    bool ok = false;
    if (haus_net_send_all(fd, nullptr, reinterpret_cast<const std::uint8_t *>(tx.data()), tx.size())) {
        const int n = haus_net_recv_some(fd, nullptr, reinterpret_cast<std::uint8_t *>(rx), rxCap - 1U);
        if (n > 0) { rx[n] = '\0'; outLen = static_cast<std::size_t>(n); ok = true; }
    }
    haus_platform_close(fd);
    return ok;
}

#if defined(HAUS_DRV_LIFX) || defined(HAUS_DRV_ALL)
inline void lifxFillHeader(std::uint8_t *p, std::uint16_t size, std::uint16_t msgType, const std::uint8_t mac[6],
                           bool hasMac, bool ackReq, bool resReq) {
    std::memset(p, 0, size);
    p[0] = static_cast<std::uint8_t>(size & 0xFFU); p[1] = static_cast<std::uint8_t>(size >> 8U);
    p[3] = hasMac ? 0x14U : 0x34U;
    lan::detail::le32({p + 4U, 4U}, 0x48415553U);
    if (hasMac) std::memcpy(p + 8U, mac, 6U);
    p[22] = static_cast<std::uint8_t>((ackReq ? 2U : 0U) | (resReq ? 1U : 0U));
    p[23] = static_cast<std::uint8_t>(nextSeq() & 0xFFU);
    p[32] = static_cast<std::uint8_t>(msgType & 0xFFU); p[33] = static_cast<std::uint8_t>(msgType >> 8U);
}
#endif

inline void setLightPollExtras(haus_hub_io_result_t &res, bool on, std::int32_t level, std::int32_t kelvin) {
    if (kelvin >= 1500 && kelvin <= 9000) {
        res.extra_props[0] = HAUS_PROP_ON_OFF; res.extra_vals[0] = on ? 1 : 0;
        res.extra_props[1] = HAUS_PROP_LEVEL; res.extra_vals[1] = level;
        res.extra_props[2] = HAUS_PROP_COLOR_K; res.extra_vals[2] = kelvin;
        res.extra_count = 3U;
    }
}

inline haus_io_outcome_t execLightLanCommand(const haus_hub_io_target_t &t, std::uint16_t cmdId, std::int32_t arg,
                                             bool on, std::uint8_t level, std::uint32_t ioMs) {
    switch (static_cast<haus_local_proto_t>(t.proto)) {
#if defined(HAUS_DRV_GOVEE) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_GOVEE_LAN:
        if (cmdId == HAUS_CMD_SET_ON_OFF || cmdId == HAUS_CMD_TOGGLE)
            return haus_govee_lan_set_power(&t.policy, &t.addr, on) ? HAUS_IO_ACK : HAUS_IO_FAIL_BEFORE_SEND;
        if (cmdId == HAUS_CMD_SET_LEVEL)
            return haus_govee_lan_set_brightness(&t.policy, &t.addr, static_cast<std::uint8_t>((level * 100U + 127U) / 255U))
                       ? HAUS_IO_ACK : HAUS_IO_FAIL_BEFORE_SEND;
        if (cmdId == HAUS_CMD_SET_COLOR_TEMP)
            return haus_govee_lan_set_color(&t.policy, &t.addr, 0U, 0U, 0U, static_cast<std::uint16_t>(arg))
                       ? HAUS_IO_ACK : HAUS_IO_FAIL_BEFORE_SEND;
        if (cmdId == HAUS_CMD_SET_COLOR_HSV) {
            std::uint8_t r = 0U, g = 0U, b = 0U;
            const std::uint8_t sat255 = static_cast<std::uint8_t>(((arg & 0xFF) * 255U + 50U) / 100U);
            hsvToRgb(static_cast<std::uint16_t>((arg >> 8) & 0x1FF), sat255, r, g, b);
            return haus_govee_lan_set_color(&t.policy, &t.addr, r, g, b, 0U) ? HAUS_IO_ACK : HAUS_IO_FAIL_BEFORE_SEND;
        }
        return HAUS_IO_FAIL_PERMANENT;
#endif
#if defined(HAUS_DRV_WIZ) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_WIZ_UDP: {
        char tx[128]{}; int n = 0;
        if (cmdId == HAUS_CMD_SET_ON_OFF || cmdId == HAUS_CMD_TOGGLE)
            n = std::snprintf(tx, sizeof tx, "{\"method\":\"setPilot\",\"params\":{\"state\":%s}}", on ? "true" : "false");
        else if (cmdId == HAUS_CMD_SET_LEVEL) {
            const unsigned dim = lan::detail::clamp(static_cast<std::uint8_t>((level * 100U + 127U) / 255U), 10U, 100U);
            n = std::snprintf(tx, sizeof tx, "{\"method\":\"setPilot\",\"params\":{\"state\":%s,\"dimming\":%u}}",
                              level > 0U ? "true" : "false", dim);
        } else if (cmdId == HAUS_CMD_SET_COLOR_TEMP)
            n = std::snprintf(tx, sizeof tx, "{\"method\":\"setPilot\",\"params\":{\"state\":true,\"temp\":%ld}}", static_cast<long>(arg));
        else if (cmdId == HAUS_CMD_SET_COLOR_HSV) {
            std::uint8_t r = 0U, g = 0U, b = 0U;
            const std::uint8_t sat255 = static_cast<std::uint8_t>(((arg & 0xFF) * 255U + 50U) / 100U);
            hsvToRgb(static_cast<std::uint16_t>((arg >> 8) & 0x1FF), sat255, r, g, b);
            n = std::snprintf(tx, sizeof tx, "{\"method\":\"setPilot\",\"params\":{\"state\":true,\"r\":%u,\"g\":%u,\"b\":%u}}", r, g, b);
        } else return HAUS_IO_FAIL_PERMANENT;
        std::array<std::uint8_t, 255> rx{}; std::size_t rlen = 0U;
        return (n > 0 && udpExchange(t.policy, t.addr, {reinterpret_cast<const std::uint8_t *>(tx), static_cast<std::size_t>(n)}, ioMs, rx, rlen) &&
                lan::wizDone({reinterpret_cast<const char *>(rx.data()), rlen})) ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
#endif
#if defined(HAUS_DRV_YEELIGHT) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_YEELIGHT: {
        char tx[128]{}, rx[256]{}; int n = 0;
        if (cmdId == HAUS_CMD_SET_ON_OFF || cmdId == HAUS_CMD_TOGGLE)
            n = std::snprintf(tx, sizeof tx, "{\"id\":1,\"method\":\"set_power\",\"params\":[\"%s\",\"smooth\",300]}\r\n", on ? "on" : "off");
        else if (cmdId == HAUS_CMD_SET_LEVEL)
            n = std::snprintf(tx, sizeof tx, "{\"id\":1,\"method\":\"set_bright\",\"params\":[%u,\"smooth\",300]}\r\n",
                              static_cast<unsigned>(lan::detail::clamp(static_cast<std::uint8_t>((level * 100U + 127U) / 255U), 1U, 100U)));
        else if (cmdId == HAUS_CMD_SET_COLOR_TEMP)
            n = std::snprintf(tx, sizeof tx, "{\"id\":1,\"method\":\"set_ct_abx\",\"params\":[%ld,\"smooth\",300]}\r\n", static_cast<long>(arg));
        else if (cmdId == HAUS_CMD_SET_COLOR_HSV)
            n = std::snprintf(tx, sizeof tx, "{\"id\":1,\"method\":\"set_hsv\",\"params\":[%ld,%ld,\"smooth\",300]}\r\n",
                              static_cast<long>((arg >> 8) & 0x1FF), static_cast<long>(arg & 0xFF));
        else return HAUS_IO_FAIL_PERMANENT;
        std::size_t rlen = 0U;
        return (n > 0 && tcpExchangeLine(t.policy, t.addr, {tx, static_cast<std::size_t>(n)}, ioMs, rx, sizeof rx, rlen) &&
                lan::yeelightDone({rx, rlen})) ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
#endif
#if defined(HAUS_DRV_LIFX) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_LIFX: {
        std::uint8_t mac[6]{}; const bool hasMac = parseMac6(t.stable_id, mac);
        if (cmdId == HAUS_CMD_SET_ON_OFF || cmdId == HAUS_CMD_TOGGLE) {
            std::array<std::uint8_t, 42> pkt{};
            lifxFillHeader(pkt.data(), 42U, 117U, mac, hasMac, true, false);
            pkt[36] = on ? 0xFFU : 0U; pkt[37] = on ? 0xFFU : 0U;
            lan::detail::le32({pkt.data() + 38U, 4U}, 250U);
            std::array<std::uint8_t, 64> rx{}; std::size_t rlen = 0U;
            return (udpExchange(t.policy, t.addr, pkt, ioMs, rx, rlen) && rlen >= 36U && rx[32] == 45U)
                       ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
        }
        if (cmdId == HAUS_CMD_SET_LEVEL || cmdId == HAUS_CMD_SET_COLOR_TEMP || cmdId == HAUS_CMD_SET_COLOR_HSV) {
            std::array<std::uint8_t, 49> pkt{};
            lifxFillHeader(pkt.data(), 49U, 102U, mac, hasMac, true, false);
            const std::uint16_t h16 = cmdId == HAUS_CMD_SET_COLOR_HSV ? static_cast<std::uint16_t>((((arg >> 8) & 0x1FF) * 65535UL) / 360UL) : 0U;
            const std::uint16_t s16 = cmdId == HAUS_CMD_SET_COLOR_HSV ? static_cast<std::uint16_t>(((arg & 0xFF) * 65535UL + 50UL) / 100UL) : 0U;
            const std::uint16_t b16 = cmdId == HAUS_CMD_SET_LEVEL ? static_cast<std::uint16_t>(level * 257U) : 65535U;
            const std::uint16_t k16 = cmdId == HAUS_CMD_SET_COLOR_TEMP ? static_cast<std::uint16_t>(arg) : 3500U;
            pkt[37] = static_cast<std::uint8_t>(h16 & 0xFFU); pkt[38] = static_cast<std::uint8_t>(h16 >> 8U);
            pkt[39] = static_cast<std::uint8_t>(s16 & 0xFFU); pkt[40] = static_cast<std::uint8_t>(s16 >> 8U);
            pkt[41] = static_cast<std::uint8_t>(b16 & 0xFFU); pkt[42] = static_cast<std::uint8_t>(b16 >> 8U);
            pkt[43] = static_cast<std::uint8_t>(k16 & 0xFFU); pkt[44] = static_cast<std::uint8_t>(k16 >> 8U);
            lan::detail::le32({pkt.data() + 45U, 4U}, 250U);
            std::array<std::uint8_t, 64> rx{}; std::size_t rlen = 0U;
            return (udpExchange(t.policy, t.addr, pkt, ioMs, rx, rlen) && rlen >= 36U && rx[32] == 45U)
                       ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
        }
        return HAUS_IO_FAIL_PERMANENT;
    }
#endif
    default: return HAUS_IO_FAIL_PERMANENT;
    }
}

inline bool pollLightLan(const haus_hub_io_target_t &t, haus_hub_io_result_t &res) {
    switch (static_cast<haus_local_proto_t>(t.proto)) {
#if defined(HAUS_DRV_GOVEE) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_GOVEE_LAN: {
        haus_govee_status_t st{};
        if (!haus_govee_lan_query_status(&t.policy, &t.addr, 1500U, &st)) return false;
        res.on = st.on; res.has_level = true; res.level = (st.brightness * 255 + 50) / 100;
        setLightPollExtras(res, res.on, res.level, st.kelvin);
        return true;
    }
#endif
#if defined(HAUS_DRV_WIZ) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_WIZ_UDP: {
        static constexpr std::string_view kGet = "{\"method\":\"getPilot\",\"params\":{}}";
        std::array<std::uint8_t, 384> rx{}; std::size_t rlen = 0U;
        if (!udpExchange(t.policy, t.addr, {reinterpret_cast<const std::uint8_t *>(kGet.data()), kGet.size()}, 1500U, rx, rlen))
            return false;
        const std::string_view sv(reinterpret_cast<const char *>(rx.data()), rlen);
        if (!hub_detail::parseBoolField(sv, "state", res.on)) return false;
        std::int32_t dim = 0, tmp = 0;
        if (hub_detail::parseIntField(sv, "dimming", dim) && dim >= 0 && dim <= 100) {
            res.has_level = true; res.level = (dim * 255 + 50) / 100;
        }
        if (hub_detail::parseIntField(sv, "temp", tmp)) setLightPollExtras(res, res.on, res.has_level ? res.level : 255, tmp);
        return true;
    }
#endif
#if defined(HAUS_DRV_YEELIGHT) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_YEELIGHT: {
        char rx[256]{}; std::size_t rlen = 0U;
        if (!tcpExchangeLine(t.policy, t.addr, "{\"id\":1,\"method\":\"get_prop\",\"params\":[\"power\",\"bright\",\"ct\"]}\r\n",
                             1500U, rx, sizeof rx, rlen)) return false;
        const std::string_view sv(rx, rlen);
        if (wire::find(sv, "\"result\"") == wire::npos) return false;
        res.on = wire::find(sv, "\"on\"") != wire::npos;
        return true;
    }
#endif
#if defined(HAUS_DRV_LIFX) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_LIFX: {
        std::uint8_t mac[6]{}; const bool hasMac = parseMac6(t.stable_id, mac);
        std::array<std::uint8_t, 36> tx{};
        lifxFillHeader(tx.data(), 36U, 101U, mac, hasMac, false, true);
        std::array<std::uint8_t, 96> rx{}; std::size_t rlen = 0U;
        if (!udpExchange(t.policy, t.addr, tx, 1500U, rx, rlen) || rlen < 48U || rx[32] != 107U) return false;
        const std::uint16_t bri = static_cast<std::uint16_t>(rx[40] | (rx[41] << 8U));
        const std::uint16_t kel = static_cast<std::uint16_t>(rx[42] | (rx[43] << 8U));
        const std::uint16_t pwr = static_cast<std::uint16_t>(rx[46] | (rx[47] << 8U));
        res.on = pwr > 0U; res.has_level = true; res.level = static_cast<std::int32_t>(bri / 257U);
        setLightPollExtras(res, res.on, res.level, kel);
        return true;
    }
#endif
    default: return false;
    }
}

} // namespace haus::lan_ext
