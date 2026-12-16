/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Network I/O over Winsock2 for Windows x64 and Windows ARM64 hosts. */

#include "haus/platform/net.h"

#ifdef _WIN32

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>

#include <climits>
#include <cstring>
#include <mutex>

static_assert(sizeof(haus_socket_t) == sizeof(SOCKET), "haus_socket_t width must match Winsock SOCKET");
static_assert(HAUS_INVALID_SOCKET == static_cast<haus_socket_t>(INVALID_SOCKET),
              "HAUS_INVALID_SOCKET must match Winsock INVALID_SOCKET");

namespace {

bool ensureWinsock() {
    static std::once_flag once;
    static bool ok = false;
    std::call_once(once, [] {
        WSADATA data{};
        ok = WSAStartup(MAKEWORD(2, 2), &data) == 0;
    });
    return ok;
}

int address(const haus_net_addr_t &addr, sockaddr_storage &out) {
    out = {};
    if (addr.family == HAUS_ADDR_IPV6) {
        auto &sin6 = reinterpret_cast<sockaddr_in6 &>(out);
        sin6.sin6_family = AF_INET6;
        sin6.sin6_port = htons(addr.port);
        sin6.sin6_scope_id = addr.scope_id;
        std::memcpy(&sin6.sin6_addr, addr.bytes, 16U);
        return static_cast<int>(sizeof sin6);
    }
    auto &sin = reinterpret_cast<sockaddr_in &>(out);
    sin.sin_family = AF_INET;
    sin.sin_port = htons(addr.port);
    std::memcpy(&sin.sin_addr, addr.bytes, 4U);
    return static_cast<int>(sizeof sin);
}

SOCKET socketFor(const haus_net_addr_t &addr, int type, uint32_t timeout_ms) {
    if (!ensureWinsock()) return INVALID_SOCKET;
    const SOCKET s = socket(addr.family == HAUS_ADDR_IPV6 ? AF_INET6 : AF_INET, type, 0);
    if (s == INVALID_SOCKET) return INVALID_SOCKET;
    const DWORD ms = static_cast<DWORD>(timeout_ms);
    (void)setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char *>(&ms), sizeof ms);
    if (type == SOCK_STREAM)
        (void)setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, reinterpret_cast<const char *>(&ms), sizeof ms);
    return s;
}

} // namespace

extern "C" {

haus_socket_t haus_platform_tcp_open(const haus_net_addr_t *addr, uint32_t timeout_ms) {
    if (addr == nullptr) return HAUS_INVALID_SOCKET;
    const SOCKET s = socketFor(*addr, SOCK_STREAM, timeout_ms);
    if (s == INVALID_SOCKET) return HAUS_INVALID_SOCKET;
    sockaddr_storage to;
    const int len = address(*addr, to);
    if (connect(s, reinterpret_cast<const sockaddr *>(&to), len) != 0) {
        closesocket(s);
        return HAUS_INVALID_SOCKET;
    }
    return static_cast<haus_socket_t>(s);
}

haus_socket_t haus_platform_udp_open(const haus_net_addr_t *addr, uint32_t timeout_ms) {
    if (addr == nullptr) return HAUS_INVALID_SOCKET;
    const SOCKET s = socketFor(*addr, SOCK_DGRAM, timeout_ms);
    return s == INVALID_SOCKET ? HAUS_INVALID_SOCKET : static_cast<haus_socket_t>(s);
}

int haus_platform_udp_send(haus_socket_t fd, const haus_net_addr_t *addr, const uint8_t *buf, size_t len) {
    if (!haus_socket_valid(fd) || addr == nullptr || (len > 0U && buf == nullptr) || len > static_cast<size_t>(INT_MAX))
        return -1;
    sockaddr_storage to;
    const int size = address(*addr, to);
    return sendto(static_cast<SOCKET>(fd), reinterpret_cast<const char *>(buf), static_cast<int>(len), 0,
                  reinterpret_cast<const sockaddr *>(&to), size);
}

int haus_platform_udp_recv(haus_socket_t fd, uint8_t *buf, size_t cap) {
    if (!haus_socket_valid(fd) || (cap > 0U && buf == nullptr) || cap > static_cast<size_t>(INT_MAX)) return -1;
    return recvfrom(static_cast<SOCKET>(fd), reinterpret_cast<char *>(buf), static_cast<int>(cap), 0, nullptr, nullptr);
}

int haus_platform_send(haus_socket_t fd, const uint8_t *buf, size_t len) {
    if (!haus_socket_valid(fd) || (len > 0U && buf == nullptr) || len > static_cast<size_t>(INT_MAX)) return -1;
    return send(static_cast<SOCKET>(fd), reinterpret_cast<const char *>(buf), static_cast<int>(len), 0);
}

int haus_platform_recv(haus_socket_t fd, uint8_t *buf, size_t cap) {
    if (!haus_socket_valid(fd) || (cap > 0U && buf == nullptr) || cap > static_cast<size_t>(INT_MAX)) return -1;
    return recv(static_cast<SOCKET>(fd), reinterpret_cast<char *>(buf), static_cast<int>(cap), 0);
}

int haus_platform_wait_readable(haus_socket_t fd, uint32_t timeout_ms) {
    if (!haus_socket_valid(fd)) return -1;
    WSAPOLLFD pfd{};
    pfd.fd = static_cast<SOCKET>(fd);
    pfd.events = POLLRDNORM;
    const int ms = timeout_ms > static_cast<uint32_t>(INT_MAX) ? INT_MAX : static_cast<int>(timeout_ms);
    const int r = WSAPoll(&pfd, 1U, ms);
    if (r <= 0) return r;
    if ((pfd.revents & POLLNVAL) != 0) return -1;
    return 1;
}

void haus_platform_close(haus_socket_t fd) {
    if (haus_socket_valid(fd)) closesocket(static_cast<SOCKET>(fd));
}

} // extern "C"

#endif // _WIN32
