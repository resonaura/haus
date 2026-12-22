/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Clean-room cryptographic LAN protocol helpers (GPL-3.0-or-later):
 * - Base64 + PKCS#7 AES-128-CBC (Sonoff encrypted LAN, Broadlink SP, Xiaomi miIO)
 * - Broadlink 0x0065 AES-128-CBC auth + 0x006a SP2/SP3/SP4 command & poll
 * - Xiaomi miIO UDP 54321 hello + MD5/AES-128-CBC local RPC (zero proprietary code)
 * - Fail-closed Tuya LAN v3.4 (0x03/0x04/0x05 session key) & v3.5 0x6699 AES-128-GCM
 */

#pragma once

#include "haus/crypto/secure.hpp"
#include "haus/crypto/sha256.hpp"
#include "haus/net/http.h"
#include "haus/net/lan.h"
#include "haus/net/lan.hpp"
#include "haus/net/tuya.h"
#include "haus/net/tuya.hpp"
#include "haus/platform/crypto.h"
#include "haus/platform/entropy.h"
#include "haus/platform/net.h"

#include <array>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::lan_ext {

inline std::atomic<std::uint32_t> gSeqCounter{1U};
inline std::uint32_t nextSeq() { return gSeqCounter.fetch_add(1U, std::memory_order_relaxed); }

