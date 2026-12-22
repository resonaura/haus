/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Real loopback UDP/TCP/HTTP protocol peers for all 12 regional LAN drivers (Wave 2G.2 §8).
 * Exercises wire framing, encryption, session-key negotiation, and malformed-frame rejection.
 */

#pragma once

#include "haus/net/lan/drivers.hpp"

#include <arpa/inet.h>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <functional>
#include <netinet/in.h>
#include <poll.h>
#include <string>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <vector>

namespace lant {

struct UdpPeer {
    int fd = -1;
    uint16_t port = 0U;
    std::atomic<bool> stop{false};
    std::thread th;
    std::function<void(int, const sockaddr_in &, const uint8_t *, size_t)> handler;

    void start(std::function<void(int, const sockaddr_in &, const uint8_t *, size_t)> fn) {
        handler = std::move(fn);
        fd = ::socket(AF_INET, SOCK_DGRAM, 0);
        sockaddr_in sa{}; sa.sin_family = AF_INET; sa.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        ::bind(fd, reinterpret_cast<sockaddr *>(&sa), sizeof sa);
        socklen_t sl = sizeof sa; ::getsockname(fd, reinterpret_cast<sockaddr *>(&sa), &sl);
        port = ntohs(sa.sin_port);
        th = std::thread([this] {
            uint8_t buf[1024];
            while (!stop.load(std::memory_order_relaxed)) {
                pollfd pfd{fd, POLLIN, 0};
                if (::poll(&pfd, 1, 20) <= 0) continue;
                sockaddr_in src{}; socklen_t al = sizeof src;
                const ssize_t n = ::recvfrom(fd, buf, sizeof buf, 0, reinterpret_cast<sockaddr *>(&src), &al);
                if (n > 0) handler(fd, src, buf, static_cast<size_t>(n));
            }
        });
    }
    void join() {
        stop.store(true);
        if (th.joinable()) th.join();
        if (fd >= 0) { ::close(fd); fd = -1; }
    }
    ~UdpPeer() { join(); }
};

struct TcpPeer {
    int fd = -1;
    uint16_t port = 0U;
    std::atomic<bool> stop{false};
    std::thread th;
    std::function<void(int)> handler;

    void start(std::function<void(int)> fn) {
        handler = std::move(fn);
        fd = ::socket(AF_INET, SOCK_STREAM, 0);
        int yes = 1; ::setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof yes);
        sockaddr_in sa{}; sa.sin_family = AF_INET; sa.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        ::bind(fd, reinterpret_cast<sockaddr *>(&sa), sizeof sa);
        socklen_t sl = sizeof sa; ::getsockname(fd, reinterpret_cast<sockaddr *>(&sa), &sl);
        port = ntohs(sa.sin_port);
        ::listen(fd, 8);
        th = std::thread([this] {
            while (!stop.load(std::memory_order_relaxed)) {
                pollfd pfd{fd, POLLIN, 0};
                if (::poll(&pfd, 1, 20) <= 0) continue;
                const int c = ::accept(fd, nullptr, nullptr);
                if (c < 0) continue;
                timeval ctv{}; ctv.tv_sec = 1;
                ::setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, &ctv, sizeof ctv);
                handler(c);
                ::close(c);
            }
        });
    }
    void join() {
        stop.store(true);
        if (th.joinable()) th.join();
        if (fd >= 0) { ::close(fd); fd = -1; }
    }
    ~TcpPeer() { join(); }
};

inline void sendHttp(int c, int code, const std::string &body) {
    const std::string hdr = "HTTP/1.1 " + std::to_string(code) + " OK\r\nContent-Type: application/json\r\nContent-Length: " +
                            std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body;
    (void)::send(c, hdr.data(), hdr.size(), 0);
}

inline std::string readAllHttp(int c) {
    std::string out;
    char buf[1024]{};
    size_t hdrEnd = std::string::npos, need = 0U;
    for (;;) {
        const ssize_t n = ::recv(c, buf, sizeof buf, 0);
        if (n <= 0) break;
        out.append(buf, static_cast<size_t>(n));
        if (hdrEnd == std::string::npos) {
            hdrEnd = out.find("\r\n\r\n");
            if (hdrEnd != std::string::npos) {
                const auto cl = out.find("Content-Length:");
                if (cl != std::string::npos && cl < hdrEnd)
                    need = static_cast<size_t>(std::strtoul(out.c_str() + cl + 15U, nullptr, 10));
            }
        }
        if (hdrEnd != std::string::npos && out.size() >= hdrEnd + 4U + need) break;
    }
    return out;
}

