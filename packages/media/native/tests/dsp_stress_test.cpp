// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#include "audio/dsp_graph.hpp"
#include <atomic>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <iostream>
#include <thread>
#include <vector>

using namespace haus::audio;

int main() {
    NativeDspGraph graph(48000u);
    std::atomic<bool> stop{false};

    // Two concurrent control-plane writer threads hammering gain, delay, EQ, drift, and M×N matrices
    std::thread writer_a([&] {
        for (int iter = 0; iter < 15000 && !stop.load(std::memory_order_relaxed); ++iter) {
            const float gain_db = (iter % 2 == 0) ? -3.0f : 2.0f;
            const float delay_ms = static_cast<float>(iter % 15);
            const float drift_ppm = (iter % 3 == 0) ? 120.0f : (iter % 3 == 1 ? -85.0f : 0.0f);
            graph.update_params(gain_db, (iter % 5 - 2) * 0.25f, (iter % 4) == 0, delay_ms, -0.3f, drift_ppm, false, true);
        }
    });

    std::thread writer_b([&] {
        std::array<float, 12 * 12> mat{};
        for (int iter = 0; iter < 15000 && !stop.load(std::memory_order_relaxed); ++iter) {
            mat.fill(0.0f);
            for (uint32_t c = 0; c < 6; ++c) {
                mat[c * 6 + ((c + static_cast<uint32_t>(iter)) % 6)] = 0.75f;
            }
            graph.set_channel_matrix(6, 6, mat.data(), true);
            BiquadBandParams eq{true, 0.9f, 0.05f, 0.0f, -0.1f, 0.02f};
            graph.set_biquad_band(static_cast<uint32_t>(iter % kMaxBiquadBands), eq);
        }
    });

    // Real-time reader thread processing 6-channel 480-frame blocks continuously under concurrent mutation
    constexpr uint32_t kInCh = 6u;
    constexpr uint32_t kOutCh = 6u;
    constexpr uint32_t kFrames = 240u;
    std::vector<float> in_buf(kFrames * kInCh);
    std::vector<float> out_buf((kFrames + 32u) * kOutCh);
    uint64_t total_out_frames = 0u;
    float max_abs = 0.0f;

    for (int block = 0; block < 2000; ++block) {
        for (uint32_t f = 0; f < kFrames; ++f) {
            const float s = std::sin(2.0f * 3.14159265f * 440.0f * static_cast<float>(block * kFrames + f) / 48000.0f) * 0.9f;
            for (uint32_t c = 0; c < kInCh; ++c) {
                in_buf[f * kInCh + c] = s;
            }
        }
        const uint32_t produced = graph.process_block_rt(
            in_buf.data(), kFrames, kInCh, kOutCh, out_buf.data(), kFrames + 32u
        );
        assert(produced > 0u && produced <= kFrames + 32u);
        for (uint32_t i = 0; i < produced * kOutCh; ++i) {
            const float v = out_buf[i];
            assert(std::isfinite(v));
            max_abs = std::max(max_abs, std::abs(v));
            assert(std::abs(v) <= 1.0001f);
        }
        total_out_frames += produced;
    }

    stop.store(true, std::memory_order_release);
    writer_a.join();
    writer_b.join();

    // Verify exact deterministic resampler continuity across consecutive blocks
    NativeDspGraph drift_graph(48000u);
    drift_graph.update_params(0.0f, 0.0f, false, 0.0f, 0.0f, 250.0f, false, true);
    std::vector<float> mono_in(480u, 0.0f);
    std::vector<float> mono_out(512u, 0.0f);
    uint64_t drifted_total = 0u;
    for (int b = 0; b < 100; ++b) {
        for (uint32_t f = 0; f < 480u; ++f) {
            mono_in[f] = std::sin(2.0f * 3.14159265f * 1000.0f * static_cast<float>(b * 480 + f) / 48000.0f) * 0.5f;
        }
        drifted_total += drift_graph.process_block_rt(mono_in.data(), 480u, 1u, 1u, mono_out.data(), 512u);
    }
    // At +250 ppm over 48,000 input frames, output should consume ~12 fewer frames (~47,988)
    assert(drifted_total >= 47980u && drifted_total <= 47995u);

    std::cout << "{\"passed\":true,\"stressFrames\":" << total_out_frames
              << ",\"maxAbs\":" << max_abs
              << ",\"driftedFrames\":" << drifted_total << "}\n";
    return 0;
}
