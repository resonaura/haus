/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Peers of the HTTP differential test.
 *   Tls    - a TLS layer that replays a scripted response (chunk sizes, errors, early ends),
 *            refuses chosen sends and records what the client sent. The TCP connection under
 *            it goes to a loopback listener that the handshake drains with a reset, so
 *            thousands of requests leave no sockets waiting.
 *   Server - a loopback HTTP server on a thread, for requests over plain sockets: it reads a
 *            whole request (head and Content-Length body), records it and answers.
 */

#pragma once

#include "haus/net/http.h"

#include <algorithm>
#include <arpa/inet.h>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <netinet/in.h>
#include <poll.h>
#include <string>
#include <sys/socket.h>
#include <sys/time.h>
#include <thread>
#include <unistd.h>
#include <vector>

namespace httptest {

/** A listening loopback socket; `port` 0 when the family is unavailable. */
struct Listener {
    int fd = -1;
    uint16_t port = 0;

    explicit Listener(bool v6) {
        fd = socket(v6 ? AF_INET6 : AF_INET, SOCK_STREAM, 0);
        if (fd < 0) return;
        sockaddr_storage ss{};
        socklen_t len = 0;
        if (v6) {
            auto *a = reinterpret_cast<sockaddr_in6 *>(&ss);
            a->sin6_family = AF_INET6;
            a->sin6_addr = in6addr_loopback;
            len = sizeof *a;
        } else {
            auto *a = reinterpret_cast<sockaddr_in *>(&ss);
            a->sin_family = AF_INET;
            a->sin_addr.s_addr = htonl(INADDR_LOOPBACK);
            len = sizeof *a;
        }
        if (bind(fd, reinterpret_cast<sockaddr *>(&ss), len) != 0 || listen(fd, 64) != 0 ||
            getsockname(fd, reinterpret_cast<sockaddr *>(&ss), &len) != 0) {
            close(fd);
            fd = -1;
            return;
        }
        port = ntohs(v6 ? reinterpret_cast<sockaddr_in6 *>(&ss)->sin6_port : reinterpret_cast<sockaddr_in *>(&ss)->sin_port);
    }
    ~Listener() {
        if (fd >= 0) close(fd);
    }
    Listener(const Listener &) = delete;
    Listener &operator=(const Listener &) = delete;

    /** Accepts the next connection within `ms`; -1 when none came. */
    int next(int ms) const {
        pollfd p{fd, POLLIN, 0};
        if (poll(&p, 1, ms) <= 0) return -1;
        return accept(fd, nullptr, nullptr);
    }
};

struct Tls {
    // Script.
    int handshake = 0;
    std::vector<int> sendLimits; // per send call: accept up to n bytes, <= 0 fails; past the end: all
    size_t failAt = SIZE_MAX;    // a send that would pass this many bytes in all fails
    std::string reply;
    std::vector<int> steps; // per receive call: up to n bytes, 0 ends, < 0 fails; past the end: ends
    const Listener *listener = nullptr;
    // Record.
    std::string sni, sent;
    int handshakes = 0, closes = 0;
    size_t sendCalls = 0, recvCalls = 0, at = 0;

    static Tls &self(void *ctx) { return *static_cast<Tls *>(ctx); }