inline std::size_t b64Encode(std::span<const std::uint8_t> in, char *out, std::size_t cap) {
    static constexpr char kTab[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const std::size_t need = ((in.size() + 2U) / 3U) * 4U;
    if (need + 1U > cap) return 0U;
    std::size_t oi = 0U;
    for (std::size_t i = 0U; i < in.size(); i += 3U) {
        const std::uint32_t a = in[i];
        const std::uint32_t b = (i + 1U < in.size()) ? in[i + 1U] : 0U;
        const std::uint32_t c = (i + 2U < in.size()) ? in[i + 2U] : 0U;
        const std::uint32_t v = (a << 16U) | (b << 8U) | c;
        out[oi++] = kTab[(v >> 18U) & 0x3FU];
        out[oi++] = kTab[(v >> 12U) & 0x3FU];
        out[oi++] = (i + 1U < in.size()) ? kTab[(v >> 6U) & 0x3FU] : '=';
        out[oi++] = (i + 2U < in.size()) ? kTab[v & 0x3FU] : '=';
    }
    out[oi] = '\0';
    return oi;
}

inline std::size_t b64Decode(std::string_view in, std::uint8_t *out, std::size_t cap) {
    auto val = [](char c) -> int {
        if (c >= 'A' && c <= 'Z') return c - 'A';
        if (c >= 'a' && c <= 'z') return c - 'a' + 26;
        if (c >= '0' && c <= '9') return c - '0' + 52;
        if (c == '+') return 62;
        if (c == '/') return 63;
        return -1;
    };
    if (in.empty() || (in.size() & 3U) != 0U) return 0U;
    std::size_t oi = 0U;
    for (std::size_t i = 0U; i < in.size(); i += 4U) {
        const int a = val(in[i]), b = val(in[i + 1U]);
        const int c = in[i + 2U] == '=' ? -2 : val(in[i + 2U]);
        const int d = in[i + 3U] == '=' ? -2 : val(in[i + 3U]);
        if (a < 0 || b < 0 || c == -1 || d == -1 || (c == -2 && d != -2)) return 0U;
        if ((c == -2 || d == -2) && i + 4U != in.size()) return 0U;
        const std::uint32_t v = (static_cast<std::uint32_t>(a) << 18U) | (static_cast<std::uint32_t>(b) << 12U) |
                                (c >= 0 ? static_cast<std::uint32_t>(c) << 6U : 0U) |
                                (d >= 0 ? static_cast<std::uint32_t>(d) : 0U);
        if (oi >= cap) return 0U;
        out[oi++] = static_cast<std::uint8_t>((v >> 16U) & 0xFFU);
        if (c >= 0) { if (oi >= cap) return 0U; out[oi++] = static_cast<std::uint8_t>((v >> 8U) & 0xFFU); }
        if (d >= 0) { if (oi >= cap) return 0U; out[oi++] = static_cast<std::uint8_t>(v & 0xFFU); }
    }
    return oi;
}

inline std::size_t pkcs7Pad(const std::uint8_t *in, std::size_t len, std::uint8_t *out, std::size_t cap) {
    const std::size_t pad = 16U - (len % 16U);
    if (len > cap || pad > cap - len) return 0U;
    if (len > 0U && in != out) std::memcpy(out, in, len);
    std::memset(out + len, static_cast<int>(pad), pad);
    return len + pad;
}

inline std::size_t pkcs7Unpad(const std::uint8_t *in, std::size_t len) {
    if (len == 0U || (len % 16U) != 0U) return 0U;
    const std::uint8_t pad = in[len - 1U];
    if (pad == 0U || pad > 16U || pad > len) return 0U;
    std::uint8_t diff = 0U;
    for (std::size_t i = 0U; i < pad; ++i) diff |= static_cast<std::uint8_t>(in[len - 1U - i] ^ pad);
    return diff == 0U ? (len - pad) : 0U;
}

inline bool udpExchange(const haus_net_policy_t &policy, const haus_net_addr_t &addr,
                        std::span<const std::uint8_t> tx, std::uint32_t timeoutMs,
                        std::span<std::uint8_t> rx, std::size_t &outLen) {
    outLen = 0U;
    if (tx.empty() || addr.family != HAUS_ADDR_IPV4 || addr.port == 0U ||
        !haus_net_policy_check(&policy, &addr, HAUS_NET_CAP_HTTP))
        return false;
    const haus_socket_t fd = haus_platform_udp_open(&addr, timeoutMs);
    if (!haus_socket_valid(fd)) return false;
    bool ok = false;
    if (haus_platform_udp_send(fd, &addr, tx.data(), tx.size()) == static_cast<int>(tx.size())) {
        if (rx.empty()) ok = true;
        else {
            const int n = haus_platform_udp_recv(fd, rx.data(), rx.size());
            if (n > 0) { outLen = static_cast<std::size_t>(n); ok = true; }
        }
    }
    haus_platform_close(fd);
    return ok;
}

inline bool parseMac6(std::string_view s, std::uint8_t out[6]) {
    std::memset(out, 0, 6U);
    std::size_t n = 0U;
    std::uint8_t nibs[12]{};
    for (const char c : s) {
        if (c == ':' || c == '-' || c == '_') continue;
        const int v = (c >= '0' && c <= '9') ? (c - '0') : (c >= 'a' && c <= 'f') ? (c - 'a' + 10)
                      : (c >= 'A' && c <= 'F') ? (c - 'A' + 10) : -1;
        if (v < 0 || n >= 12U) return false;
        nibs[n++] = static_cast<std::uint8_t>(v);
    }
    if (n != 12U) return false;
    for (std::size_t i = 0U; i < 6U; ++i) out[i] = static_cast<std::uint8_t>((nibs[2U * i] << 4U) | nibs[2U * i + 1U]);
    return true;
}

/* ==================== Broadlink (UDP 80, AES-128-CBC 0x0065 Auth + 0x006a SP) ==================== */
#if defined(HAUS_DRV_BROADLINK) || defined(HAUS_DRV_ALL)
inline constexpr std::array<std::uint8_t, 16> kBlInitKey = {
    0x09, 0x76, 0x28, 0x34, 0x3f, 0xe9, 0x9e, 0x23, 0x76, 0x5c, 0x15, 0x13, 0xac, 0xcf, 0x8b, 0x02};
inline constexpr std::array<std::uint8_t, 16> kBlInitIv = {
    0x56, 0x2e, 0x17, 0x99, 0x6d, 0x09, 0x3d, 0x28, 0xdd, 0xb3, 0xba, 0x69, 0x5a, 0x2e, 0x6f, 0x58};

inline std::uint16_t blChecksum(std::span<const std::uint8_t> data) {
    std::uint32_t s = 0xBEAFU;
    for (const std::uint8_t b : data) s += b;
    return static_cast<std::uint16_t>(s & 0xFFFFU);
}

inline bool blMagicOk(std::span<const std::uint8_t> rx, std::uint16_t wantCount) {
    static constexpr std::uint8_t kHdr[8] = {0x5AU, 0xA5U, 0xAAU, 0x55U, 0x5AU, 0xA5U, 0xAAU, 0x55U};
    if (rx.size() < 56U + 16U || std::memcmp(rx.data(), kHdr, 8U) != 0) return false;
    if (rx[0x22] != 0U || rx[0x23] != 0U) return false;
    const std::uint16_t gotCount = static_cast<std::uint16_t>(rx[0x28] | (rx[0x29] << 8U));
    return gotCount == wantCount;
}

inline std::size_t blPack(std::uint16_t cmd, std::uint16_t count, const std::uint8_t mac[6],
                          const std::uint8_t devId[4], const std::uint8_t key[16],
                          std::span<const std::uint8_t> plain, std::span<std::uint8_t> out) {
    const std::size_t paddedLen = ((plain.size() + 15U) / 16U) * 16U;
    if (paddedLen > out.size() || 56U > out.size() - paddedLen) return 0U;
    std::memset(out.data(), 0, 56U + paddedLen);
    out[0x00] = 0x5AU; out[0x01] = 0xA5U; out[0x02] = 0xAAU; out[0x03] = 0x55U;
    out[0x04] = 0x5AU; out[0x05] = 0xA5U; out[0x06] = 0xAAU; out[0x07] = 0x55U;
    out[0x24] = 0x2AU; out[0x25] = 0x27U;
    out[0x26] = static_cast<std::uint8_t>(cmd & 0xFFU);
    out[0x27] = static_cast<std::uint8_t>(cmd >> 8U);
    out[0x28] = static_cast<std::uint8_t>(count & 0xFFU);
    out[0x29] = static_cast<std::uint8_t>(count >> 8U);
    for (std::size_t i = 0U; i < 6U; ++i) out[0x2A + i] = mac[5U - i];
    std::memcpy(out.data() + 0x30, devId, 4U);
    if (!plain.empty()) std::memcpy(out.data() + 56U, plain.data(), plain.size());
    const std::uint16_t psum = blChecksum(std::span<const std::uint8_t>(out.data() + 56U, paddedLen));
    out[0x34] = static_cast<std::uint8_t>(psum & 0xFFU);
    out[0x35] = static_cast<std::uint8_t>(psum >> 8U);
    if (paddedLen > 0U && !haus_platform_aes128_cbc(true, key, kBlInitIv.data(), out.data() + 56U, paddedLen, out.data() + 56U))
        return 0U;
    const std::uint16_t full = blChecksum(std::span<const std::uint8_t>(out.data(), 56U + paddedLen));
    out[0x20] = static_cast<std::uint8_t>(full & 0xFFU);
    out[0x21] = static_cast<std::uint8_t>(full >> 8U);
    return 56U + paddedLen;
}

inline bool broadlinkSpOp(const haus_net_policy_t &policy, const haus_net_addr_t &addr, std::string_view stableId,
                          bool isSet, bool on, std::uint32_t timeoutMs, bool &outOn) {
    struct Scratch { std::uint8_t authPlain[80], tx[160], rx[160], dec[112], devKey[16]; };
    auto *sc = static_cast<Scratch *>(std::calloc(1U, sizeof(Scratch)));
    if (!sc) return false;
    std::uint8_t mac[6]{}, devId[4]{};
    (void)parseMac6(stableId, mac);
    sc->authPlain[0x1E] = 0x01U; sc->authPlain[0x2D] = 0x01U;
    std::memcpy(sc->authPlain + 0x30, "haus", 4U);
    const std::uint16_t seq = static_cast<std::uint16_t>(nextSeq() & 0xFFFFU);
    const std::size_t alen = blPack(0x0065U, seq, mac, devId, kBlInitKey.data(), sc->authPlain, sc->tx);
    std::size_t rlen = 0U;
    bool res = false;
    if (alen > 0U && udpExchange(policy, addr, {sc->tx, alen}, timeoutMs, sc->rx, rlen) &&
        rlen >= 56U + 32U && blMagicOk({sc->rx, rlen}, seq)) {
        const std::size_t encLen = ((rlen - 56U) / 16U) * 16U;
        if (encLen >= 32U && encLen <= sizeof sc->dec &&
            haus_platform_aes128_cbc(false, kBlInitKey.data(), kBlInitIv.data(), sc->rx + 56U, encLen, sc->dec)) {
            std::memcpy(devId, sc->dec, 4U);
            std::memcpy(sc->devKey, sc->dec + 4U, 16U);
            std::uint8_t cmdPlain[16]{};
            cmdPlain[0] = isSet ? 0x02U : 0x01U;
            if (isSet) cmdPlain[4] = on ? 0x01U : 0x00U;
            const std::uint16_t seq2 = static_cast<std::uint16_t>(seq + 1U);
            const std::size_t clen = blPack(0x006AU, seq2, mac, devId, sc->devKey, cmdPlain, sc->tx);
            rlen = 0U;
            if (clen > 0U && udpExchange(policy, addr, {sc->tx, clen}, timeoutMs, sc->rx, rlen) &&
                blMagicOk({sc->rx, rlen}, seq2)) {
                const std::size_t cl = ((rlen - 56U) / 16U) * 16U;
                if (cl >= 16U && cl <= sizeof sc->dec &&
                    haus_platform_aes128_cbc(false, sc->devKey, kBlInitIv.data(), sc->rx + 56U, cl, sc->dec)) {
                    outOn = isSet ? on : (sc->dec[4] != 0U);
                    res = true;
                }
            }
        }
    }
    crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(sc), sizeof(Scratch)));
    std::free(sc);
    return res;
}
#endif

