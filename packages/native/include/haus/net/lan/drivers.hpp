/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Complete local command & polling parity for all 12 regional LAN drivers (Wave 2G.2 §8):
 * Govee, Tuya LAN (v3.3/3.4/3.5), TP-Link Kasa, Sonoff LAN (plain+encrypted+multi-ch), WiZ,
 * Yeelight, LIFX, Broadlink, HomeWizard (P1+Energy Socket), BleBox, ECHONET Lite, Xiaomi miIO.
 */

#pragma once

#include "haus/net/lan/lights.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::lan_ext {

inline bool isRegionalLanProto(std::uint8_t p) {
    switch (static_cast<haus_local_proto_t>(p)) {
    case HAUS_PROTO_GOVEE_LAN:
    case HAUS_PROTO_TUYA_LAN:
    case HAUS_PROTO_TPLINK_KASA:
    case HAUS_PROTO_SONOFF_LAN:
    case HAUS_PROTO_WIZ_UDP:
    case HAUS_PROTO_YEELIGHT:
    case HAUS_PROTO_LIFX:
    case HAUS_PROTO_BROADLINK:
    case HAUS_PROTO_HOMEWIZARD:
    case HAUS_PROTO_BLEBOX:
    case HAUS_PROTO_ECHONET:
    case HAUS_PROTO_XIAOMI_MIOT: return true;
    default: return false;
    }
}

#if defined(HAUS_DRV_TPLINK) || defined(HAUS_DRV_ALL)
inline bool kasaCmdHeap(const haus_net_policy_t &policy, const haus_net_addr_t &addr, std::string_view cmd,
                        std::uint32_t timeoutMs, char *outJson, std::size_t outCap) {
    if (cmd.empty() || cmd.size() > 500U || !outJson || outCap < 16U) return false;
    struct Scratch { std::uint8_t tx[504], rx[2048]; };
    auto *sc = static_cast<Scratch *>(std::calloc(1U, sizeof(Scratch)));
    if (!sc) return false;
    const std::size_t len = lan::kasaFrame(cmd, sc->tx);
    bool ok = false;
    if (len > 0U) {
        const haus_socket_t fd = haus_net_tcp_connect(&policy, &addr, HAUS_NET_CAP_HTTP, timeoutMs);
        if (haus_socket_valid(fd)) {
            if (haus_net_send_all(fd, nullptr, sc->tx, len)) {
                std::size_t got = 0U; std::uint64_t exp = 0U;
                while (got < sizeof sc->rx && (exp == 0U || got < exp)) {
                    const int n = haus_net_recv_some(fd, nullptr, sc->rx + got, sizeof sc->rx - got);
                    if (n <= 0) break;
                    got += static_cast<std::size_t>(n);
                    if (exp == 0U) exp = lan::kasaExpected({sc->rx, got});
                }
                if (exp >= 5U && got >= exp && exp - 4U < outCap) {
                    const auto sz = static_cast<std::size_t>(exp - 4U);
                    lan::kasaDecode({sc->rx + 4U, sz}, {reinterpret_cast<std::uint8_t *>(outJson), sz});
                    outJson[sz] = '\0';
                    ok = wire::find(std::string_view(outJson, sz), "\"err_code\":0") != wire::npos;
                }
            }
            haus_platform_close(fd);
        }
    }
    std::free(sc);
    return ok;
}
#endif

