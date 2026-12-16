/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Network I/O over BSD sockets: POSIX hosts, and ESP-IDF through lwIP's socket API. */

#include "haus/platform/net.h"

#include <cerrno>
#include <climits>
#include <cstring>
#include <netinet/in.h>
#ifdef ESP_PLATFORM
#include <sys/poll.h>
#else
#include <poll.h>
#endif
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

namespace {

/** The socket address of `addr`, written into `out`; its length. */
socklen_t address(const haus_net_addr_t &addr, sockaddr_storage &out) {
    out = {};
    if (addr.family == HAUS_ADDR_IPV6) {
        auto &sin6 = reinterpret_cast<sockaddr_in6 &>(out);
        sin6.sin6_family = AF_INET6;
        sin6.sin6_port = htons(addr.port);
        sin6.sin6_scope_id = addr.scope_id;
        std::memcpy(&sin6.sin6_addr, addr.bytes, 16U);
        return sizeof sin6;
    }
    auto &sin = reinterpret_cast<sockaddr_in &>(out);
    sin.sin_family = AF_INET;
    sin.sin_port = htons(addr.port);
    std::memcpy(&sin.sin_addr, addr.bytes, 4U);
    return sizeof sin;
}

/** A socket of `addr`'s family with `timeout_ms` on receives (0: none); -1 on failure. */
int socketFor(const haus_net_addr_t &addr, int type, uint32_t timeout_ms) {
    const int fd = socket(addr.family == HAUS_ADDR_IPV6 ? AF_INET6 : AF_INET, type, 0);
    if (fd < 0) return -1;
    timeval tv{};
    tv.tv_sec = static_cast<time_t>(timeout_ms / 1000U);
    tv.tv_usec = static_cast<suseconds_t>((timeout_ms % 1000U) * 1000U);
    (void)setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
    if (type == SOCK_STREAM) (void)setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof tv);
    return fd;
}

} // namespace

extern "C" {

int haus_platform_tcp_open(const haus_net_addr_t *addr, uint32_t timeout_ms) {
    if (addr == nullptr) return -1;
    const int fd = socketFor(*addr, SOCK_STREAM, timeout_ms);
    if (fd < 0) return -1;
#ifdef SO_NOSIGPIPE
    const int on = 1; // a send to a closed peer fails instead of raising SIGPIPE (Darwin)
    (void)setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on);
#endif
    sockaddr_storage to;
    const socklen_t len = address(*addr, to);
    if (connect(fd, reinterpret_cast<const sockaddr *>(&to), len) != 0) {
        close(fd);
        return -1;
    }
    return fd;
}

int haus_platform_udp_open(const haus_net_addr_t *addr, uint32_t timeout_ms) {
    return addr != nullptr ? socketFor(*addr, SOCK_DGRAM, timeout_ms) : -1;
}

int haus_platform_udp_send(int fd, const haus_net_addr_t *addr, const uint8_t *buf, size_t len) {
    if (addr == nullptr) return -1;
    sockaddr_storage to;
    const socklen_t size = address(*addr, to);
    for (;;) {
        const auto n = sendto(fd, buf, len, 0, reinterpret_cast<const sockaddr *>(&to), size);
        if (n < 0 && errno == EINTR) continue;
        return static_cast<int>(n);
    }
}

int haus_platform_udp_recv(int fd, uint8_t *buf, size_t cap) {
    for (;;) {
        const auto n = recvfrom(fd, buf, cap, 0, nullptr, nullptr);
        if (n < 0 && errno == EINTR) continue;
        return static_cast<int>(n);
    }
}

#ifdef MSG_NOSIGNAL
constexpr int kSendFlags = MSG_NOSIGNAL; // Linux and lwIP: no SIGPIPE from a closed peer
#else
constexpr int kSendFlags = 0;
#endif

int haus_platform_send(int fd, const uint8_t *buf, size_t len) {
    for (;;) {
        const auto n = send(fd, buf, len, kSendFlags);
        if (n < 0 && errno == EINTR) continue;
        return static_cast<int>(n);
    }
}

int haus_platform_recv(int fd, uint8_t *buf, size_t cap) {
    for (;;) {
        const auto n = recv(fd, buf, cap, 0);
        if (n < 0 && errno == EINTR) continue;
        return static_cast<int>(n);
    }
}

int haus_platform_wait_readable(int fd, uint32_t timeout_ms) {
    if (fd < 0) return -1;
    pollfd pfd{};
    pfd.fd = fd;
    pfd.events = POLLIN;
    const int ms = timeout_ms > static_cast<uint32_t>(INT_MAX) ? INT_MAX : static_cast<int>(timeout_ms);
    for (;;) {
        const int r = poll(&pfd, 1U, ms);
        if (r < 0 && errno == EINTR) continue;
        if (r < 0) return -1;
        if (r == 0) return 0;
        if ((pfd.revents & POLLNVAL) != 0) return -1;
        return 1;
    }
}

void haus_platform_close(int fd) { close(fd); }

} // extern "C"