/* ==================== Xiaomi miIO (UDP 54321, Clean-Room MD5 + AES-128-CBC) ==================== */
#if defined(HAUS_DRV_XIAOMI) || defined(HAUS_DRV_ALL)
inline bool xiaomiMiioRpc(const haus_net_policy_t &policy, const haus_net_addr_t &addr, const std::uint8_t token16[16],
                          std::string_view jsonReq, std::uint32_t timeoutMs, char *outJson, std::size_t outCap) {
    if (!token16 || jsonReq.empty() || jsonReq.size() > 320U) return false;
    struct Scratch { std::uint8_t pkt[384], rx[512], dec[480], key[16], iv[16]; };
    auto *sc = static_cast<Scratch *>(std::calloc(1U, sizeof(Scratch)));
    if (!sc) return false;
    std::array<std::uint8_t, 32> hello{}, hrx{};
    lan::xiaomiHello(hello);
    std::size_t hlen = 0U;
    bool ok = false;
    if (udpExchange(policy, addr, hello, timeoutMs, hrx, hlen) && hlen >= 32U && hrx[0] == 0x21U && hrx[1] == 0x31U) {
        const haus_platform_part_t pKey[1] = {{token16, 16U}};
        const haus_platform_part_t pIv[2] = {{sc->key, 16U}, {token16, 16U}};
        const std::size_t ctLen = pkcs7Pad(reinterpret_cast<const std::uint8_t *>(jsonReq.data()), jsonReq.size(),
                                           sc->pkt + 32U, sizeof sc->pkt - 32U);
        if (haus_platform_md5(pKey, 1U, sc->key) && haus_platform_md5(pIv, 2U, sc->iv) && ctLen > 0U &&
            haus_platform_aes128_cbc(true, sc->key, sc->iv, sc->pkt + 32U, ctLen, sc->pkt + 32U)) {
            const std::uint16_t tot = static_cast<std::uint16_t>(32U + ctLen);
            sc->pkt[0] = 0x21U; sc->pkt[1] = 0x31U;
            sc->pkt[2] = static_cast<std::uint8_t>(tot >> 8U); sc->pkt[3] = static_cast<std::uint8_t>(tot & 0xFFU);
            std::memcpy(sc->pkt + 8U, hrx.data() + 8U, 4U);
            const std::uint32_t stamp = ((std::uint32_t{hrx[12]} << 24U) | (std::uint32_t{hrx[13]} << 16U) |
                                         (std::uint32_t{hrx[14]} << 8U) | hrx[15]) + 1U;
            sc->pkt[12] = static_cast<std::uint8_t>(stamp >> 24U); sc->pkt[13] = static_cast<std::uint8_t>(stamp >> 16U);
            sc->pkt[14] = static_cast<std::uint8_t>(stamp >> 8U); sc->pkt[15] = static_cast<std::uint8_t>(stamp & 0xFFU);
            const haus_platform_part_t pMac[3] = {{sc->pkt, 16U}, {token16, 16U}, {sc->pkt + 32U, ctLen}};
            std::size_t rlen = 0U;
            if (haus_platform_md5(pMac, 3U, sc->pkt + 16U) &&
                udpExchange(policy, addr, {sc->pkt, tot}, timeoutMs, sc->rx, rlen) &&
                rlen >= 48U && sc->rx[0] == 0x21U && sc->rx[1] == 0x31U &&
                std::memcmp(sc->rx + 8U, hrx.data() + 8U, 4U) == 0) {
                const std::uint16_t rtot = static_cast<std::uint16_t>((sc->rx[2] << 8U) | sc->rx[3]);
                if (rtot >= 48U && rtot <= rlen && ((rtot - 32U) % 16U) == 0U) {
                    std::uint8_t want[16]{};
                    const std::size_t dlen = rtot - 32U;
                    const haus_platform_part_t vMac[3] = {{sc->rx, 16U}, {token16, 16U}, {sc->rx + 32U, dlen}};
                    if (haus_platform_md5(vMac, 3U, want) &&
                        crypto::equal(std::span<const std::uint8_t>(want, 16U), std::span<const std::uint8_t>(sc->rx + 16U, 16U)) &&
                        dlen <= sizeof sc->dec && haus_platform_aes128_cbc(false, sc->key, sc->iv, sc->rx + 32U, dlen, sc->dec)) {
                        const std::size_t plen = pkcs7Unpad(sc->dec, dlen);
                        if (plen > 0U && (!outJson || plen < outCap)) {
                            if (outJson && outCap > 0U) { std::memcpy(outJson, sc->dec, plen); outJson[plen] = '\0'; }
                            ok = true;
                        }
                    }
                }
            }
        }
    }
    crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(sc), sizeof(Scratch)));
    std::free(sc);
    return ok;
}
#endif

