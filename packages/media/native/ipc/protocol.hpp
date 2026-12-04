// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once
#include <cstdint>
#include <cerrno>
#include <sys/socket.h>
#include <fcntl.h>
#include <poll.h>
#include <unistd.h>

namespace haus::ipc {
constexpr uint32_t magic = 0x48414252u;
constexpr uint32_t version = 1u;
constexpr uint32_t status = 1u;
constexpr uint32_t pcm = 2u;
constexpr uint32_t max_payload = 32768u;
struct Request {
    uint32_t magic_value{magic}, version_value{version}, rate{48000}, channels{2};
    uint64_t max_frames{0};
};
struct Header { uint32_t kind, size; };
static_assert(sizeof(Request) == 24 && sizeof(Header) == 8);

inline int connect(int fd, const sockaddr* address, socklen_t size) {
    const int flags = ::fcntl(fd, F_GETFL);
    if (flags < 0 || ::fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0) return -1;
    int result = ::connect(fd, address, size);
    if (result < 0 && (errno == EINPROGRESS || errno == EAGAIN)) {
        pollfd waiting{fd, POLLOUT, 0};
        if (::poll(&waiting, 1, 250) > 0) {
            int error{}; socklen_t length = sizeof(error);
            result = ::getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &length);
            if (result == 0 && error) { result = -1; errno = error; }
        } else { result = -1; errno = ETIMEDOUT; }
    }
    const int error = errno;
    if (::fcntl(fd, F_SETFL, flags) != 0) return -1;
    errno = error;
    return result;
}

inline bool receive(int fd, void* out, size_t size) {
    auto* bytes = static_cast<uint8_t*>(out);
    while (size) {
        const auto n = ::recv(fd, bytes, size, 0);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return false;
        bytes += n;
        size -= static_cast<size_t>(n);
    }
    return true;
}
inline bool send(int fd, const void* data, size_t size) {
    auto* bytes = static_cast<const uint8_t*>(data);
    while (size) {
        const auto n = ::send(fd, bytes, size, 0);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return false;
        bytes += n;
        size -= static_cast<size_t>(n);
    }
    return true;
}
inline bool record(int fd, uint32_t kind, const void* data, uint32_t size) {
    const Header header{kind, size};
    return size <= max_payload && send(fd, &header, sizeof(header)) && send(fd, data, size);
}
inline bool write_fd(int fd, const uint8_t* bytes, size_t size) {
    while (size) {
        const auto n = ::write(fd, bytes, size);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return false;
        bytes += n; size -= static_cast<size_t>(n);
    }
    return true;
}
} // namespace haus::ipc