#if defined(HAUS_DRV_SONOFF) || defined(HAUS_DRV_ALL)
inline bool sonoffHttpEx(const haus_net_policy_t &policy, const haus_net_addr_t &addr, const char *path,
                         std::string_view devId, std::string_view innerJson, const std::uint8_t *cred,
                         std::size_t credLen, std::uint32_t timeoutMs, char *outPlain, std::size_t outCap) {
    if (!lan::sonoffId(devId)) return false;
    struct Scratch {
        char body[512], ivB64[32], dataB64[384];
        std::uint8_t key[16], iv[16], ct[256];
        haus_http_response_t resp;
    };
    auto *sc = static_cast<Scratch *>(std::calloc(1U, sizeof(Scratch)));
    if (!sc) return false;
    const bool enc = cred != nullptr && credLen > 0U;
    int blen = 0;
    if (!enc) {
        blen = std::snprintf(sc->body, sizeof sc->body, "{\"deviceid\":\"%.*s\",\"data\":%.*s}",
                             static_cast<int>(devId.size()), devId.data(),
                             static_cast<int>(innerJson.size()), innerJson.data());
    } else {
        const haus_platform_part_t pk[1] = {{cred, credLen}};
        const std::size_t cl = pkcs7Pad(reinterpret_cast<const std::uint8_t *>(innerJson.data()), innerJson.size(), sc->ct, sizeof sc->ct);
        if (haus_platform_md5(pk, 1U, sc->key) && haus_platform_entropy(sc->iv, 16U) && cl > 0U &&
            haus_platform_aes128_cbc(true, sc->key, sc->iv, sc->ct, cl, sc->ct) &&
            b64Encode({sc->iv, 16U}, sc->ivB64, sizeof sc->ivB64) > 0U &&
            b64Encode({sc->ct, cl}, sc->dataB64, sizeof sc->dataB64) > 0U) {
            blen = std::snprintf(sc->body, sizeof sc->body, "{\"deviceid\":\"%.*s\",\"encrypt\":true,\"iv\":\"%s\",\"data\":\"%s\"}",
                                 static_cast<int>(devId.size()), devId.data(), sc->ivB64, sc->dataB64);
        }
    }
    bool ok = blen > 0 && static_cast<std::size_t>(blen) < sizeof sc->body &&
              haus_http_request(&policy, &addr, "POST", path, "application/json", sc->body, static_cast<std::size_t>(blen),
                                nullptr, timeoutMs, &sc->resp) &&
              sc->resp.status_code == 200 && lan::sonoffDone({sc->resp.body, sc->resp.body_len});
    if (ok && outPlain && outCap > 1U) {
        const std::string_view rb(sc->resp.body, sc->resp.body_len);
        if (enc && wire::find(rb, "\"encrypt\":true") != wire::npos) {
            const auto ivS = lan::detail::text(rb, "iv"), dtS = lan::detail::text(rb, "data");
            ok = false;
            if (ivS && dtS && b64Decode(*ivS, sc->iv, 16U) == 16U) {
                const std::size_t rl = b64Decode(*dtS, sc->ct, sizeof sc->ct);
                if (rl > 0U && (rl % 16U) == 0U && haus_platform_aes128_cbc(false, sc->key, sc->iv, sc->ct, rl, sc->ct)) {
                    const std::size_t pl = pkcs7Unpad(sc->ct, rl);
                    if (pl > 0U && pl < outCap) { std::memcpy(outPlain, sc->ct, pl); outPlain[pl] = '\0'; ok = true; }
                }
            }
        } else {
            const std::size_t n = sc->resp.body_len < outCap - 1U ? sc->resp.body_len : outCap - 1U;
            std::memcpy(outPlain, sc->resp.body, n); outPlain[n] = '\0';
        }
    }
    crypto::zeroize(std::span<std::uint8_t>(sc->key, 16U));
    crypto::zeroize(std::span<std::uint8_t>(sc->ct, sizeof sc->ct));
    std::free(sc);
    return ok;
}
#endif

#if defined(HAUS_DRV_ECHONET) || defined(HAUS_DRV_ALL)
inline void echonetDeoj(std::string_view stableId, std::uint8_t out[3]) {
    out[0] = 0x01U; out[1] = 0x30U; out[2] = 0x01U;
    std::uint8_t n[6]{}; std::size_t cnt = 0U;
    for (const char c : stableId) {
        if (c == ':' || c == '-') continue;
        const int v = (c >= '0' && c <= '9') ? (c - '0') : (c >= 'a' && c <= 'f') ? (c - 'a' + 10)
                      : (c >= 'A' && c <= 'F') ? (c - 'A' + 10) : -1;
        if (v < 0) return;
        if (cnt < 6U) n[cnt++] = static_cast<std::uint8_t>(v);
    }
    if (cnt == 6U) for (std::size_t i = 0U; i < 3U; ++i) out[i] = static_cast<std::uint8_t>((n[2U * i] << 4U) | n[2U * i + 1U]);
}
#endif

