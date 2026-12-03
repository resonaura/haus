// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#include "../macos-hal/shm_ring.hpp"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <iostream>
#include <thread>
#include <unistd.h>
#include <vector>

int main(int argc, char** argv) {
    if (argc < 5) {
        std::cerr << "usage: hal_ipc_producer <shm-path> <sample-rate> <channels> <total-frames>\n";
        return 2;
    }
    const char* shm_path = argv[1];
    const uint32_t rate = static_cast<uint32_t>(std::strtoul(argv[2], nullptr, 10));
    const uint32_t ch = static_cast<uint32_t>(std::strtoul(argv[3], nullptr, 10));
    const uint64_t total_frames = std::strtoull(argv[4], nullptr, 10);

    haus::hal::ShmRingMapping mapping;
    if (!mapping.open(shm_path, true) || !mapping.ring()) {
        std::cerr << "failed to open shm\n";
        return 3;
    }
    auto* ring = mapping.ring();
    ring->sample_rate.store(rate, std::memory_order_release);
    ring->channels.store(ch, std::memory_order_release);
    ring->producer_pid.store(static_cast<uint32_t>(::getpid()), std::memory_order_relaxed);
    ring->io_running.store(true, std::memory_order_release);
    if (argc > 5 && std::string(argv[5]) == "wait-consumer") {
        // Driver-only fixture starts only after the consumer discards pre-connection PCM.
        for (int i = 0; i < 1000 && !ring->consumer_connected.load(std::memory_order_acquire); ++i) {
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
        if (!ring->consumer_connected.load(std::memory_order_acquire)) return 4;
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }

    const uint32_t kBlock = argc > 6 && std::string(argv[6]) == "burst"
        ? static_cast<uint32_t>(std::min<uint64_t>(total_frames, haus::hal::kRingCapacityFrames)) : 256u;
    std::vector<float> buf(kBlock * ch, 0.0f);
    uint64_t produced = 0;

    while (produced < total_frames) {
        const uint32_t chunk = static_cast<uint32_t>(std::min<uint64_t>(kBlock, total_frames - produced));
        for (uint32_t f = 0; f < chunk; ++f) {
            const double t = static_cast<double>(produced + f) / static_cast<double>(rate);
            const float tone = 0.25f * std::sin(2.0f * 3.1415926535f * 440.0f * static_cast<float>(t));
            buf[f * ch + 0] = tone;
            for (uint32_t c = 1; c < ch; ++c) {
                buf[f * ch + c] = 0.05f * static_cast<float>(c + 1);
            }
        }
        uint32_t offset = 0;
        while (offset < chunk) {
            const uint32_t wrote = ring->write_interleaved(buf.data() + offset * ch, chunk - offset, ch);
            offset += wrote;
            if (offset < chunk) std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
        produced += chunk;
    }

    // Keep header alive briefly until consumer drains all produced frames
    for (int wait = 0; wait < 200; ++wait) {
        if (ring->read_frame.load(std::memory_order_acquire) >= produced) break;
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    ring->io_running.store(false, std::memory_order_release);
    return 0;
}
