// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once

#include "buffer.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>

namespace haus::audio {

constexpr double kMaxNativeDelayMs = 4000.0;
constexpr uint32_t kMaxDelayCapacityFrames = 262144u; // power of two: 5461 ms @ 48 kHz
constexpr uint32_t kSmallShiftMaxFrames = 576u;       // <= 12 ms @ 48 kHz uses short dual-tap Hann xfade
constexpr uint32_t kSmallCrossfadeFrames = 512u;      // ~10.7 ms @ 48 kHz
constexpr uint32_t kLargeDipFadeHalfFrames = 720u;    // 15 ms fade-out + 15 ms fade-in (zero comb echo!)

inline uint32_t next_power_of_two(uint32_t v) noexcept {
    if (v <= 1u) return 1u;
    --v;
    v |= v >> 1u;
    v |= v >> 2u;
    v |= v >> 4u;
    v |= v >> 8u;
    v |= v >> 16u;
    return v + 1u;
}

/**
 * Zero-RT-allocation bounded variable delay line supporting up to 4000 ms+ compensation.
 * Uses a short Hann dual-tap crossfade for fine adjustments (<= 12 ms) and a clean dip-fade
 * (fade-out -> zero-gain pointer snap -> fade-in) for large discontinuities (> 12 ms) so
 * widely separated taps never mix into audible comb filtering or double echoes.
 */
class SmoothDelayLine {
  public:
    enum class TransitionMode : uint8_t { None = 0, DualTapXfade = 1, DipFade = 2 };

    SmoothDelayLine(uint32_t sample_rate_hz, uint32_t channels, uint32_t max_delay_ms = 4000u)
        : channels_(std::clamp(channels, 1u, max_channels)) {
        const double needed =
            (static_cast<double>(std::min(max_delay_ms, 5000u)) * static_cast<double>(sample_rate_hz)) /
                1000.0 +
            64.0;
        const uint32_t raw_cap = static_cast<uint32_t>(std::min<double>(needed, kMaxDelayCapacityFrames));
        capacity_ = std::min(kMaxDelayCapacityFrames, std::max(1024u, next_power_of_two(raw_cap)));
        mask_ = capacity_ - 1u;
        ring_.assign(static_cast<size_t>(capacity_) * channels_, 0.0f);
    }

    uint32_t max_delay_frames() const noexcept { return capacity_ - 1u; }
    uint32_t current_delay_frames() const noexcept { return active_delay_; }
    uint32_t target_delay_frames() const noexcept { return target_delay_; }
    bool is_transitioning() const noexcept { return transition_remaining_ > 0u; }
    size_t buffer_bytes() const noexcept { return ring_.size() * sizeof(float); }

    void reset() noexcept {
        std::fill(ring_.begin(), ring_.end(), 0.0f);
        write_idx_ = 0u;
        active_delay_ = 0u;
        from_delay_ = 0u;
        target_delay_ = 0u;
        transition_remaining_ = 0u;
        transition_total_ = 0u;
        mode_ = TransitionMode::None;
        has_pending_ = false;
    }

    void set_target_delay_rt(uint32_t desired_frames, bool instant) noexcept {
        const uint32_t clamped = std::min(desired_frames, capacity_ - 1u);
        if (instant) {
            active_delay_ = clamped;
            from_delay_ = clamped;
            target_delay_ = clamped;
            transition_remaining_ = 0u;
            transition_total_ = 0u;
            mode_ = TransitionMode::None;
            has_pending_ = false;
            return;
        }
        if (clamped == target_delay_) return;
        if (transition_remaining_ == 0u) {
            begin_transition_rt(clamped);
        } else {
            pending_delay_ = clamped;
            has_pending_ = true;
        }
    }

