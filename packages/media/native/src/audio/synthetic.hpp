// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once
#include "ticker.hpp"
#include <atomic>
#include <chrono>
#include <cstdint>
#include <functional>
#include <thread>
#include <utility>
#include <vector>

namespace haus::audio {

// An output that nobody hears, for tests and loopback. It asks for sound at the pace of real
// time, in periods of 10 ms, as a sound card does.
class SyntheticDevice {
public:
    using Render = std::function<void(float* samples, uint32_t frames)>;

    SyntheticDevice(uint32_t rate, uint32_t channels, Render render)
        : rate_(rate), period_(rate / 100u), samples_(static_cast<size_t>(period_) * channels),
          render_(std::move(render)), thread_([this] { run(); }) {}
    ~SyntheticDevice() {
        stopping_ = true;
        thread_.join();
    }
    SyntheticDevice(const SyntheticDevice&) = delete;
    SyntheticDevice& operator=(const SyntheticDevice&) = delete;

private:
    void run() {
        Ticker ticker(std::chrono::milliseconds(5));
        const auto start = std::chrono::steady_clock::now();
        for (uint64_t rendered = 0; !stopping_; ticker.wait()) {
            const std::chrono::duration<double> elapsed = std::chrono::steady_clock::now() - start;
            const auto due = static_cast<uint64_t>(elapsed.count() * rate_);
            for (; rendered <= due && !stopping_; rendered += period_) render_(samples_.data(), period_);
        }
    }

    uint32_t rate_;
    uint32_t period_;
    std::vector<float> samples_;
    Render render_;
    std::atomic<bool> stopping_{false};
    std::thread thread_;
};

} // namespace haus::audio
