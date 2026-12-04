// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once
#ifdef __APPLE__
#include "../../ipc/protocol.hpp"
#include <array>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <string>
#include <thread>
#include <sys/stat.h>
#include <sys/un.h>
#include <poll.h>

namespace haus::audio {
inline int connect_driver_broker(const std::string& path, uid_t expected_uid) {
    struct stat info{};
    if (path.size() >= sizeof(sockaddr_un::sun_path) || ::lstat(path.c_str(), &info) != 0 ||
        !S_ISSOCK(info.st_mode) || info.st_uid != expected_uid) return -1;
    const int fd = ::socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    if (::fcntl(fd, F_SETFD, FD_CLOEXEC) != 0) { ::close(fd); return -1; }
    const int yes = 1;
    ::setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, sizeof(yes));
    const timeval timeout{2, 0};
    ::setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
    ::setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
    sockaddr_un address{}; address.sun_family = AF_UNIX;
    std::strcpy(address.sun_path, path.c_str());
    uid_t uid{}; gid_t gid{};
    if (ipc::connect(fd, reinterpret_cast<sockaddr*>(&address), sizeof(address)) != 0 ||
        ::getpeereid(fd, &uid, &gid) != 0 || uid != expected_uid) {
        ::close(fd); return -1;
    }
    return fd;
}

inline int run_broker_capture(const std::string& driver_uid, const std::string& out_file,
    int out_fd, uint32_t rate, uint32_t channels, uint64_t max_frames) {
    const auto failure = [](const char* reason) {
        std::cout << "{\"type\":\"unavailable\",\"reason\":\"" << reason << "\"}\n" << std::flush;
        return 3;
    };
    if (driver_uid != "com.haus.audio.device.default") return failure("driver_uid_mismatch");
    int fd = -1;
    const char* isolated = std::getenv("HAUS_AUDIO_BROKER_PATH");
    for (int attempt = 0; attempt < 20 && fd < 0; ++attempt) {
        if (isolated && isolated[0]) fd = connect_driver_broker(isolated, ::geteuid());
        else {
            fd = connect_driver_broker("/tmp/haus-audio-202.sock", 202);
            if (fd < 0) fd = connect_driver_broker("/tmp/haus-audio-0.sock", 0);
        }
        if (fd < 0) std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    if (fd < 0) return failure("driver_broker_unavailable");
    struct Socket { int fd; ~Socket() { ::close(fd); } } socket{fd};
    const ipc::Request request{ipc::magic, ipc::version, rate, channels, max_frames};
    if (!ipc::send(fd, &request, sizeof(request))) return failure("driver_broker_disconnected");
    std::ofstream sink;
    if (!out_file.empty()) {
        sink.open(out_file, std::ios::binary | std::ios::trunc);
        if (!sink) return failure("capture_file_open_failed");
    }
    std::array<uint8_t, ipc::max_payload> payload{};
    bool ready = false;
    while (true) {
        pollfd descriptors[2]{{fd, POLLIN, 0}, {STDIN_FILENO, POLLIN, 0}};
        const auto count = max_frames && sink.is_open() ? 1u : 2u;
        const int n = ::poll(descriptors, count, 2000);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return failure("driver_broker_timeout");
        if (count == 2 && descriptors[1].revents) return 0;
        ipc::Header header{};
        if (!ipc::receive(fd, &header, sizeof(header))) return failure("driver_broker_disconnected");
        if (!header.size || header.size > payload.size() ||
            !ipc::receive(fd, payload.data(), header.size)) return failure("driver_broker_invalid_frame");
        if (header.kind == ipc::status) {
            const std::string json(reinterpret_cast<char*>(payload.data()), header.size);
            if (json.find('\n') != std::string::npos || json.size() > 4096) return failure("driver_broker_invalid_status");
            std::cout << json << '\n' << std::flush;
            if (json.find("\"type\":\"unavailable\"") != std::string::npos) return 3;
            if (json.find("\"type\":\"capture_stopped\"") != std::string::npos) return 0;
            if (json.find("\"type\":\"ready\"") != std::string::npos) ready = true;
        } else if (header.kind == ipc::pcm && ready) {
            uint32_t size{};
            if (header.size < 12) return failure("driver_broker_invalid_pcm");
            std::memcpy(&size, payload.data(), 4);
            if (size + 4 != header.size || size <= 8 || (size - 8) % (channels * 4))
                return failure("driver_broker_invalid_pcm");
            if (sink.is_open()) sink.write(reinterpret_cast<char*>(payload.data()), header.size);
            else if (!ipc::write_fd(out_fd, payload.data(), header.size)) return 0;
            if (sink.is_open() && !sink) return failure("capture_file_write_failed");
        } else return failure("driver_broker_invalid_frame");
    }
}
} // namespace haus::audio
#endif