inline haus_io_outcome_t execRegionalLanCommand(const haus_hub_io_target_t &t, std::uint16_t cmdId, std::int32_t arg,
                                                bool on, std::uint8_t level, std::uint32_t ioMs) {
    switch (static_cast<haus_local_proto_t>(t.proto)) {
    case HAUS_PROTO_GOVEE_LAN:
    case HAUS_PROTO_WIZ_UDP:
    case HAUS_PROTO_YEELIGHT:
    case HAUS_PROTO_LIFX: return execLightLanCommand(t, cmdId, arg, on, level, ioMs);
#if defined(HAUS_DRV_TUYA_LAN) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_TUYA_LAN: {
        if (!t.has_credential || t.credential_len != 16U || hub_detail::isAllZero(t.credential, 16U))
            return HAUS_IO_FAIL_PERMANENT;
        const unsigned dp = t.channel > 0U ? t.channel : 1U;
        char dps[64]{};
        if (cmdId == HAUS_CMD_SET_ON_OFF || cmdId == HAUS_CMD_TOGGLE)
            std::snprintf(dps, sizeof dps, "{\"%u\":%s}", dp, on ? "true" : "false");
        else if (cmdId == HAUS_CMD_SET_LEVEL)
            std::snprintf(dps, sizeof dps, "{\"%u\":true,\"2\":%u}", dp, static_cast<unsigned>(level) * 4U);
        else return HAUS_IO_FAIL_PERMANENT;
        if (t.proto_ver == 35U || t.proto_ver == 34U) {
            char body[160]{};
            const std::size_t n = tuya::controlBody(body, tuya::Version::k34, t.stable_id, dps);
            if (n == 0U) return HAUS_IO_FAIL_PERMANENT;
            const bool ok = t.proto_ver == 35U
                                ? tuyaExchangeV35(t.policy, t.addr, t.credential, tuya::kControlNew, {body, n}, ioMs, nullptr, 0U)
                                : tuyaExchangeV34(t.policy, t.addr, t.credential, tuya::kControlNew, {body, n}, ioMs, nullptr, 0U);
            return ok ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
        }
        return haus_tuya_lan_send_dps(&t.policy, &t.addr, t.stable_id, t.credential, HAUS_TUYA_V33, dps, ioMs)
                   ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
#endif
#if defined(HAUS_DRV_TPLINK) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_TPLINK_KASA: {
        char cmd[160]{}, reply[256]{};
        if (cmdId == HAUS_CMD_SET_ON_OFF || cmdId == HAUS_CMD_TOGGLE)
            std::snprintf(cmd, sizeof cmd, "{\"system\":{\"set_relay_state\":{\"state\":%u}}}", on ? 1U : 0U);
        else if (cmdId == HAUS_CMD_SET_LEVEL)
            std::snprintf(cmd, sizeof cmd, "{\"smartlife.iot.smartbulb.lightingservice\":{\"transition_light_state\":{\"on_off\":%u,\"brightness\":%u}}}",
                          level > 0U ? 1U : 0U, static_cast<unsigned>((level * 100U + 127U) / 255U));
        else if (cmdId == HAUS_CMD_SET_COLOR_TEMP)
            std::snprintf(cmd, sizeof cmd, "{\"smartlife.iot.smartbulb.lightingservice\":{\"transition_light_state\":{\"on_off\":1,\"color_temp\":%ld}}}", static_cast<long>(arg));
        else return HAUS_IO_FAIL_PERMANENT;
        return kasaCmdHeap(t.policy, t.addr, cmd, ioMs, reply, sizeof reply) ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
#endif
#if defined(HAUS_DRV_SONOFF) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_SONOFF_LAN: {
        if (cmdId != HAUS_CMD_SET_ON_OFF && cmdId != HAUS_CMD_TOGGLE) return HAUS_IO_FAIL_PERMANENT;
        char inner[96]{};
        const char *path = t.channel > 0U ? "/zeroconf/switches" : "/zeroconf/switch";
        if (t.channel > 0U)
            std::snprintf(inner, sizeof inner, "{\"switches\":[{\"outlet\":%u,\"switch\":\"%s\"}]}",
                          static_cast<unsigned>(t.channel - 1U), on ? "on" : "off");
        else std::snprintf(inner, sizeof inner, "{\"switch\":\"%s\"}", on ? "on" : "off");
        return sonoffHttpEx(t.policy, t.addr, path, t.stable_id, inner, t.has_credential ? t.credential : nullptr,
                            t.credential_len, ioMs, nullptr, 0U)
                   ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
#endif
#if defined(HAUS_DRV_BROADLINK) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_BROADLINK: {
        if (cmdId != HAUS_CMD_SET_ON_OFF && cmdId != HAUS_CMD_TOGGLE) return HAUS_IO_FAIL_PERMANENT;
        bool dummy = false;
        return broadlinkSpOp(t.policy, t.addr, t.stable_id, true, on, ioMs, dummy) ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
#endif
#if defined(HAUS_DRV_HOMEWIZARD) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_HOMEWIZARD: {
        if (t.channel == 0U || (cmdId != HAUS_CMD_SET_ON_OFF && cmdId != HAUS_CMD_TOGGLE)) return HAUS_IO_FAIL_PERMANENT;
        const char *b = on ? "{\"power_on\":true}" : "{\"power_on\":false}";
        auto *resp = static_cast<haus_http_response_t *>(std::calloc(1U, sizeof(haus_http_response_t)));
        if (!resp) return HAUS_IO_ALLOC_FAILED;
        const bool ok = haus_http_request(&t.policy, &t.addr, "PUT", "/api/v1/state", "application/json",
                                          b, std::strlen(b), nullptr, ioMs, resp) && resp->status_code == 200;
        std::free(resp);
        return ok ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
#endif
#if defined(HAUS_DRV_BLEBOX) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_BLEBOX: {
        if (cmdId != HAUS_CMD_SET_ON_OFF && cmdId != HAUS_CMD_TOGGLE) return HAUS_IO_FAIL_PERMANENT;
        char path[24]{};
        if (t.channel > 0U) std::snprintf(path, sizeof path, "/s/%u/%u", static_cast<unsigned>(t.channel - 1U), on ? 1U : 0U);
        else std::snprintf(path, sizeof path, "/s/%u", on ? 1U : 0U);
        auto *resp = static_cast<haus_http_response_t *>(std::calloc(1U, sizeof(haus_http_response_t)));
        if (!resp) return HAUS_IO_ALLOC_FAILED;
        const bool ok = haus_http_request(&t.policy, &t.addr, "GET", path, nullptr, nullptr, 0U, nullptr, ioMs, resp) &&
                        resp->status_code == 200;
        std::free(resp);
        return ok ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
#endif
#if defined(HAUS_DRV_ECHONET) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_ECHONET: {
        if (cmdId != HAUS_CMD_SET_ON_OFF && cmdId != HAUS_CMD_TOGGLE) return HAUS_IO_FAIL_PERMANENT;
        std::uint8_t deoj[3]{}; echonetDeoj(t.stable_id, deoj);
        const std::uint16_t tid = static_cast<std::uint16_t>(nextSeq() & 0xFFFFU);
        std::array<std::uint8_t, 20> tx{};
        const std::array<std::uint8_t, 1> edt{on ? std::uint8_t{0x30U} : std::uint8_t{0x31U}};
        const std::size_t n = lan::echonetFrame(tx, tid, deoj, 0x61U, 0x80U, edt);
        std::array<std::uint8_t, 64> rx{}; std::size_t rlen = 0U;
        return (n > 0U && udpExchange(t.policy, t.addr, {tx.data(), n}, ioMs, rx, rlen) &&
                lan::echonetSetDone({rx.data(), rlen}) && rx[2] == static_cast<std::uint8_t>(tid >> 8U) &&
                rx[3] == static_cast<std::uint8_t>(tid & 0xFFU)) ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
#endif
#if defined(HAUS_DRV_XIAOMI) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_XIAOMI_MIOT: {
        if (!t.has_credential || t.credential_len != 16U || (cmdId != HAUS_CMD_SET_ON_OFF && cmdId != HAUS_CMD_TOGGLE))
            return HAUS_IO_FAIL_PERMANENT;
        char req[96]{}, rep[256]{};
        const int n = std::snprintf(req, sizeof req, "{\"id\":%u,\"method\":\"set_power\",\"params\":[\"%s\"]}",
                                    static_cast<unsigned>(nextSeq() & 0xFFFFU), on ? "on" : "off");
        return (n > 0 && xiaomiMiioRpc(t.policy, t.addr, t.credential, {req, static_cast<std::size_t>(n)}, ioMs, rep, sizeof rep) &&
                wire::find(rep, "\"ok\"") != wire::npos) ? HAUS_IO_ACK : HAUS_IO_TIMEOUT_AMBIGUOUS;
    }
#endif
    default: return HAUS_IO_FAIL_PERMANENT;
    }
}