/* ==================== Tuya LAN v3.4 (Fail-Closed Session Key) & v3.5 0x6699 GCM ==================== */
#if defined(HAUS_DRV_TUYA_LAN) || defined(HAUS_DRV_ALL)
struct TuyaAesEcb {
    bool operator()(bool enc, tuya::Key k, tuya::Bytes in, std::span<std::uint8_t> out) const {
        return in.size() == out.size() && haus_platform_aes128_ecb(enc, k.data(), in.data(), in.size(), out.data());
    }
};

inline bool tuyaRecvFrame55AA(haus_socket_t fd, std::span<std::uint8_t> buf, std::size_t &outLen) {
    std::size_t got = 0U; std::uint64_t exp = 0U;
    while (got < buf.size() && (exp == 0U || got < exp)) {
        const int n = haus_net_recv_some(fd, nullptr, buf.data() + got, buf.size() - got);
        if (n <= 0) break;
        got += static_cast<std::size_t>(n);
        if (exp == 0U) exp = tuya::expected(buf.first(got));
    }
    if (exp == 0U || got < exp || exp > buf.size()) return false;
    outLen = static_cast<std::size_t>(exp);
    return true;
}

inline std::size_t tuyaPackV34Client(std::uint32_t seq, std::uint32_t cmd, std::span<const std::uint8_t> payload,
                                     const std::uint8_t key16[16], bool addHdr, std::span<std::uint8_t> out) {
    const std::size_t plain = (addHdr ? tuya::kHeader : 0U) + payload.size();
    const std::size_t pad = 16U - (plain % 16U);
    const std::size_t total = 16U + plain + pad + 32U + 4U;
    if (total > out.size()) return 0U;
    tuya::detail::be32(out.subspan(0U, 4U), tuya::kPrefix);
    tuya::detail::be32(out.subspan(4U, 4U), seq);
    tuya::detail::be32(out.subspan(8U, 4U), cmd);
    tuya::detail::be32(out.subspan(12U, 4U), static_cast<std::uint32_t>(total - 16U));
    std::size_t at = 16U;
    if (addHdr) { tuya::detail::header(out.subspan(at), tuya::Version::k34); at += tuya::kHeader; }
    if (!payload.empty()) std::memcpy(out.data() + at, payload.data(), payload.size());
    at += payload.size();
    std::memset(out.data() + at, static_cast<int>(pad), pad);
    at += pad;
    if (!haus_platform_aes128_ecb(true, key16, out.data() + 16U, at - 16U, out.data() + 16U)) return 0U;
    crypto::hmac(tuya::Key{key16, 16U}, out.first(at), out.subspan(at).first<crypto::kDigestBytes>());
    at += crypto::kDigestBytes;
    tuya::detail::be32(out.subspan(at, 4U), tuya::kSuffix);
    return at + 4U;
}

