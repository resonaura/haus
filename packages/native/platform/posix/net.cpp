/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Network I/O over BSD sockets: POSIX hosts, and ESP-IDF through lwIP's socket API. */

#include "haus/platform/net.h"

#include <cerrno>
#include <climits>
#include <cstring>
#include <fcntl.h>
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

haus_socket_t haus_platform_tcp_open(const haus_net_addr_t *addr, uint32_t timeout_ms) {
    if (addr == nullptr) return HAUS_INVALID_SOCKET;
    const int fd = socketFor(*addr, SOCK_STREAM, timeout_ms);
    if (fd < 0) return HAUS_INVALID_SOCKET;
#ifdef SO_NOSIGPIPE
    const int on = 1; // a send to a closed peer fails instead of raising SIGPIPE (Darwin)
    (void)setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on);
#endif
    sockaddr_storage to;
    const socklen_t len = address(*addr, to);
    const int flags = fcntl(fd, F_GETFL, 0);
    if (timeout_ms > 0U && flags >= 0 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0) {
        const int rc = connect(fd, reinterpret_cast<const sockaddr *>(&to), len);
        if (rc != 0 && errno != EINPROGRESS) {
            close(fd);
            return HAUS_INVALID_SOCKET;
        }
        if (rc != 0) {
            pollfd pfd{};
            pfd.fd = fd;
            pfd.events = POLLOUT;
            const int ms = timeout_ms > static_cast<uint32_t>(INT_MAX) ? INT_MAX : static_cast<int>(timeout_ms);
            int pr = 0;
            do {
                pr = poll(&pfd, 1U, ms);
            } while (pr < 0 && errno == EINTR);
            int soErr = 0;
            socklen_t errLen = sizeof soErr;
            if (pr <= 0 || getsockopt(fd, SOL_SOCKET, SO_ERROR, &soErr, &errLen) != 0 || soErr != 0) {
                close(fd);
                return HAUS_INVALID_SOCKET;
            }
        }
        (void)fcntl(fd, F_SETFL, flags);
    } else if (connect(fd, reinterpret_cast<const sockaddr *>(&to), len) != 0) {
        close(fd);
        return HAUS_INVALID_SOCKET;
    }
    return fd;
}

haus_socket_t haus_platform_udp_open(const haus_net_addr_t *addr, uint32_t timeout_ms) {
    return addr != nullptr ? socketFor(*addr, SOCK_DGRAM, timeout_ms) : HAUS_INVALID_SOCKET;
}

int haus_platform_udp_send(haus_socket_t fd, const haus_net_addr_t *addr, const uint8_t *buf, size_t len) {
    if (!haus_socket_valid(fd) || addr == nullptr) return -1;
    sockaddr_storage to;
    const socklen_t size = address(*addr, to);
    for (;;) {
        const auto n = sendto(fd, buf, len, 0, reinterpret_cast<const sockaddr *>(&to), size);
        if (n < 0 && errno == EINTR) continue;
        return static_cast<int>(n);
    }
}

int haus_platform_udp_recv(haus_socket_t fd, uint8_t *buf, size_t cap) {
    if (!haus_socket_valid(fd)) return -1;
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

int haus_platform_send(haus_socket_t fd, const uint8_t *buf, size_t len) {
    if (!haus_socket_valid(fd)) return -1;
    for (;;) {
        const auto n = send(fd, buf, len, kSendFlags);
        if (n < 0 && errno == EINTR) continue;
        return static_cast<int>(n);
    }
}

int haus_platform_recv(haus_socket_t fd, uint8_t *buf, size_t cap) {
    if (!haus_socket_valid(fd)) return -1;
    for (;;) {
        const auto n = recv(fd, buf, cap, 0);
        if (n < 0 && errno == EINTR) continue;
        return static_cast<int>(n);
    }
}

int haus_platform_wait_readable(haus_socket_t fd, uint32_t timeout_ms) {
    if (!haus_socket_valid(fd)) return -1;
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

void haus_platform_close(haus_socket_t fd) {
    if (haus_socket_valid(fd)) close(fd);
}

} // extern "C"