inline bool pollRegionalLan(const haus_hub_io_target_t &t, haus_hub_io_result_t &res) {
    switch (static_cast<haus_local_proto_t>(t.proto)) {
    case HAUS_PROTO_GOVEE_LAN:
    case HAUS_PROTO_WIZ_UDP:
    case HAUS_PROTO_YEELIGHT:
    case HAUS_PROTO_LIFX: return pollLightLan(t, res);
#if defined(HAUS_DRV_TUYA_LAN) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_TUYA_LAN: {
        if (!t.has_credential || t.credential_len != 16U || hub_detail::isAllZero(t.credential, 16U)) return false;
        char body[256]{}, qbuf[160]{};
        const std::size_t qn = tuya::queryBody(qbuf, t.stable_id);
        bool ok = false;
        if (t.proto_ver == 35U && qn > 0U)
            ok = tuyaExchangeV35(t.policy, t.addr, t.credential, tuya::kDpQueryNew, {qbuf, qn}, 1500U, body, sizeof body);
        else if (t.proto_ver == 34U && qn > 0U)
            ok = tuyaExchangeV34(t.policy, t.addr, t.credential, tuya::kDpQueryNew, {qbuf, qn}, 1500U, body, sizeof body);
        else ok = haus_tuya_lan_query_dps(&t.policy, &t.addr, t.stable_id, t.credential, HAUS_TUYA_V33, 1500U, body, sizeof body);
        char dpKey[8]{};
        std::snprintf(dpKey, sizeof dpKey, "%u", t.channel > 0U ? t.channel : 1U);
        return ok && hub_detail::parseBoolField(body, dpKey, res.on);
    }
#endif
#if defined(HAUS_DRV_TPLINK) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_TPLINK_KASA: {
        auto *rep = static_cast<char *>(std::calloc(1U, 2048U));
        if (!rep) return false;
        bool ok = kasaCmdHeap(t.policy, t.addr, "{\"system\":{\"get_sysinfo\":{}}}", 1500U, rep, 2048U);
        if (ok) {
            std::int32_t v = 0;
            if (hub_detail::parseIntField(rep, "relay_state", v) || hub_detail::parseIntField(rep, "on_off", v)) res.on = v != 0;
            else ok = false;
            if (ok && hub_detail::parseIntField(rep, "brightness", v) && v >= 0 && v <= 100) {
                res.has_level = true; res.level = (v * 255 + 50) / 100;
            }
        }
        std::free(rep);
        return ok;
    }
