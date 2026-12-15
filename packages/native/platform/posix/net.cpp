/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Network I/O over BSD sockets: POSIX hosts, and ESP-IDF through lwIP's socket API. */

#include "haus/platform/net.h"

#include <cerrno>
#include <cstring>
#include <netinet/in.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

extern "C" {

int haus_platform_tcp_open(const haus_net_addr_t *addr, uint32_t timeout_ms) {
    if (addr == nullptr) return -1;
    const int af = addr->family == HAUS_ADDR_IPV6 ? AF_INET6 : AF_INET;
    const int fd = socket(af, SOCK_STREAM, 0);
    if (fd < 0) return -1;

    timeval tv{};
    tv.tv_sec = static_cast<time_t>(timeout_ms / 1000U);
    tv.tv_usec = static_cast<suseconds_t>((timeout_ms % 1000U) * 1000U);
    (void)setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
    (void)setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof tv);
#ifdef SO_NOSIGPIPE
    const int on = 1; // a send to a closed peer fails instead of raising SIGPIPE (Darwin)
    (void)setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on);
#endif

    int rc = -1;
    if (af == AF_INET) {
        sockaddr_in sin{};
        sin.sin_family = AF_INET;
        sin.sin_port = htons(addr->port);
        std::memcpy(&sin.sin_addr, addr->bytes, 4U);
        rc = connect(fd, reinterpret_cast<const sockaddr *>(&sin), sizeof sin);
    } else {
        sockaddr_in6 sin6{};
        sin6.sin6_family = AF_INET6;
        sin6.sin6_port = htons(addr->port);
        sin6.sin6_scope_id = addr->scope_id;
        std::memcpy(&sin6.sin6_addr, addr->bytes, 16U);
        rc = connect(fd, reinterpret_cast<const sockaddr *>(&sin6), sizeof sin6);
    }
    if (rc != 0) {
        close(fd);
        return -1;
    }
    return fd;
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

void haus_platform_close(int fd) { close(fd); }

} // extern "C"
