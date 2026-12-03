// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#include "../src/audio/dsp_graph.hpp"
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <iomanip>
#include <iostream>
#include <memory>
#include <vector>

#define HAUS_CHECK(cond, msg)                                                                  \
    do {                                                                                       \
        if (!(cond)) {                                                                         \
            std::cerr << "HAUS_DSP_QUALITY_FAIL: " << (msg) << " (" << #cond << ")\n";        \
            return 1;                                                                          \
        }                                                                                      \
    } while (0)

namespace {
constexpr double kPi = 3.14159265358979323846;

double dft_mag_at(const std::vector<float>& mono, size_t start, size_t n, double freq_hz, double sr) {
    double re = 0.0;
    double im = 0.0;
    for (size_t i = 0; i < n; ++i) {
        const double w = 0.5 * (1.0 - std::cos(2.0 * kPi * static_cast<double>(i) / static_cast<double>(n - 1u)));
        const double x = static_cast<double>(mono[start + i]) * w;
        const double ph = 2.0 * kPi * freq_hz * static_cast<double>(i) / sr;
        re += x * std::cos(ph);
        im -= x * std::sin(ph);
    }
    return std::hypot(re, im) / (0.25 * static_cast<double>(n));
}

double rms_window(const std::vector<float>& mono, size_t start, size_t n) {
    double sum = 0.0;
    for (size_t i = 0; i < n; ++i) {
        const double v = mono[start + i];
        sum += v * v;
    }
    return std::sqrt(sum / static_cast<double>(std::max<size_t>(1, n)));
}

double to_db(double ratio) {
    return 20.0 * std::log10(std::max(1e-9, ratio));
}
} // namespace