inline bool tuyaExchangeV34(const haus_net_policy_t &policy, const haus_net_addr_t &addr, const std::uint8_t key16[16],
                            std::uint32_t cmd, std::string_view body, std::uint32_t timeoutMs, char *outJson, std::size_t outCap) {
    const haus_socket_t fd = haus_net_tcp_connect(&policy, &addr, HAUS_NET_CAP_HTTP, timeoutMs);
    if (!haus_socket_valid(fd)) return false;
    auto *frame = static_cast<std::uint8_t *>(std::calloc(1U, 1024U));
    auto *scratch = static_cast<std::uint8_t *>(std::calloc(1U, 1024U));
    if (!frame || !scratch) { std::free(frame); std::free(scratch); haus_platform_close(fd); return false; }
    std::span<std::uint8_t> fspan(frame, 1024U), sspan(scratch, 1024U);
    std::uint8_t lNonce[16]{}, sKey[16]{};
    bool ok = false, negotiated = false;
    std::uint32_t seq = nextSeq();
    if (haus_platform_entropy(lNonce, 16U)) {
        const std::size_t n3 = tuyaPackV34Client(seq++, 0x03U, lNonce, key16, false, fspan);
        std::size_t rlen = 0U;
        if (n3 > 0U && haus_net_send_all(fd, nullptr, frame, n3) && tuyaRecvFrame55AA(fd, fspan, rlen)) {
            const auto op = tuya::open(tuya::Version::k34, fspan.first(rlen), tuya::Key{key16, 16U}, sspan, TuyaAesEcb{});
            if (op && op->retcode == 0U && op->payload.size() >= 48U) {
                const auto rNonce = op->payload.first(16U), rHmac = op->payload.subspan(16U, 32U);
                const auto wantH = crypto::hmac(tuya::Key{key16, 16U}, std::span<const std::uint8_t>(lNonce, 16U));
                if (crypto::equal(wantH, rHmac)) {
                    const auto cHmac = crypto::hmac(tuya::Key{key16, 16U}, rNonce);
                    const std::size_t n5 = tuyaPackV34Client(seq++, 0x05U, cHmac, key16, false, fspan);
                    if (n5 > 0U && haus_net_send_all(fd, nullptr, frame, n5)) {
                        std::uint8_t xored[16]{};
                        for (std::size_t i = 0U; i < 16U; ++i) xored[i] = static_cast<std::uint8_t>(lNonce[i] ^ rNonce[i]);
                        negotiated = haus_platform_aes128_ecb(true, key16, xored, 16U, sKey);
                        crypto::zeroize(std::span<std::uint8_t>(xored, 16U));
                    }
                }
            }
        }
    }
    if (negotiated) {
        const bool hdr = (cmd == tuya::kControlNew || cmd == tuya::kControl);
        const std::size_t nc = tuyaPackV34Client(seq++, cmd,
                                                 {reinterpret_cast<const std::uint8_t *>(body.data()), body.size()},
                                                 sKey, hdr, fspan);
        std::size_t rlen = 0U;
        if (nc > 0U && haus_net_send_all(fd, nullptr, frame, nc) && tuyaRecvFrame55AA(fd, fspan, rlen)) {
            const auto op = tuya::open(tuya::Version::k34, fspan.first(rlen), tuya::Key{sKey, 16U}, sspan, TuyaAesEcb{});
            if (op && op->retcode == 0U && (!outJson || op->payload.size() < outCap)) {
                if (outJson && outCap > 0U) {
                    if (!op->payload.empty()) std::memcpy(outJson, op->payload.data(), op->payload.size());
                    outJson[op->payload.size()] = '\0';
                }
                ok = true;
            }
        }
    }
    crypto::zeroize(std::span<std::uint8_t>(sKey, 16U));
    crypto::zeroize(std::span<std::uint8_t>(lNonce, 16U));
    crypto::zeroize(sspan);
    std::free(frame); std::free(scratch);
    haus_platform_close(fd);
    return ok;
}

