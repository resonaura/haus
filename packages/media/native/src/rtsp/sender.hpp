// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <fcntl.h>
#include <mutex>
#include <poll.h>
#include <span>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <utility>
#include <vector>

namespace haus {

/** One bounded writer per RTSP connection; ingestion never waits for socket space. */
class RtspSender {
public:
    explicit RtspSender(int socket, size_t limit = 16 * 1024 * 1024)
        : fd_(fcntl(socket, F_DUPFD_CLOEXEC, 0)), limit_(limit) {
        if (fd_ >= 0) worker_ = std::thread([this] { run(); });
    }
    RtspSender(const RtspSender&) = delete;
    RtspSender& operator=(const RtspSender&) = delete;
    ~RtspSender() {
        stop();
        if (worker_.joinable()) worker_.join();
        if (fd_ >= 0) close(fd_);
    }

    bool response(std::span<const uint8_t> bytes) { return enqueue(std::vector<uint8_t>(bytes.begin(), bytes.end())); }

    bool packet(uint8_t channel, const uint8_t* data, size_t length) {
        if (!data || !length || length > 0xffff) return false;
        std::vector<uint8_t> bytes(length + 4);
        bytes[0] = '$'; bytes[1] = channel;
        bytes[2] = static_cast<uint8_t>(length >> 8); bytes[3] = static_cast<uint8_t>(length);
        std::copy(data, data + length, bytes.begin() + 4);
        return enqueue(std::move(bytes));
    }

private:
    const int fd_;
    const size_t limit_;
    std::mutex mutex_;
    std::condition_variable ready_;
    struct Packet {
        std::vector<uint8_t> bytes;
        std::chrono::steady_clock::time_point deadline;
    };
    std::deque<Packet> queue_;
    size_t bytes_ = 0;
    bool stopped_ = false;
    std::thread worker_;

    void stop() {
        {
            std::lock_guard lock(mutex_);
            stopped_ = true;
            queue_.clear(); bytes_ = 0;
        }
        if (fd_ >= 0) shutdown(fd_, SHUT_RDWR);
        ready_.notify_one();
    }

    bool enqueue(std::vector<uint8_t> bytes) {
        bool full = false;
        {
            std::lock_guard lock(mutex_);
            if (fd_ < 0 || stopped_) return false;
            full = bytes.empty() || bytes.size() > limit_ || bytes_ > limit_ - bytes.size() || queue_.size() >= 16384;
            if (!full) {
                bytes_ += bytes.size();
                queue_.push_back({std::move(bytes), std::chrono::steady_clock::now() + std::chrono::milliseconds(500)});
            }
        }
        if (full) { stop(); return false; }
        ready_.notify_one();
        return true;
    }

    bool write(const Packet& packet) {
        std::span<const uint8_t> bytes = packet.bytes;
        const auto deadline = std::min(packet.deadline, std::chrono::steady_clock::now() + std::chrono::milliseconds(250));
        while (!bytes.empty()) {
            if (std::chrono::steady_clock::now() >= deadline) return false;
            const auto count = send(fd_, bytes.data(), bytes.size(), MSG_NOSIGNAL | MSG_DONTWAIT);
            if (count > 0) { bytes = bytes.subspan(static_cast<size_t>(count)); continue; }
            if (count < 0 && errno == EINTR) continue;
            if (count >= 0 || (errno != EAGAIN && errno != EWOULDBLOCK)) return false;
            const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - std::chrono::steady_clock::now()).count();
            if (remaining < 0) return false;
            pollfd socket{fd_, POLLOUT, 0};
            const int ready = poll(&socket, 1, static_cast<int>(remaining + 1));
            if (ready < 0 && errno == EINTR) continue;
            if (ready <= 0 || socket.revents & (POLLERR | POLLHUP | POLLNVAL)) return false;
        }
        return true;
    }

    void run() {
        for (;;) {
            Packet packet;
            {
                std::unique_lock lock(mutex_);
                ready_.wait(lock, [this] { return stopped_ || !queue_.empty(); });
                if (stopped_) return;
                packet = std::move(queue_.front()); queue_.pop_front(); bytes_ -= packet.bytes.size();
            }
            if (!write(packet)) { stop(); return; }
        }
    }
};
} // namespace haus