    void process_frame_rt(float* samples, uint32_t active_ch) noexcept {
        const uint32_t ch = std::min(active_ch, channels_);
        const size_t w_base = static_cast<size_t>(write_idx_) * channels_;

        if (transition_remaining_ == 0u) {
            if (active_delay_ == 0u) {
                for (uint32_t c = 0u; c < ch; ++c) ring_[w_base + c] = samples[c];
                write_idx_ = (write_idx_ + 1u) & mask_;
                return;
            }
            const uint32_t r_idx = (write_idx_ - active_delay_) & mask_;
            const size_t r_base = static_cast<size_t>(r_idx) * channels_;
            for (uint32_t c = 0u; c < ch; ++c) {
                const float delayed = ring_[r_base + c];
                ring_[w_base + c] = samples[c];
                samples[c] = delayed;
            }
            write_idx_ = (write_idx_ + 1u) & mask_;
            return;
        }

        const uint32_t step = transition_total_ - transition_remaining_;
        if (mode_ == TransitionMode::DualTapXfade) {
            const double frac = static_cast<double>(step) / static_cast<double>(transition_total_);
            const float w_new = static_cast<float>(0.5 * (1.0 - std::cos(3.14159265358979323846 * frac)));
            const float w_old = 1.0f - w_new;
            const uint32_t r_old = (write_idx_ - from_delay_) & mask_;
            const uint32_t r_new = (write_idx_ - target_delay_) & mask_;
            const size_t old_base = static_cast<size_t>(r_old) * channels_;
            const size_t new_base = static_cast<size_t>(r_new) * channels_;
            for (uint32_t c = 0u; c < ch; ++c) {
                const float cur_in = samples[c];
                const float s_old = from_delay_ == 0u ? cur_in : ring_[old_base + c];
                const float s_new = target_delay_ == 0u ? cur_in : ring_[new_base + c];
                ring_[w_base + c] = cur_in;
                samples[c] = s_old * w_old + s_new * w_new;
            }
        } else {
            // Large discontinuity dip-fade: fade out old tap -> snap at 0 gain -> fade in new tap.
            const uint32_t half = transition_total_ / 2u;
            const bool fading_out = step < half;
            const uint32_t active_tap = fading_out ? from_delay_ : target_delay_;
            const double local_frac = fading_out
                                          ? static_cast<double>(step) / static_cast<double>(half)
                                          : static_cast<double>(step - half) / static_cast<double>(half);
            const float env = fading_out
                                  ? static_cast<float>(0.5 * (1.0 + std::cos(3.14159265358979323846 * local_frac)))
                                  : static_cast<float>(0.5 * (1.0 - std::cos(3.14159265358979323846 * local_frac)));
            const uint32_t r_tap = (write_idx_ - active_tap) & mask_;
            const size_t tap_base = static_cast<size_t>(r_tap) * channels_;
            for (uint32_t c = 0u; c < ch; ++c) {
                const float cur_in = samples[c];
                const float s_tap = active_tap == 0u ? cur_in : ring_[tap_base + c];
                ring_[w_base + c] = cur_in;
                samples[c] = s_tap * env;
            }
        }

        write_idx_ = (write_idx_ + 1u) & mask_;
        --transition_remaining_;
        if (transition_remaining_ == 0u) {
            active_delay_ = target_delay_;
            from_delay_ = target_delay_;
            mode_ = TransitionMode::None;
            if (has_pending_) {
                has_pending_ = false;
                if (pending_delay_ != active_delay_) begin_transition_rt(pending_delay_);
            }
        }
    }

  private:
    void begin_transition_rt(uint32_t next_delay) noexcept {
        from_delay_ = active_delay_;
        target_delay_ = next_delay;
        const uint32_t delta =
            next_delay >= active_delay_ ? (next_delay - active_delay_) : (active_delay_ - next_delay);
        if (delta <= kSmallShiftMaxFrames) {
            mode_ = TransitionMode::DualTapXfade;
            transition_total_ = kSmallCrossfadeFrames;
        } else {
            mode_ = TransitionMode::DipFade;
            transition_total_ = kLargeDipFadeHalfFrames * 2u;
        }
        transition_remaining_ = transition_total_;
    }

    uint32_t channels_{2u};
    uint32_t capacity_{1024u};
    uint32_t mask_{1023u};
    uint32_t write_idx_{0u};
    uint32_t active_delay_{0u};
    uint32_t from_delay_{0u};
    uint32_t target_delay_{0u};
    uint32_t transition_remaining_{0u};
    uint32_t transition_total_{0u};
    TransitionMode mode_{TransitionMode::None};
    uint32_t pending_delay_{0u};
    bool has_pending_{false};
    std::vector<float> ring_{};
};

/**
 * 32-tap, 128-phase Kaiser-windowed sinc band-limited polyphase FIR resampler (zero RT allocs).
 * Provides >85 dB stopband rejection and transparent passband response across 44.1/48/88.2/96 kHz
 * for continuous crystal clock-drift compensation without audible aliasing or phase discontinuities.
 */
class PolyphaseFirResampler {
  public:
    static constexpr uint32_t kTaps = 32u;
    static constexpr uint32_t kHalfTaps = kTaps / 2u; // 16
    static constexpr uint32_t kPhases = 128u;

    PolyphaseFirResampler() noexcept {
        build_filter_bank();
        reset();
    }

    static constexpr double group_delay_frames() noexcept {
        return static_cast<double>(kHalfTaps) - 0.5; // 15.5 frames
    }

    void reset() noexcept {
        phase_ = 0.0;
        primed_ = false;
        for (auto& h : hist_) h.fill(0.0f);
    }

