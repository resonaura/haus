/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Udp: a loopback UDP peer on a thread for the LAN driver tests. serve() has it answer the next
 * datagram with scripted replies, sent back to its sender in order; take() returns what came.
 * A call that should send nothing is checked with stray() while nothing is served.
 */

#pragma once

#include <arpa/inet.h>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <netinet/in.h>
#include <optional>
#include <string>
#include <sys/socket.h>
#include <sys/time.h>
#include <thread>
#include <unistd.h>
#include <vector>

namespace nettest {

class Udp {
  public:
    Udp() : fd_(socket(AF_INET, SOCK_DGRAM, 0)) {
        sockaddr_in a{};
        a.sin_family = AF_INET;
        a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        socklen_t len = sizeof a;
        if (fd_ < 0 || bind(fd_, reinterpret_cast<const sockaddr *>(&a), sizeof a) != 0 ||
            getsockname(fd_, reinterpret_cast<sockaddr *>(&a), &len) != 0) {
            std::fprintf(stderr, "the loopback UDP peer could not bind\n");
            std::exit(1);
        }
        port_ = ntohs(a.sin_port);
        const timeval tv{5, 0};
        (void)setsockopt(fd_, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
        thread_ = std::thread([this] { loop(); });
    }
    ~Udp() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            stop_ = true;
        }
        wake_.notify_all();
        thread_.join();
        close(fd_);
    }
    Udp(const Udp &) = delete;
    Udp &operator=(const Udp &) = delete;

    uint16_t port() const { return port_; }

    /** Answers the next datagram with `replies`. */
    void serve(std::vector<std::string> replies) {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            replies_ = std::move(replies);
            got_.reset();
            pending_ = true;
            served_ = false;
        }
        wake_.notify_all();
    }

    /** The datagram the last serve() answered, or nullopt when none came within five seconds. */
    std::optional<std::string> take() {
        std::unique_lock<std::mutex> lock(mutex_);
        done_.wait(lock, [this] { return served_; });
        return got_;
    }

    /** Whether datagrams arrived that nothing served; drains them. Call only between serves. */
    bool stray() {
        char buf[2048];
        bool any = false;
        while (recv(fd_, buf, sizeof buf, MSG_DONTWAIT) >= 0) any = true;
        return any;
    }

  private:
    void loop() {
        for (;;) {
            std::vector<std::string> replies;
            {
                std::unique_lock<std::mutex> lock(mutex_);
                wake_.wait(lock, [this] { return pending_ || stop_; });
                if (stop_) return;
                pending_ = false;
                replies = replies_;
            }
            char buf[2048];
            sockaddr_storage from{};
            socklen_t len = sizeof from;
            const ssize_t n = recvfrom(fd_, buf, sizeof buf, 0, reinterpret_cast<sockaddr *>(&from), &len);
            std::optional<std::string> got;
            if (n >= 0) {
                got = std::string(buf, static_cast<size_t>(n));
                for (const auto &r : replies)
                    (void)sendto(fd_, r.data(), r.size(), 0, reinterpret_cast<const sockaddr *>(&from), len);
            }
            {
                std::lock_guard<std::mutex> lock(mutex_);
                got_ = std::move(got);
                served_ = true;
            }
            done_.notify_all();
        }
    }

    int fd_;
    uint16_t port_ = 0;
    std::thread thread_;
    std::mutex mutex_;
    std::condition_variable wake_, done_;
    std::vector<std::string> replies_;
    std::optional<std::string> got_;
    bool pending_ = false, served_ = false, stop_ = false;
};

} // namespace nettest