    static int onConnect(void *ctx, int, const char *host) {
        Tls &t = self(ctx);
        ++t.handshakes;
        t.sni = host;
        if (t.listener != nullptr) {
            const int peer = t.listener->next(2000);
            if (peer >= 0) {
                const linger reset{1, 0};
                (void)setsockopt(peer, SOL_SOCKET, SO_LINGER, &reset, sizeof reset);
                close(peer);
            }
        }
        return t.handshake;
    }
    static int onSend(void *ctx, const uint8_t *buf, size_t len) {
        Tls &t = self(ctx);
        const int limit = t.sendCalls < t.sendLimits.size() ? t.sendLimits[t.sendCalls] : static_cast<int>(len);
        ++t.sendCalls;
        if (limit <= 0) return limit;
        const size_t n = std::min(static_cast<size_t>(limit), len);
        if (t.sent.size() + n > t.failAt) return -1;
        t.sent.append(reinterpret_cast<const char *>(buf), n);
        return static_cast<int>(n);
    }
    static int onRecv(void *ctx, uint8_t *buf, size_t cap) {
        Tls &t = self(ctx);
        const int step = t.recvCalls < t.steps.size() ? t.steps[t.recvCalls] : 0;
        ++t.recvCalls;
        if (step <= 0) return step;
        const size_t n = std::min({static_cast<size_t>(step), cap, t.reply.size() - t.at});
        std::memcpy(buf, t.reply.data() + t.at, n);
        t.at += n;
        return static_cast<int>(n);
    }
    static void onClose(void *ctx) { ++self(ctx).closes; }

    haus_tls_ops_t ops() { return {this, onConnect, onSend, onRecv, onClose}; }

    /** The same script, with nothing recorded. */
    Tls fresh() const {
        Tls t;
        t.handshake = handshake;
        t.sendLimits = sendLimits;
        t.failAt = failAt;
        t.reply = reply;
        t.steps = steps;
        t.listener = listener;
        return t;
    }
};

class Server {
  public:
    explicit Server(bool v6) : listener_(v6) {
        if (listener_.fd >= 0) thread_ = std::thread([this] { loop(); });
    }
    ~Server() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            stop_ = true;
        }
        if (thread_.joinable()) thread_.join();
    }
    Server(const Server &) = delete;
    Server &operator=(const Server &) = delete;

    uint16_t port() const { return listener_.port; }

    /** Answers the next request with `reply`. */
    void expect(std::string reply) {
        std::lock_guard<std::mutex> lock(mutex_);
        reply_ = std::move(reply);
        served_ = false;
    }
    /** What the client of the last expected request sent, once it was answered. */
    std::string take() {
        std::unique_lock<std::mutex> lock(mutex_);
        if (!done_.wait_for(lock, std::chrono::seconds(10), [this] { return served_; })) {
            std::fprintf(stderr, "http differential: the server saw no request\n");
            std::exit(1);
        }
        return request_;
    }

  private:
    void loop() {
        for (;;) {
            {
                std::lock_guard<std::mutex> lock(mutex_);
                if (stop_) return;
            }
            const int c = listener_.next(50);
            if (c < 0) continue;
            const timeval tv{2, 0};
            (void)setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
            std::string got = read(c);
            std::string reply;
            {
                std::lock_guard<std::mutex> lock(mutex_);
                reply = reply_;
            }
            for (size_t at = 0; at < reply.size();) {
                const ssize_t n = send(c, reply.data() + at, std::min<size_t>(reply.size() - at, 1500U), 0);
                if (n <= 0) break;
                at += static_cast<size_t>(n);
            }
            close(c);
            std::lock_guard<std::mutex> lock(mutex_);
            request_ = std::move(got);
            served_ = true;
            done_.notify_all();
        }
    }

    /** A head up to its empty line, then as many body bytes as Content-Length says. */
    static std::string read(int c) {
        std::string got;
        size_t want = std::string::npos;
        char buf[2048];
        while (got.size() < want) {
            const ssize_t n = recv(c, buf, sizeof buf, 0);
            if (n <= 0) break;
            got.append(buf, static_cast<size_t>(n));
            const size_t end = got.find("\r\n\r\n");
            if (want == std::string::npos && end != std::string::npos) {
                const size_t at = got.find("Content-Length: ");
                const size_t length = at != std::string::npos && at < end ? std::strtoul(got.c_str() + at + 16U, nullptr, 10) : 0U;
                want = end + 4U + length;
            }
        }
        return got;
    }

    Listener listener_;
    std::thread thread_;
    std::mutex mutex_;
    std::condition_variable done_;
    std::string reply_, request_;
    bool served_ = false, stop_ = false;
};

} // namespace httptest