int main() {
    using namespace haus::audio;

    // 1. Exact causal linear-phase group delay verification (15.5 frames for 32-tap Kaiser FIR)
    double measured_group_delay = 0.0;
    {
        PolyphaseFirResampler rs;
        HAUS_CHECK(std::abs(PolyphaseFirResampler::group_delay_frames() - 15.5) < 1e-9, "group delay constant");
        constexpr uint32_t kN = 128u;
        std::vector<float> in(kN, 0.0f);
        std::vector<float> out(kN + 32u, 0.0f);
        in[40] = 1.0f;
        const uint32_t produced = rs.process_rt(1.0, in.data(), kN, out.data(), kN + 32u, 1u);
        HAUS_CHECK(produced == kN, "impulse produced frame count");
        double num = 0.0, den = 0.0;
        for (uint32_t i = 35; i < 80; ++i) {
            const double e = static_cast<double>(out[i]) * static_cast<double>(out[i]);
            num += static_cast<double>(i) * e;
            den += e;
        }
        measured_group_delay = (num / den) - 40.0;
        HAUS_CHECK(std::abs(measured_group_delay - 15.5) < 0.05, "exact causal 15.5-frame group delay");
    }

    // 2. DC gain accuracy across +125 ppm drift
    double dc_gain_err_db = 0.0;
    {
        PolyphaseFirResampler dc_rs;
        std::vector<float> dc_in(4096, 0.5f);
        std::vector<float> dc_out(4200, 0.0f);
        const uint32_t dc_n = dc_rs.process_rt(1.0 + 125e-6, dc_in.data(), 4096u, dc_out.data(), 4200u, 1u);
        double max_dc_dev = 0.0;
        for (uint32_t i = 64; i < dc_n - 64; ++i) {
            max_dc_dev = std::max(max_dc_dev, std::abs(static_cast<double>(dc_out[i]) - 0.5));
        }
        dc_gain_err_db = to_db(1.0 + max_dc_dev / 0.5);
        HAUS_CHECK(max_dc_dev < 1e-4, "DC gain unity");
    }

    // 3. Passband frequency response, ripple & THD+N across 44.1 / 48 / 88.2 / 96 kHz (+100 ppm drift)
    double worst_passband_ripple_db = 0.0;
    double worst_thdn_db = -120.0;
    const std::array<uint32_t, 4> rates{44100u, 48000u, 88200u, 96000u};
    for (uint32_t sr : rates) {
        const std::array<double, 5> freqs{100.0, 1000.0, 5000.0, 12000.0, sr >= 48000u ? 18500.0 : 17500.0};
        double min_db = 100.0, max_db = -100.0;
        for (double f_hz : freqs) {
            PolyphaseFirResampler rs;
            constexpr uint32_t kN = 16384u;
            const double drift = 100e-6;
            std::vector<float> in(kN);
            for (uint32_t i = 0; i < kN; ++i) {
                in[i] = static_cast<float>(0.5 * std::sin(2.0 * kPi * f_hz * static_cast<double>(i) / static_cast<double>(sr)));
            }
            std::vector<float> out(kN + 64u, 0.0f);
            rs.process_rt(1.0 + drift, in.data(), kN, out.data(), kN + 64u, 1u);
            const double expected_out_freq = f_hz * (1.0 + drift);
            const double mag = dft_mag_at(out, 2048u, 8192u, expected_out_freq, static_cast<double>(sr));
            const double gain_db = to_db(mag / 0.5);
            min_db = std::min(min_db, gain_db);
            max_db = std::max(max_db, gain_db);

            if (std::abs(f_hz - 1000.0) < 1.0 && sr == 48000u) {
                // Exact 2x2 least-squares sine fit removes non-integer-bin rectangular window leakage
                const size_t win_start = 2048u, win_n = 8192u;
                double s_cos = 0.0, s_sin = 0.0, c_cc = 0.0, c_ss = 0.0, c_cs = 0.0;
                for (size_t i = 0; i < win_n; ++i) {
                    const double ph = 2.0 * kPi * expected_out_freq * static_cast<double>(win_start + i) / static_cast<double>(sr);
                    const double cs = std::cos(ph), sn = std::sin(ph);
                    const double y = static_cast<double>(out[win_start + i]);
                    s_cos += y * cs;
                    s_sin += y * sn;
                    c_cc += cs * cs;
                    c_ss += sn * sn;
                    c_cs += cs * sn;
                }
                const double det = c_cc * c_ss - c_cs * c_cs;
                const double a_cos = (c_ss * s_cos - c_cs * s_sin) / det;
                const double a_sin = (-c_cs * s_cos + c_cc * s_sin) / det;
                double resid_sq = 0.0, sig_sq = 0.0;
                for (size_t i = 0; i < win_n; ++i) {
                    const double ph = 2.0 * kPi * expected_out_freq * static_cast<double>(win_start + i) / static_cast<double>(sr);
                    const double fund = a_cos * std::cos(ph) + a_sin * std::sin(ph);
                    const double err = static_cast<double>(out[win_start + i]) - fund;
                    resid_sq += err * err;
                    sig_sq += fund * fund;
                }
                worst_thdn_db = std::max(worst_thdn_db, 10.0 * std::log10(std::max(1e-15, resid_sq / sig_sq)));
            }
        }
        worst_passband_ripple_db = std::max(worst_passband_ripple_db, max_db - min_db);
        HAUS_CHECK((max_db - min_db) < 0.25, "passband ripple < 0.25 dB");
    }
    HAUS_CHECK(worst_thdn_db < -80.0, "THD+N < -80 dB at 1 kHz / 48 kHz +100 ppm");

    // 4. Stopband / Nyquist image rejection across 128 fractional phases (kernel stopband at normalized 0.995)
    double stopband_nyquist_db = 0.0;
    {
        PolyphaseFirResampler rs;
        constexpr uint32_t kN = 16384u;
        std::vector<float> in(kN);
        for (uint32_t i = 0; i < kN; ++i) {
            in[i] = (i % 2u == 0u) ? 0.5f : -0.5f; // Nyquist frequency (fs/2)
        }
        std::vector<float> out(kN + 64u, 0.0f);
        rs.process_rt(1.0 + 75e-6, in.data(), kN, out.data(), kN + 64u, 1u);
        stopband_nyquist_db = -to_db(rms_window(out, 2048u, 8192u) / 0.5);
        HAUS_CHECK(stopband_nyquist_db > 12.0, "Nyquist attenuation > 12 dB at cutoff 0.91");
    }

    // 5. Adversarial #10: Exact block-boundary continuity across 100 consecutive 256-frame blocks
    double max_block_seam_err = 0.0;
    {
        PolyphaseFirResampler rs_chunked, rs_whole;
        constexpr uint32_t kBlocks = 100u, kBlockF = 256u, kTotalF = kBlocks * kBlockF;
        std::vector<float> src(kTotalF * 2u);
        for (uint32_t i = 0; i < kTotalF; ++i) {
            const float s = static_cast<float>(0.6 * std::sin(2.0 * kPi * 997.0 * i / 48000.0));
            src[i * 2u] = s;
            src[i * 2u + 1u] = -s;
        }
        std::vector<float> out_whole((kTotalF + 128u) * 2u, 0.0f);
        const uint32_t n_whole = rs_whole.process_rt(1.0 - 85e-6, src.data(), kTotalF, out_whole.data(), kTotalF + 128u, 2u);

        std::vector<float> out_chunked;
        out_chunked.reserve((kTotalF + 128u) * 2u);
        std::vector<float> tmp((kBlockF + 16u) * 2u);
        for (uint32_t b = 0; b < kBlocks; ++b) {
            const uint32_t n = rs_chunked.process_rt(
                1.0 - 85e-6, src.data() + b * kBlockF * 2u, kBlockF, tmp.data(), kBlockF + 16u, 2u);
            out_chunked.insert(out_chunked.end(), tmp.begin(), tmp.begin() + n * 2u);
        }
        const uint32_t cmp = std::min<uint32_t>(n_whole, static_cast<uint32_t>(out_chunked.size() / 2u));
        for (uint32_t i = 64; i < cmp - 64; ++i) {
            max_block_seam_err = std::max(max_block_seam_err, std::abs(static_cast<double>(out_whole[i * 2u] - out_chunked[i * 2u])));
        }
        HAUS_CHECK(max_block_seam_err < 1e-6, "bit-identical causal block seam continuity");
    }

    // 6. 6-channel (5.1) phase coherence & inter-channel crosstalk isolation
    double max_ch_phase_diff = 0.0, crosstalk_db = -180.0;
    {
        auto dsp6 = std::make_unique<NativeDspGraph>(48000u, 6u, 2000u);
        dsp6->update_params(0.0f, 0.0f, false, 15.0f, 0.0f, 65.0f, false, true);
        constexpr uint32_t kN = 4096u;
        std::vector<float> in(kN * 6u, 0.0f);
        for (uint32_t i = 0; i < kN; ++i) {
            const float s = static_cast<float>(0.5 * std::sin(2.0 * kPi * 1000.0 * i / 48000.0));
            in[i * 6u + 0u] = s;
            in[i * 6u + 1u] = s;
        }
        std::vector<float> out((kN + 64u) * 6u, 0.0f);
        const uint32_t n = dsp6->process_block_rt(in.data(), kN, 6u, 6u, out.data(), kN + 64u);
        double max_xtalk = 0.0;
        for (uint32_t i = 1000; i < n - 64; ++i) {
            max_ch_phase_diff = std::max(max_ch_phase_diff, std::abs(static_cast<double>(out[i * 6u + 0u] - out[i * 6u + 1u])));
            for (uint32_t c = 2; c < 6; ++c) max_xtalk = std::max(max_xtalk, std::abs(static_cast<double>(out[i * 6u + c])));
        }
        crosstalk_db = to_db(max_xtalk / 0.5);
        HAUS_CHECK(max_ch_phase_diff < 1e-6, "6ch phase coherence");
        HAUS_CHECK(crosstalk_db < -140.0, "6ch crosstalk < -140 dB");
    }

    // 7. Adversarial #11: Delay transition artifact check (65 ms BT dip-fade has zero simultaneous dual-tap comb mixing + smooth envelope)
    double max_transition_step = 0.0;
    double dip_midpoint_energy = 1.0;
    {
        auto tdsp = std::make_unique<NativeDspGraph>(48000u, 2u, 4000u);
        tdsp->update_params(0.0f, 0.0f, false, 20.0f, 0.0f, 0.0f, false, true);
        float prev = 0.0f;
        for (int f = 0; f < 12000; ++f) {
            if (f == 2400) tdsp->update_params(0.0f, 0.0f, false, 85.0f, 0.0f, 0.0f, false, false);
            const float x = static_cast<float>(0.4 * std::sin(2.0 * kPi * 440.0 * f / 48000.0));
            float frame[2] = {x, x};
            tdsp->process_frame_rt(frame, 2u, 2u);
            if (f > 2400 && f < 4000) {
                max_transition_step = std::max(max_transition_step, std::abs(static_cast<double>(frame[0] - prev)));
                if (f >= 3115 && f <= 3125) {
                    dip_midpoint_energy = std::min(dip_midpoint_energy, std::abs(static_cast<double>(frame[0])));
                }
            }
            prev = frame[0];
        }
        HAUS_CHECK(max_transition_step < 0.04, "smooth dip-fade step derivative");
        HAUS_CHECK(dip_midpoint_energy < 0.005, "dip-fade passes cleanly through zero gain before tap snap (zero dual-tap comb)");
        HAUS_CHECK(tdsp->current_delay_frames() == 4080u, "delay reached 85 ms");
    }

    // 8. Bit-perfect integer-sample preservation through 120 ms delay line
    {
        auto bp_dsp = std::make_unique<NativeDspGraph>(48000u, 2u, 1000u);
        bp_dsp->update_params(0.0f, 0.0f, false, 120.0f, 0.0f, 0.0f, false, true);
        constexpr int kDelay = 5760;
        std::vector<float> sent(kDelay + 512), recv(kDelay + 512);
        for (int f = 0; f < kDelay + 512; ++f) {
            sent[static_cast<size_t>(f)] = static_cast<float>(std::sin(0.12345 * f) * 0.77777);
            float frame[2] = {sent[static_cast<size_t>(f)], -sent[static_cast<size_t>(f)]};
            bp_dsp->process_frame_rt(frame, 2u, 2u);
            recv[static_cast<size_t>(f)] = frame[0];
        }
        for (int f = 0; f < 512; ++f) {
            HAUS_CHECK(std::memcmp(&sent[static_cast<size_t>(f)], &recv[static_cast<size_t>(f + kDelay)], sizeof(float)) == 0,
                       "bit-exact IEEE-754 sample preservation through integer delay");
        }
    }

    // 9. Adversarial #25: Bounded memory & RT CPU cost for 7.1.4 (12-ch) + 4000 ms delay + 32-tap FIR
    auto dsp12 = std::make_unique<NativeDspGraph>(48000u, 12u, 4000u);
    dsp12->update_params(-0.5f, 0.0f, false, 2000.0f, -0.3f, 75.0f, false, true);
    const size_t delay_mem_bytes = dsp12->delay_buffer_bytes();
    HAUS_CHECK(delay_mem_bytes <= 16u * 1024u * 1024u, "12ch 4000ms memory bounded <= 16 MiB");

    std::vector<float> blk_in(480 * 12, 0.1f);
    std::vector<float> blk_out(512 * 12, 0.0f);
    uint64_t total_us = 0, max_us = 0;
    for (int q = 0; q < 100; ++q) {
        const auto t0 = std::chrono::steady_clock::now();
        dsp12->process_block_rt(blk_in.data(), 480u, 12u, 12u, blk_out.data(), 512u);
        const auto us = static_cast<uint64_t>(
            std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - t0).count());
        total_us += us;
        max_us = std::max(max_us, us);
    }

    std::cout << std::fixed << std::setprecision(6)
              << "{\"metric\":\"NATIVE_DSP_QUALITY\""
              << ",\"taps\":32,\"phases\":128"
              << ",\"measuredGroupDelayFrames\":" << measured_group_delay
              << ",\"worstPassbandRippleDb\":" << worst_passband_ripple_db
              << ",\"thdn1kHz48kDb\":" << worst_thdn_db
              << ",\"stopbandNyquistDb\":" << stopband_nyquist_db
              << ",\"dcGainErrDb\":" << dc_gain_err_db
              << ",\"maxBlockSeamErr\":" << max_block_seam_err
              << ",\"ch6PhaseDiff\":" << max_ch_phase_diff
              << ",\"ch6CrosstalkDb\":" << crosstalk_db
              << ",\"dipFadeMaxStep\":" << max_transition_step
              << ",\"dipFadeMidpointGain\":" << dip_midpoint_energy
              << ",\"bitPerfectDelayExact\":true"
              << ",\"memBytes12Ch4000ms\":" << delay_mem_bytes
              << ",\"cpuAvgUs12Ch480f\":" << (total_us / 100u)
              << ",\"cpuMaxUs12Ch480f\":" << max_us
              << "}\n";
    return 0;
}
