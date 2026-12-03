// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once
#include <array>
#include <atomic>
#include <cstdint>

namespace haus::audio {
constexpr uint32_t sample_rate = 48000;
constexpr uint32_t channels = 2;
constexpr uint32_t max_channels = 12;
constexpr uint32_t capacity = sample_rate / 4;

struct Frame {
    int64_t index{0};
    std::array<float, max_channels> samples{};
};

// One I/O writer, one device reader. The real-time callback allocates and locks nothing.
class FrameRing {
public:
    bool push(const Frame& frame) noexcept {
        const auto at = written_.load(std::memory_order_relaxed);
        if (at - read_.load(std::memory_order_acquire) >= capacity) return false;
        frames_[at % capacity] = frame;
        written_.store(at + 1, std::memory_order_release);
        return true;
    }
    const Frame* peek() const noexcept {
        const auto at = read_.load(std::memory_order_relaxed);
        if (at == written_.load(std::memory_order_acquire)) return nullptr;
        return &frames_[at % capacity];
    }
    void pop() noexcept { read_.fetch_add(1, std::memory_order_release); }
    uint64_t size() const noexcept {
        const auto read = read_.load(std::memory_order_acquire);
        const auto written = written_.load(std::memory_order_acquire);
        return written >= read ? written - read : 0;
    }
private:
    std::array<Frame, capacity> frames_{};
    alignas(64) std::atomic<uint64_t> written_{0};
    alignas(64) std::atomic<uint64_t> read_{0};
};
static_assert(std::atomic<uint64_t>::is_always_lock_free);
static_assert(std::atomic<float>::is_always_lock_free);
} // namespace haus::audio