#endif
#if defined(HAUS_DRV_SONOFF) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_SONOFF_LAN: {
        char out[384]{};
        if (!sonoffHttpEx(t.policy, t.addr, "/zeroconf/info", t.stable_id, "{}",
                          t.has_credential ? t.credential : nullptr, t.credential_len, 1500U, out, sizeof out))
            return false;
        if (t.channel > 0U) {
            // Multi-channel /zeroconf/info returns "switches":[{"switch":"on","outlet":0},...]
            char needle[24]{};
            std::snprintf(needle, sizeof needle, "\"outlet\":%u", static_cast<unsigned>(t.channel - 1U));
            const std::string_view sv(out);
            const std::size_t pos = sv.find(needle);
            if (pos != std::string_view::npos) {
                const std::size_t objStart = sv.rfind('{', pos);
                const std::size_t objEnd = sv.find('}', pos);
                if (objStart != std::string_view::npos && objEnd != std::string_view::npos && objEnd > objStart) {
                    const std::string_view elem = sv.substr(objStart, objEnd - objStart + 1U);
                    if (const auto chSw = lan::detail::text(elem, "switch")) {
                        res.on = (*chSw == "on");
                        return true;
                    }
                }
            }
            return false;
        }
        const auto sw = lan::detail::text(out, "switch");
        if (!sw) return false;
        res.on = (*sw == "on");
        return true;
    }