// Tuya LAN v3.4 (55AA) & v3.5 (6699) peer with real 0x03/0x04/0x05 session-key negotiation & optional MITM tamper.
struct TuyaPeer {
    TcpPeer srv;
    uint8_t key[16]{};
    uint8_t ver = 34U;
    std::atomic<bool> on{false};
    std::atomic<bool> badHmac{false};
    std::atomic<uint32_t> cmds{0U};

    void start(uint8_t protoVer, const uint8_t k[16]) {
        ver = protoVer;
        std::memcpy(key, k, 16U);
        srv.start([this](int c) {
            uint8_t rx[1024]{}, tx[1024]{}, dec[1024]{}, rNonce[16]{};
            for (size_t i = 0U; i < 16U; ++i) rNonce[i] = static_cast<uint8_t>(0xA0U + i);
            uint8_t sKey[16]{};
            std::memcpy(sKey, key, 16U);
            auto recvExact = [&](size_t need, uint8_t *dst) -> bool {
                size_t g = 0U;
                while (g < need) {
                    const ssize_t n = ::recv(c, dst + g, need - g, 0);
                    if (n <= 0) return false;
                    g += static_cast<size_t>(n);
                }
                return true;
            };
            for (int msg = 0; msg < 4; ++msg) {
                if (ver == 35U) {
                    if (!recvExact(18U, rx)) break;
                    const uint32_t cmd = haus::tuya::detail::be32({rx + 10U, 4U});
                    const uint32_t blen = haus::tuya::detail::be32({rx + 14U, 4U});
                    if (blen < 28U || blen > sizeof rx - 22U || !recvExact(blen + 4U, rx + 18U)) break;
                    const uint8_t *useKey = (cmd == 0x03U || cmd == 0x05U) ? key : sKey;
                    const size_t ctLen = blen - 28U;
                    if (!haus_platform_aes128_gcm_open(useKey, rx + 18U, rx + 4U, 14U, rx + 30U, ctLen, rx + 30U + ctLen, dec)) break;
                    uint8_t iv[12]{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, static_cast<uint8_t>(msg)};
                    if (cmd == 0x03U && ctLen >= 16U) {
                        uint8_t lNonce[16]{}; std::memcpy(lNonce, dec, 16U);
                        auto h = haus::crypto::hmac(haus::tuya::Key{key, 16U}, std::span<const uint8_t>(lNonce, 16U));
                        if (badHmac.load()) h[0] ^= 0xFFU;
                        uint8_t rep[52]{}; std::memcpy(rep + 4U, rNonce, 16U); std::memcpy(rep + 20U, h.data(), 32U);
                        const size_t n = haus::lan_ext::tuyaPack6699(1U, 0x04U, rep, key, iv, tx);
                        (void)::send(c, tx, n, 0);
                        uint8_t xr[16]{}, tag[16]{};
                        for (size_t i = 0U; i < 16U; ++i) xr[i] = static_cast<uint8_t>(lNonce[i] ^ rNonce[i]);
                        (void)haus_platform_aes128_gcm_seal(key, lNonce, nullptr, 0U, xr, 16U, sKey, tag);
                    } else if (cmd == 0x05U) {
                        continue;
                    } else {
                        const std::string body(reinterpret_cast<const char *>(dec), ctLen);
                        if (body.find("true") != std::string::npos) on.store(true);
                        else if (body.find("false") != std::string::npos) on.store(false);
                        cmds.fetch_add(1U);
                        const std::string j = std::string("{\"dps\":{\"1\":") + (on.load() ? "true" : "false") + "}}";
                        std::vector<uint8_t> rep(4U + j.size(), 0U);
                        std::memcpy(rep.data() + 4U, j.data(), j.size());
                        const size_t n = haus::lan_ext::tuyaPack6699(2U, cmd, rep, sKey, iv, tx);
                        (void)::send(c, tx, n, 0);
                    }
                } else {
                    if (!recvExact(16U, rx)) break;
                    const uint32_t cmd = haus::tuya::detail::be32({rx + 8U, 4U});
                    const uint32_t blen = haus::tuya::detail::be32({rx + 12U, 4U});
                    const size_t tail = ver == 34U ? 32U : 4U;
                    if (blen < tail + 4U || blen > sizeof rx - 16U || !recvExact(blen, rx + 16U)) break;
                    const uint8_t *useKey = (cmd == 0x03U || cmd == 0x05U || ver == 33U) ? key : sKey;
                    const size_t at = 16U + blen - 4U - tail;
                    size_t ctOff = 16U;
                    if (ver == 33U && at >= 31U && rx[16] == '3' && rx[17] == '.' && rx[18] == '3') ctOff = 31U;
                    const size_t ctLen = at - ctOff;
                    if (ctLen == 0U || (ctLen % 16U) != 0U || !haus_platform_aes128_ecb(false, useKey, rx + ctOff, ctLen, dec)) break;
                    size_t pl = haus::lan_ext::pkcs7Unpad(dec, ctLen);
                    size_t pOff = 0U;
                    if (pl >= 15U && dec[0] == '3' && dec[1] == '.' && (dec[2] == '3' || dec[2] == '4')) pOff = 15U;
                    const uint8_t *payPtr = dec + pOff;
                    const size_t payLen = pl - pOff;
                    auto sendDev55AA = [&](uint32_t rcmd, const uint8_t *data, size_t dlen, const uint8_t *rk) {
                        uint8_t enc[512]{};
                        const size_t cl = haus::lan_ext::pkcs7Pad(data, dlen, enc, sizeof enc);
                        (void)haus_platform_aes128_ecb(true, rk, enc, cl, enc);
                        const size_t tot = 20U + cl + tail + 4U;
                        haus::tuya::detail::be32({tx, 4U}, haus::tuya::kPrefix);
                        haus::tuya::detail::be32({tx + 4U, 4U}, 1U);
                        haus::tuya::detail::be32({tx + 8U, 4U}, rcmd);
                        haus::tuya::detail::be32({tx + 12U, 4U}, static_cast<uint32_t>(tot - 16U));
                        std::memset(tx + 16U, 0, 4U); // clear retcode=0
                        std::memcpy(tx + 20U, enc, cl);
                        const size_t mPos = 20U + cl;
                        if (ver == 34U) haus::crypto::hmac(haus::tuya::Key{rk, 16U}, {tx, mPos}, std::span<uint8_t, 32>{tx + mPos, 32U});
                        else haus::tuya::detail::be32({tx + mPos, 4U}, haus::tuya::crc32({tx, mPos}));
                        haus::tuya::detail::be32({tx + mPos + tail, 4U}, haus::tuya::kSuffix);
                        (void)::send(c, tx, tot, 0);
                    };
                    if (ver == 34U && cmd == 0x03U && payLen >= 16U) {
                        uint8_t lNonce[16]{}; std::memcpy(lNonce, payPtr, 16U);
                        auto h = haus::crypto::hmac(haus::tuya::Key{key, 16U}, std::span<const uint8_t>(lNonce, 16U));
                        if (badHmac.load()) h[0] ^= 0xFFU;
                        uint8_t rep[48]{}; std::memcpy(rep, rNonce, 16U); std::memcpy(rep + 16U, h.data(), 32U);
                        sendDev55AA(0x04U, rep, sizeof rep, key);
                        uint8_t xr[16]{};
                        for (size_t i = 0U; i < 16U; ++i) xr[i] = static_cast<uint8_t>(lNonce[i] ^ rNonce[i]);
                        (void)haus_platform_aes128_ecb(true, key, xr, 16U, sKey);
                    } else if (ver == 34U && cmd == 0x05U) {
                        continue;
                    } else {
                        const std::string body(reinterpret_cast<const char *>(payPtr), payLen);
                        if (body.find("true") != std::string::npos) on.store(true);
                        else if (body.find("false") != std::string::npos) on.store(false);
                        cmds.fetch_add(1U);
                        const std::string j = std::string("{\"dps\":{\"1\":") + (on.load() ? "true" : "false") + "}}";
                        sendDev55AA(cmd, reinterpret_cast<const uint8_t *>(j.data()), j.size(), useKey);
                    }
                }
            }
        });
    }
};

} // namespace lant