inline std::size_t tuyaPack6699(std::uint32_t seq, std::uint32_t cmd, std::span<const std::uint8_t> plain,
                                const std::uint8_t key16[16], const std::uint8_t iv12[12], std::span<std::uint8_t> out) {
    if (plain.size() > 900U || 18U + 12U + plain.size() + 16U + 4U > out.size()) return 0U;
    const std::size_t bodyLen = 12U + plain.size() + 16U;
    tuya::detail::be32(out.subspan(0U, 4U), 0x00006699U);
    out[4] = 0U; out[5] = 0U;
    tuya::detail::be32(out.subspan(6U, 4U), seq);
    tuya::detail::be32(out.subspan(10U, 4U), cmd);
    tuya::detail::be32(out.subspan(14U, 4U), static_cast<std::uint32_t>(bodyLen));
    std::memcpy(out.data() + 18U, iv12, 12U);
    if (!haus_platform_aes128_gcm_seal(key16, iv12, out.data() + 4U, 14U, plain.data(), plain.size(),
                                       out.data() + 30U, out.data() + 30U + plain.size()))
        return 0U;
    tuya::detail::be32(out.subspan(18U + bodyLen, 4U), 0x00009966U);
    return 18U + bodyLen + 4U;
}

inline bool tuyaOpen6699(std::span<const std::uint8_t> f, const std::uint8_t key16[16],
                         std::span<std::uint8_t> plainOut, std::uint32_t &outRc, std::size_t &outLen) {
    if (f.size() < 18U + 12U + 4U + 16U + 4U) return false;
    if (tuya::detail::be32(f.subspan(0U, 4U)) != 0x00006699U || tuya::detail::be32(f.last(4U)) != 0x00009966U) return false;
    const std::uint32_t blen = tuya::detail::be32(f.subspan(14U, 4U));
    if (blen < 32U || blen > f.size() - 22U || static_cast<std::size_t>(blen) + 22U != f.size()) return false;
    const std::size_t ctLen = static_cast<std::size_t>(blen) - 28U;
    if (ctLen > plainOut.size()) return false;
    if (!haus_platform_aes128_gcm_open(key16, f.data() + 18U, f.data() + 4U, 14U,
                                       f.data() + 30U, ctLen, f.data() + 30U + ctLen, plainOut.data()))
        return false;
    outRc = tuya::detail::be32(plainOut.subspan(0U, 4U));
    std::size_t off = 4U;
    if (ctLen >= 19U && plainOut[4] == '3' && plainOut[5] == '.' && plainOut[6] == '5') off = 19U;
    outLen = ctLen - off;
    if (outLen > 0U) std::memmove(plainOut.data(), plainOut.data() + off, outLen);
    return true;
}