#endif
#if defined(HAUS_DRV_BROADLINK) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_BROADLINK: return broadlinkSpOp(t.policy, t.addr, t.stable_id, false, false, 1500U, res.on);
#endif
#if defined(HAUS_DRV_HOMEWIZARD) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_HOMEWIZARD: {
        const bool okP = haus_homewizard_read_power(&t.policy, &t.addr, 1500U, &res.power);
        if (okP) res.has_power = true;
        if (t.channel > 0U) {
            bool on = false, hl = false; std::int32_t lv = 0;
            if (hub_detail::pollHttpOnOff(t.policy, t.addr, "/api/v1/state", "power_on", "", on, hl, lv)) {
                res.on = on;
                res.extra_props[0] = HAUS_PROP_ON_OFF; res.extra_vals[0] = on ? 1 : 0;
                res.extra_count = 1U;
                if (okP) { res.extra_props[1] = HAUS_PROP_POWER_W; res.extra_vals[1] = res.power; res.extra_count = 2U; }
                return true;
            }
        }
        return okP;
    }
#endif
#if defined(HAUS_DRV_BLEBOX) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_BLEBOX: {
        bool hl = false; std::int32_t lv = 0;
        return hub_detail::pollHttpOnOff(t.policy, t.addr, "/api/relay/state", "state", "", res.on, hl, lv);
    }
#endif
#if defined(HAUS_DRV_ECHONET) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_ECHONET: {
        std::uint8_t deoj[3]{}; echonetDeoj(t.stable_id, deoj);
        const std::uint16_t tid = static_cast<std::uint16_t>(nextSeq() & 0xFFFFU);
        std::array<std::uint8_t, 16> tx{};
        const std::size_t n = lan::echonetFrame(tx, tid, deoj, 0x62U, 0x80U, {});
        std::array<std::uint8_t, 64> rx{}; std::size_t rlen = 0U;
        if (n == 0U || !udpExchange(t.policy, t.addr, {tx.data(), n}, 1500U, rx, rlen) ||
            rlen < 15U || rx[0] != 0x10U || rx[1] != 0x81U || rx[10] != 0x72U || rx[12] != 0x80U || rx[13] < 1U ||
            rx[2] != static_cast<std::uint8_t>(tid >> 8U) || rx[3] != static_cast<std::uint8_t>(tid & 0xFFU))
            return false;
        res.on = (rx[14] == 0x30U);
        return rx[14] == 0x30U || rx[14] == 0x31U;
    }
#endif
#if defined(HAUS_DRV_XIAOMI) || defined(HAUS_DRV_ALL)
    case HAUS_PROTO_XIAOMI_MIOT: {
        if (!t.has_credential || t.credential_len != 16U) return false;
        char req[96]{}, rep[256]{};
        const int n = std::snprintf(req, sizeof req, "{\"id\":%u,\"method\":\"get_prop\",\"params\":[\"power\"]}",
                                    static_cast<unsigned>(nextSeq() & 0xFFFFU));
        if (n <= 0 || !xiaomiMiioRpc(t.policy, t.addr, t.credential, {req, static_cast<std::size_t>(n)}, 1500U, rep, sizeof rep))
            return false;
        if (wire::find(rep, "\"on\"") != wire::npos) { res.on = true; return true; }
        if (wire::find(rep, "\"off\"") != wire::npos) { res.on = false; return true; }
        return false;
    }
#endif
    default: return false;
    }
}

} // namespace haus::lan_ext
