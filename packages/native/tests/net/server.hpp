/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Server: a loopback HTTP server on a thread for the network tests. It reads a whole request
 * (head and Content-Length body), records it and sends the expected reply.
 */

#pragma once

#include "tls.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <sys/socket.h>
#include <sys/time.h>
#include <thread>
#include <unistd.h>

namespace nettest {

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
    /**
     * Connections accepted so far. A client's call returns only after its request was answered,
     * so the count read after a call tells whether the call sent one.
     */
    unsigned accepted() const { return accepted_.load(); }
    /** What the client of the last expected request sent, once it was answered. */
    std::string take() {
        std::unique_lock<std::mutex> lock(mutex_);
        if (!done_.wait_for(lock, std::chrono::seconds(10), [this] { return served_; })) {
            std::fprintf(stderr, "the loopback server saw no request\n");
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
            ++accepted_;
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
    std::atomic<unsigned> accepted_{0U};
};

} // namespace nettest
