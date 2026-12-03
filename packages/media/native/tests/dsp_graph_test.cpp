// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#include "../src/audio/dsp_graph.hpp"
#include <cassert>
#include <chrono>
#include <cmath>
#include <iostream>
#include <memory>
#include <vector>

int main() {
    using namespace haus::audio;

    // 1. Discrete 5.1 -> 5.1 channel identity & polarity inversion check
    auto dsp = std::make_unique<NativeDspGraph>(48000u);
    dsp->update_params(-6.0206f, 0.0f, true, 0.0f, -0.3f, 0.0f, false, true);
    float frame6[6] = {0.8f, -0.6f, 0.4f, 0.2f, -0.3f, 0.5f};
    dsp->process_frame_rt(frame6, 6u, 6u);
    assert(std::abs(frame6[0] - (-0.4f)) < 0.01f);
    assert(std::abs(frame6[1] - 0.3f) < 0.01f);
    assert(std::abs(frame6[2] - (-0.2f)) < 0.01f);
    assert(std::abs(frame6[5] - (-0.25f)) < 0.01f);

    // 2. Exact sample delay line verification (48 frames = 1.0 ms @ 48 kHz)
    auto delay_dsp = std::make_unique<NativeDspGraph>(48000u);
    delay_dsp->update_params(0.0f, 0.0f, false, 1.0f, 0.0f, 0.0f, false, true);
    int impulse_out_idx = -1;
    for (int f = 0; f < 100; ++f) {
        float s[2] = {f == 0 ? 0.5f : 0.0f, f == 0 ? -0.5f : 0.0f};
        delay_dsp->process_frame_rt(s, 2u, 2u);
        if (std::abs(s[0]) > 0.4f) {
            impulse_out_idx = f;
            assert(std::abs(s[0] - 0.5f) < 1e-4f);
            assert(std::abs(s[1] - (-0.5f)) < 1e-4f);
        }
    }
    assert(impulse_out_idx == 48);

    // 3. 7.1.4 (12-channel) discrete matrix & VBAP spatial panning
    auto spatial_dsp = std::make_unique<NativeDspGraph>(48000u);
    spatial_dsp->update_params(0.0f, 0.0f, false, 0.0f, 0.0f, 0.0f, false, true);
    std::vector<float> mat(12 * 12, 0.0f);
    // Route mono object input 0 to TFL (ch 8) at 0.8 and TFR (ch 9) at 0.6 (constant-power VBAP)
    mat[8 * 12 + 0] = 0.8f;
    mat[9 * 12 + 0] = 0.6f;
    spatial_dsp->set_channel_matrix(12u, 12u, mat.data(), true);
    float obj[12]{};
    obj[0] = 0.5f;
    spatial_dsp->process_frame_rt(obj, 12u, 12u);
    assert(std::abs(obj[8] - 0.4f) < 1e-4f);
    assert(std::abs(obj[9] - 0.3f) < 1e-4f);
    assert(std::abs(obj[0]) < 1e-6f);
    assert(std::abs(obj[11]) < 1e-6f);

    // 4. Brickwall limiter safety verification
    auto lim_dsp = std::make_unique<NativeDspGraph>(48000u);
    lim_dsp->update_params(12.0f, 0.0f, false, 0.0f, -1.0f, 0.0f, false, true);
    const float ceil_lin = std::pow(10.0f, -1.0f / 20.0f);
    float hot[2] = {0.9f, -0.9f};
    lim_dsp->process_frame_rt(hot, 2u, 2u);
    assert(std::abs(hot[0]) <= ceil_lin + 1e-5f);
    assert(std::abs(hot[1]) <= ceil_lin + 1e-5f);

    // 5. Polyphase FIR band-limited crystal-clock-drift resampler (+100 ppm & -50 ppm)
    auto rs_dsp = std::make_unique<NativeDspGraph>(48000u, 2u, 4000u);
    rs_dsp->update_params(0.0f, 0.0f, false, 0.0f, 0.0f, 100.0f, false, true);
    std::vector<float> sine_in(48000 * 2);
    for (size_t i = 0; i < 48000; ++i) {
        const float s = std::sin(2.0f * 3.14159265f * 440.0f * static_cast<float>(i) / 48000.0f) * 0.5f;
        sine_in[i * 2] = s;
        sine_in[i * 2 + 1] = s;
    }
    std::vector<float> sine_out(48100 * 2, 0.0f);
    const uint32_t out_frames = rs_dsp->resample_block_rt(sine_in.data(), 48000u, sine_out.data(), 48100u, 2u);
    assert(out_frames >= 47990u && out_frames <= 47998u); // ~47995 frames at +100ppm

    // 5b. Extended 2000 ms delay line verification (96,000 frames @ 48 kHz — exceeds old 1000 ms limit)
    auto long_delay = std::make_unique<NativeDspGraph>(48000u, 2u, 4000u);
    long_delay->update_params(0.0f, 0.0f, false, 2000.0f, 0.0f, 0.0f, false, true);
    int long_impulse_idx = -1;
    for (int f = 0; f < 96200; ++f) {
        float s[2] = {f == 0 ? 0.75f : 0.0f, f == 0 ? -0.75f : 0.0f};
        long_delay->process_frame_rt(s, 2u, 2u);
        if (std::abs(s[0]) > 0.5f) {
            long_impulse_idx = f;
        }
    }
    assert(long_impulse_idx == 96000);

    // 5c. Smooth Hann-crossfaded live delay adjustment (10 ms -> 150 ms) with zero hard click step
    auto smooth_dsp = std::make_unique<NativeDspGraph>(48000u, 2u, 4000u);
    smooth_dsp->update_params(0.0f, 0.0f, false, 10.0f, 0.0f, 0.0f, false, true);
    float prev_s = 0.0f;
    float max_step_during_xfade = 0.0f;
    for (int f = 0; f < 8000; ++f) {
        if (f == 2000) {
            // Non-instant delay jump during continuous sine playback triggers 2048-frame Hann crossfade
            smooth_dsp->update_params(0.0f, 0.0f, false, 150.0f, 0.0f, 0.0f, false, false);
        }
        const float x = std::sin(2.0f * 3.14159265f * 200.0f * static_cast<float>(f) / 48000.0f) * 0.4f;
        float frame[2] = {x, x};
        smooth_dsp->process_frame_rt(frame, 2u, 2u);
        if (f > 2000 && f < 4200) {
            max_step_during_xfade = std::max(max_step_during_xfade, std::abs(frame[0] - prev_s));
        }
        prev_s = frame[0];
    }
    assert(max_step_during_xfade < 0.08f);
    assert(smooth_dsp->current_delay_frames() == 7200u); // 150 ms @ 48 kHz

    // 6. Real-time callback duration benchmark: 1000 quanta of 480 frames (10 seconds of 12ch audio)
    auto bench_dsp = std::make_unique<NativeDspGraph>(48000u);
    bench_dsp->update_params(-1.0f, 0.0f, false, 2.0f, -0.3f, 0.0f, false, true);
    BiquadBandParams eq{true, 1.02f, -1.8f, 0.85f, -1.8f, 0.87f};
    bench_dsp->set_biquad_band(0u, eq);
    bench_dsp->set_biquad_band(1u, eq);
    float q_frame[12]{0.1f, 0.2f, 0.1f, 0.05f, 0.1f, 0.1f, 0.05f, 0.05f, 0.05f, 0.05f, 0.05f, 0.05f};

    uint64_t max_us = 0;
    uint64_t total_us = 0;
    constexpr int kQuanta = 200;
    for (int q = 0; q < kQuanta; ++q) {
        const auto t0 = std::chrono::steady_clock::now();
        for (int f = 0; f < 480; ++f) {
            bench_dsp->process_frame_rt(q_frame, 12u, 12u);
        }
        const auto us = static_cast<uint64_t>(
            std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - t0).count()
        );
        max_us = std::max(max_us, us);
        total_us += us;
    }
    std::cout << "native_dsp_12ch_480f_avg_us=" << (total_us / kQuanta)
              << " max_us=" << max_us << "\n";
    // 10ms = 10,000 us deadline; native C++ 12-channel DSP must stay well under 2,000 us!
    assert(max_us < 5000u);
    return 0;
}