inline bool tuyaExchangeV35(const haus_net_policy_t &policy, const haus_net_addr_t &addr, const std::uint8_t key16[16],
                            std::uint32_t cmd, std::string_view body, std::uint32_t timeoutMs, char *outJson, std::size_t outCap) {
    const haus_socket_t fd = haus_net_tcp_connect(&policy, &addr, HAUS_NET_CAP_HTTP, timeoutMs);
    if (!haus_socket_valid(fd)) return false;
    auto *frame = static_cast<std::uint8_t *>(std::calloc(1U, 1024U));
    auto *plain = static_cast<std::uint8_t *>(std::calloc(1U, 1024U));
    if (!frame || !plain) { std::free(frame); std::free(plain); haus_platform_close(fd); return false; }
    auto recv6699 = [&](std::size_t &rlen) -> bool {
        std::size_t got = 0U, exp = 0U;
        while (got < 1024U && (exp == 0U || got < exp)) {
            const int n = haus_net_recv_some(fd, nullptr, frame + got, 1024U - got);
            if (n <= 0) break;
            got += static_cast<std::size_t>(n);
            if (exp == 0U && got >= 18U) {
                const std::uint32_t bl = tuya::detail::be32({frame + 14U, 4U});
                if (bl < 28U || bl > 1024U - 22U) return false;
                exp = 22U + static_cast<std::size_t>(bl);
            }
        }
        if (exp == 0U || got < exp) return false;
        rlen = exp;
        return true;
    };
    std::uint8_t lNonce[16]{}, iv[12]{}, sKey[16]{};
    bool ok = false, negotiated = false;
    std::uint32_t seq = nextSeq();
    if (haus_platform_entropy(lNonce, 16U) && haus_platform_entropy(iv, 12U)) {
        const std::size_t n3 = tuyaPack6699(seq++, 0x03U, lNonce, key16, iv, {frame, 1024U});
        std::size_t rlen = 0U, plen = 0U; std::uint32_t rc = 1U;
        if (n3 > 0U && haus_net_send_all(fd, nullptr, frame, n3) && recv6699(rlen) &&
            tuyaOpen6699({frame, rlen}, key16, {plain, 1024U}, rc, plen) && rc == 0U && plen >= 48U) {
            const auto rNonce = std::span<const std::uint8_t>(plain, 16U);
            const auto rHmac = std::span<const std::uint8_t>(plain + 16U, 32U);
            const auto wantH = crypto::hmac(tuya::Key{key16, 16U}, std::span<const std::uint8_t>(lNonce, 16U));
            if (crypto::equal(wantH, rHmac) && haus_platform_entropy(iv, 12U)) {
                const auto cHmac = crypto::hmac(tuya::Key{key16, 16U}, rNonce);
                const std::size_t n5 = tuyaPack6699(seq++, 0x05U, cHmac, key16, iv, {frame, 1024U});
                if (n5 > 0U && haus_net_send_all(fd, nullptr, frame, n5)) {
                    std::uint8_t xored[16]{}, dummyTag[16]{};
                    for (std::size_t i = 0U; i < 16U; ++i) xored[i] = static_cast<std::uint8_t>(lNonce[i] ^ rNonce[i]);
                    negotiated = haus_platform_aes128_gcm_seal(key16, lNonce, nullptr, 0U, xored, 16U, sKey, dummyTag);
                    crypto::zeroize(std::span<std::uint8_t>(xored, 16U));
                }
            }
        }
    }
    if (negotiated && haus_platform_entropy(iv, 12U)) {
        std::size_t pOff = 0U;
        if (cmd == tuya::kControlNew || cmd == tuya::kControl) {
            std::memset(plain, 0, 15U); plain[0] = '3'; plain[1] = '.'; plain[2] = '5'; pOff = 15U;
        }
        if (pOff + body.size() <= 768U) {
            std::memcpy(plain + pOff, body.data(), body.size());
            const std::size_t nc = tuyaPack6699(seq++, cmd, {plain, pOff + body.size()}, sKey, iv, {frame, 1024U});
            std::size_t rlen = 0U, plen = 0U; std::uint32_t rc = 1U;
            if (nc > 0U && haus_net_send_all(fd, nullptr, frame, nc) && recv6699(rlen) &&
                tuyaOpen6699({frame, rlen}, sKey, {plain, 1024U}, rc, plen) && rc == 0U && (!outJson || plen < outCap)) {
                if (outJson && outCap > 0U) { if (plen > 0U) std::memcpy(outJson, plain, plen); outJson[plen] = '\0'; }
                ok = true;
            }
        }
    }
    crypto::zeroize(std::span<std::uint8_t>(sKey, 16U)); crypto::zeroize(std::span<std::uint8_t>(lNonce, 16U));
    crypto::zeroize(std::span<std::uint8_t>(plain, 1024U));
    std::free(frame); std::free(plain);
    haus_platform_close(fd);
    return ok;
}
#endif

} // namespace haus::lan_ext