    uint32_t process_rt(
        double step_ratio,
        const float* in_interleaved,
        uint32_t in_frames,
        float* out_interleaved,
        uint32_t max_out_frames,
        uint32_t ch
    ) noexcept {
        if (!in_interleaved || !out_interleaved || in_frames == 0u || max_out_frames == 0u ||
            ch == 0u || ch > max_channels) {
            return 0u;
        }
        const double ratio = std::clamp(step_ratio, 0.25, 4.0);
        if (!primed_) {
            for (uint32_t c = 0u; c < ch; ++c) hist_[c].fill(in_interleaved[c]);
            primed_ = true;
        }

        auto sample_at = [&](int64_t idx, uint32_t c) noexcept -> float {
            if (idx < 0) {
                const int64_t h = static_cast<int64_t>(kTaps) + idx;
                return (h >= 0 && h < static_cast<int64_t>(kTaps))
                           ? hist_[c][static_cast<size_t>(h)]
                           : hist_[c][0];
            }
            const uint32_t clamped = static_cast<uint32_t>(std::min<int64_t>(idx, in_frames - 1u));
            return in_interleaved[clamped * ch + c];
        };

        uint32_t written = 0u;
        while (phase_ < static_cast<double>(in_frames) && written < max_out_frames) {
            const int64_t center = static_cast<int64_t>(std::floor(phase_));
            const double frac = phase_ - static_cast<double>(center);
            const double fphase = frac * static_cast<double>(kPhases);
            const uint32_t p0 = std::min(kPhases - 1u, static_cast<uint32_t>(fphase));
            const uint32_t p1 = p0 + 1u;
            const float alpha = static_cast<float>(fphase - static_cast<double>(p0));
            const auto& k0 = kernels_[p0];
            const auto& k1 = kernels_[p1];

            // Strictly causal 32-tap window [center - 31 .. center]: never peeks into future blocks,
            // guaranteeing exact 15.5-frame linear-phase group delay and bit-identical block seams.
            const int64_t start_idx = center - static_cast<int64_t>(kTaps) + 1;
            for (uint32_t c = 0u; c < ch; ++c) {
                float acc = 0.0f;
                for (uint32_t t = 0u; t < kTaps; ++t) {
                    const float w = k0[t] + (k1[t] - k0[t]) * alpha;
                    acc += sample_at(start_idx + static_cast<int64_t>(t), c) * w;
                }
                out_interleaved[written * ch + c] = std::clamp(acc, -1.0f, 1.0f);
            }
            phase_ += ratio;
            ++written;
        }

        phase_ -= static_cast<double>(in_frames);
        for (uint32_t c = 0u; c < ch; ++c) {
            std::array<float, kTaps> next_hist{};
            for (uint32_t h = 0u; h < kTaps; ++h) {
                const int64_t src = static_cast<int64_t>(in_frames) - static_cast<int64_t>(kTaps) +
                                    static_cast<int64_t>(h);
                next_hist[h] = sample_at(src, c);
            }
            hist_[c] = next_hist;
        }
        return written;
    }

  private:
    static double bessel_i0(double x) noexcept {
        double sum = 1.0;
        double term = 1.0;
        const double half = x * 0.5;
        for (int k = 1; k <= 24; ++k) {
            term *= (half / static_cast<double>(k)) * (half / static_cast<double>(k));
            sum += term;
            if (term < 1e-13 * sum) break;
        }
        return sum;
    }

    void build_filter_bank() noexcept {
        constexpr double kPi = 3.14159265358979323846;
        constexpr double kBeta = 8.5;
        constexpr double kCutoff = 0.91; // flat passband to 20 kHz @ 48 kHz + deep stopband rejection
        const double inv_i0 = 1.0 / bessel_i0(kBeta);
        const double half = static_cast<double>(kHalfTaps);
        const double radius = half + 0.5;

        for (uint32_t p = 0u; p <= kPhases; ++p) {
            const double frac = static_cast<double>(p) / static_cast<double>(kPhases);
            double sum = 0.0;
            for (uint32_t t = 0u; t < kTaps; ++t) {
                const double x = (static_cast<double>(t) - (half - 0.5)) - frac;
                const double norm = x / radius;
                const double arg = 1.0 - norm * norm;
                const double win = arg > 0.0 ? bessel_i0(kBeta * std::sqrt(arg)) * inv_i0 : 0.0;
                const double sx = kPi * kCutoff * x;
                const double sinc = std::abs(sx) < 1e-9 ? 1.0 : std::sin(sx) / sx;
                const double coeff = kCutoff * sinc * win;
                kernels_[p][t] = static_cast<float>(coeff);
                sum += coeff;
            }
            const float inv = sum > 1e-9 ? static_cast<float>(1.0 / sum) : 1.0f;
            for (uint32_t t = 0u; t < kTaps; ++t) kernels_[p][t] *= inv;
        }
    }

    std::array<std::array<float, kTaps>, kPhases + 1u> kernels_{};
    std::array<std::array<float, kTaps>, max_channels> hist_{};
    double phase_{0.0};
    bool primed_{false};
};

} // namespace haus::audio
