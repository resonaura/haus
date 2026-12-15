/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Peers of the MQTT differential test without TLS.
 *   Broker - a loopback broker on a thread for one connection over plain sockets: it sends its
 *            whole script, closes its sending side and records what the client sends until the
 *            client closes.
 *   Memory - a byte stream over a script for the C++ host session, read in scripted chunks.
 */

#pragma once

#include "../net/tls.hpp"
#include "haus/net/mqtt.hpp"

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <span>
#include <string>
#include <string_view>
#include <sys/socket.h>
#include <sys/time.h>
#include <thread>
#include <unistd.h>
#include <utility>
#include <vector>

namespace mqtttest {

class Broker {
  public:
    explicit Broker(std::string script) : listener_(false) {
        if (listener_.fd >= 0) thread_ = std::thread([this, s = std::move(script)] { serve(s); });
    }
    ~Broker() {
        if (thread_.joinable()) thread_.join();
    }
    Broker(const Broker &) = delete;
    Broker &operator=(const Broker &) = delete;

    uint16_t port() const { return listener_.port; }
    /** What the client sent, once it closed. */
    std::string join() {
        if (thread_.joinable()) thread_.join();
        return got_;
    }

  private:
    void serve(const std::string &script) {
        const int c = listener_.next(5000);
        if (c < 0) return;
#ifdef SO_NOSIGPIPE
        const int on = 1;
        (void)setsockopt(c, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on);
#endif
#ifdef MSG_NOSIGNAL
        constexpr int flags = MSG_NOSIGNAL;
#else
        constexpr int flags = 0;
#endif
        const timeval tv{5, 0};
        (void)setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
        for (size_t at = 0; at < script.size();) {
            const ssize_t n = send(c, script.data() + at, std::min<size_t>(script.size() - at, 1500U), flags);
            if (n <= 0) break;
            at += static_cast<size_t>(n);
        }
        (void)shutdown(c, SHUT_WR);
        char buf[2048];
        for (;;) {
            const ssize_t n = recv(c, buf, sizeof buf, 0);
            if (n <= 0) break;
            got_.append(buf, static_cast<size_t>(n));
        }
        close(c);
    }

    nettest::Listener listener_;
    std::thread thread_;
    std::string got_;
};

struct Memory {
    std::string_view in;
    std::vector<int> steps; // per receive call: up to n bytes
    int after = 1;          // past the end of `steps`
    size_t failAt = SIZE_MAX;
    size_t at = 0U, calls = 0U;
    std::string sent;

    bool sendAll(haus::mqtt::Bytes b) {
        if (sent.size() + b.size() > failAt) return false;
        sent.append(reinterpret_cast<const char *>(b.data()), b.size());
        return true;
    }
    int recvSome(std::span<uint8_t> b) {
        const int step = calls < steps.size() ? steps[calls] : after;
        ++calls;
        if (step <= 0) return step;
        const size_t n = std::min({static_cast<size_t>(step), b.size(), in.size() - at});
        std::memcpy(b.data(), in.data() + at, n);
        at += n;
        return static_cast<int>(n);
    }
};

} // namespace mqtttest
