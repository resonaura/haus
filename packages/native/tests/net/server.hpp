/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Server: a loopback TCP server on a thread for the network tests. It reads a whole request
 * (by default an HTTP head and its Content-Length body), records it and sends the expected reply.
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

#ifdef MSG_NOSIGNAL
inline constexpr int kNoSignal = MSG_NOSIGNAL;
#else
inline constexpr int kNoSignal = 0;
#endif

/**
 * How a request ends: an HTTP message, a Kasa frame (4-byte big-endian length), a CRLF line or a
 * Tuya frame (16-byte header whose last word is the length of the rest).
 */
enum class Framing { kHttp, kKasa, kLine, kTuya };

class Server {
  public:
    explicit Server(bool v6, Framing framing = Framing::kHttp) : listener_(v6), framing_(framing) {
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

    /**
     * Answers the next request with `reply`; with `hold`, keeps the connection until the client
     * closes it. A `chunk` below 1,500 sends the reply in pieces of that size, 2 ms apart.
     */
    void expect(std::string reply, bool hold = false, size_t chunk = 1500U) {
        std::lock_guard<std::mutex> lock(mutex_);
        reply_ = std::move(reply);
        hold_ = hold;
        chunk_ = chunk;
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
#ifdef SO_NOSIGPIPE
            const int on = 1; // a client that stops reading early must not kill the test
            (void)setsockopt(c, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on);
#endif
            std::string got = read(c, framing_);
            std::string reply;
            bool hold = false;
            size_t chunk = 1500U;
            {
                std::lock_guard<std::mutex> lock(mutex_);
                reply = reply_;
                hold = hold_;
                chunk = chunk_;
            }
            for (size_t at = 0; at < reply.size();) {
                if (at > 0U && chunk < 1500U) std::this_thread::sleep_for(std::chrono::milliseconds(2));
                const ssize_t n = send(c, reply.data() + at, std::min<size_t>(reply.size() - at, chunk), kNoSignal);
                if (n <= 0) break;
                at += static_cast<size_t>(n);
            }
            for (char drain[64]; hold && recv(c, drain, sizeof drain, 0) > 0;) {
            }
            close(c);
            std::lock_guard<std::mutex> lock(mutex_);
            request_ = std::move(got);
            served_ = true;
            done_.notify_all();
        }
    }

    /** One request as `framing` delimits it, or what came before the peer stopped. */
    static std::string read(int c, Framing framing) {
        std::string got;
        size_t want = std::string::npos;
        char buf[2048];
        while (got.size() < want) {
            const ssize_t n = recv(c, buf, sizeof buf, 0);
            if (n <= 0) break;
            got.append(buf, static_cast<size_t>(n));
            if ((framing == Framing::kKasa && got.size() >= 4U) || (framing == Framing::kTuya && got.size() >= 16U)) {
                const size_t at = framing == Framing::kKasa ? 0U : 12U;
                want = (framing == Framing::kKasa ? 4U : 16U) +
                       ((size_t{static_cast<uint8_t>(got[at])} << 24U) | (size_t{static_cast<uint8_t>(got[at + 1U])} << 16U) |
                        (size_t{static_cast<uint8_t>(got[at + 2U])} << 8U) | size_t{static_cast<uint8_t>(got[at + 3U])});
                continue;
            }
            if (framing == Framing::kKasa || framing == Framing::kTuya) continue;
            if (framing == Framing::kLine) {
                const size_t line = got.find("\r\n");
                if (line != std::string::npos) want = line + 2U;
                continue;
            }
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
    Framing framing_;
    std::thread thread_;
    std::mutex mutex_;
    std::condition_variable done_;
    std::string reply_, request_;
    bool served_ = false, stop_ = false, hold_ = false;
    size_t chunk_ = 1500U;
    std::atomic<unsigned> accepted_{0U};
};

} // namespace nettest
