// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once

#include "buffer.hpp"
#include "polyphase_resampler.hpp"
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <ios>
#include <mutex>

namespace haus::audio {

constexpr uint32_t kMaxBiquadBands = 8u;
constexpr uint32_t kMaxDelayFrames = kMaxDelayCapacityFrames; // up to 4000 ms+ preallocated, zero RT allocs

struct BiquadBandParams {
    bool enabled{false};
    float b0{1.0f}, b1{0.0f}, b2{0.0f};
    float a1{0.0f}, a2{0.0f};
};

struct NativeDspConfig {
    float gain_linear{1.0f};
    float balance{0.0f};
    float polarity{1.0f};
    float limiter_ceiling{0.966f}; // -0.3 dBFS
    uint32_t delay_frames{0u};
    float drift_ppm{0.0f};
    bool bypass{false};
    bool matrix_enabled{false};
    uint32_t matrix_in_ch{2u};
    uint32_t matrix_out_ch{2u};
    std::array<float, max_channels * max_channels> matrix{};
    std::array<BiquadBandParams, kMaxBiquadBands> eq{};
};

/**
 * Zero-allocation, wait-free RT native C++ DSP & spatial/matrix processor.
 * Uses a 3-slot wait-free triple buffer (back / middle+dirty / front) so rapid concurrent
 * control-thread updates NEVER overwrite the slot currently being read by the RT audio thread.
 */
class NativeDspGraph {
  public:
    explicit NativeDspGraph(
        uint32_t sample_rate_hz = 48000u,
        uint32_t alloc_channels = max_channels,
        uint32_t max_delay_ms = 4000u
    ) : rate_(sample_rate_hz), delay_line_(sample_rate_hz, alloc_channels, max_delay_ms) {
        for (auto& s : slots_) init_identity_matrix(s);
        init_identity_matrix(staged_);
        const double tau_samples = std::max(1.0, static_cast<double>(rate_) * 0.015);
        ramp_alpha_ = static_cast<float>(1.0 - std::exp(-1.0 / tau_samples));
        reset_state();
    }

    uint32_t max_delay_frames() const noexcept { return delay_line_.max_delay_frames(); }
    uint32_t current_delay_frames() const noexcept { return delay_line_.current_delay_frames(); }
    size_t delay_buffer_bytes() const noexcept { return delay_line_.buffer_bytes(); }
    static constexpr double resampler_group_delay_frames() noexcept {
        return PolyphaseFirResampler::group_delay_frames();
    }

    void reset_state() noexcept {
        for (auto& band : biquad_z1_) band.fill(0.0f);
        for (auto& band : biquad_z2_) band.fill(0.0f);
        delay_line_.reset();
        const auto& cfg = acquire_rt_config();
        cur_gain_ = cfg.gain_linear;
        cur_balance_ = cfg.balance;
        limiter_env_ = 1.0f;
        resampler_.reset();
    }

    // Control-thread API (non-RT): serializes writers, copies to private back slot, publishes wait-free.
    void update_params(
        float gain_db,
        float balance,
        bool phase_invert,
        float delay_ms,
        float limiter_ceiling_db,
        float drift_ppm,
        bool bypass,
        bool instant = false
    ) noexcept {
        std::lock_guard lock(writer_mutex_);
        const float clamped_db = std::clamp(gain_db, -96.0f, 24.0f);
        staged_.gain_linear = clamped_db <= -95.0f ? 0.0f : std::pow(10.0f, clamped_db / 20.0f);
        staged_.balance = std::clamp(balance, -1.0f, 1.0f);
        staged_.polarity = phase_invert ? -1.0f : 1.0f;
        const double delay_f =
            std::clamp(static_cast<double>(delay_ms), 0.0, kMaxNativeDelayMs) * rate_ / 1000.0;
        staged_.delay_frames =
            static_cast<uint32_t>(std::min<double>(std::llround(delay_f), delay_line_.max_delay_frames()));
        const float ceil_db = std::clamp(limiter_ceiling_db, -24.0f, 0.0f);
        staged_.limiter_ceiling = std::pow(10.0f, ceil_db / 20.0f);
        staged_.drift_ppm = std::clamp(drift_ppm, -500.0f, 500.0f);
        staged_.bypass = bypass;
        if (instant) {
            instant_snap_.store(true, std::memory_order_release);
        }
        publish_staged_locked();
    }

    void set_biquad_band(uint32_t idx, const BiquadBandParams& band) noexcept {
        if (idx >= kMaxBiquadBands) return;
        std::lock_guard lock(writer_mutex_);
        staged_.eq[idx] = band;
        publish_staged_locked();
    }

    void set_channel_matrix(
        uint32_t in_ch,
        uint32_t out_ch,
        const float* gains_row_major,
        bool enabled = true
    ) noexcept {
        if (in_ch == 0u || out_ch == 0u) return;
        std::lock_guard lock(writer_mutex_);
        staged_.matrix_in_ch = std::clamp(in_ch, 1u, max_channels);
        staged_.matrix_out_ch = std::clamp(out_ch, 1u, max_channels);
        staged_.matrix_enabled = enabled;
        staged_.matrix.fill(0.0f);
        if (gains_row_major) {
            for (uint32_t o = 0; o < staged_.matrix_out_ch; ++o) {
                for (uint32_t i = 0; i < staged_.matrix_in_ch; ++i) {
                    const float v = gains_row_major[o * in_ch + i];
                    staged_.matrix[o * max_channels + i] = std::isfinite(v) ? v : 0.0f;
                }
            }
        }
        publish_staged_locked();
    }

    // Real-time-safe in-place frame processing (0 heap allocations, 0 locks, wait-free triple buffer).
    void process_frame_rt(float* frame_samples, uint32_t in_ch, uint32_t out_ch) noexcept {
        if (!frame_samples || in_ch == 0u || out_ch == 0u) return;
        const auto& cfg = acquire_rt_config();
        process_frame_with_cfg_rt(cfg, frame_samples, in_ch, out_ch);
    }

    // Real-time-safe block processing combining M×N matrix, EQ, delay, gain, limiter, and drift resampling.
    uint32_t process_block_rt(
        const float* in_interleaved,
        uint32_t in_frames,
        uint32_t in_ch,
        uint32_t out_ch,
        float* out_interleaved,
        uint32_t max_out_frames
    ) noexcept {
        if (!in_interleaved || !out_interleaved || in_frames == 0u || max_out_frames == 0u ||
            in_ch == 0u || out_ch == 0u || in_ch > max_channels || out_ch > max_channels) {
            return 0u;
        }
        const auto& cfg = acquire_rt_config();
        const uint32_t proc_frames = std::min(in_frames, max_out_frames);
        const bool need_resample = !cfg.bypass && std::abs(cfg.drift_ppm) >= 0.01f;

        if (!need_resample) {
            std::array<float, max_channels> work{};
            for (uint32_t f = 0; f < proc_frames; ++f) {
                work.fill(0.0f);
                for (uint32_t c = 0; c < in_ch; ++c) {
                    const float s = in_interleaved[f * in_ch + c];
                    work[c] = std::isfinite(s) ? s : 0.0f;
                }
                process_frame_with_cfg_rt(cfg, work.data(), in_ch, out_ch);
                for (uint32_t c = 0; c < out_ch; ++c) {
                    out_interleaved[f * out_ch + c] = work[c];
                }
            }
            return proc_frames;
        }

        // Process into scratch (bounded by preallocated block buffer) then apply Hermite drift resampler.
        constexpr uint32_t kMaxChunk = 2048u;
        uint32_t in_offset = 0u;
        uint32_t total_out = 0u;
        while (in_offset < in_frames && total_out < max_out_frames) {
            const uint32_t chunk = std::min(kMaxChunk, in_frames - in_offset);
            std::array<float, max_channels> work{};
            for (uint32_t f = 0; f < chunk; ++f) {
                work.fill(0.0f);
                for (uint32_t c = 0; c < in_ch; ++c) {
                    const float s = in_interleaved[(in_offset + f) * in_ch + c];
                    work[c] = std::isfinite(s) ? s : 0.0f;
                }
                process_frame_with_cfg_rt(cfg, work.data(), in_ch, out_ch);
                for (uint32_t c = 0; c < out_ch; ++c) {
                    block_scratch_[f * out_ch + c] = work[c];
                }
            }
            const uint32_t produced = resample_with_cfg_rt(
                cfg,
                block_scratch_.data(),
                chunk,
                out_interleaved + static_cast<size_t>(total_out) * out_ch,
                max_out_frames - total_out,
                out_ch
            );
            total_out += produced;
            in_offset += chunk;
        }
        return total_out;
    }

    // 4-point Hermite adaptive crystal clock-drift resampler (0 heap allocations).
    uint32_t resample_block_rt(
        const float* in_interleaved,
        uint32_t in_frames,
        float* out_interleaved,
        uint32_t max_out_frames,
        uint32_t ch
    ) noexcept {
        if (!in_interleaved || !out_interleaved || in_frames == 0u || ch == 0u || ch > max_channels) {
            return 0u;
        }
        const auto& cfg = acquire_rt_config();
        return resample_with_cfg_rt(cfg, in_interleaved, in_frames, out_interleaved, max_out_frames, ch);
    }

  private:
    static constexpr uint32_t kDirtyBit = 0x80000000u;

    void publish_staged_locked() noexcept {
        slots_[back_idx_] = staged_;
        const uint32_t prev = middle_state_.exchange(back_idx_ | kDirtyBit, std::memory_order_acq_rel);
        back_idx_ = prev & ~kDirtyBit;
    }

    const NativeDspConfig& acquire_rt_config() noexcept {
        const uint32_t mid = middle_state_.load(std::memory_order_acquire);
        if ((mid & kDirtyBit) != 0u) {
            const uint32_t prev = middle_state_.exchange(front_idx_, std::memory_order_acq_rel);
            front_idx_ = prev & ~kDirtyBit;
        }
        return slots_[front_idx_];
    }

    void process_frame_with_cfg_rt(
        const NativeDspConfig& cfg,
        float* frame_samples,
        uint32_t in_ch,
        uint32_t out_ch
    ) noexcept {
        if (cfg.bypass) return;

        const bool snapped = instant_snap_.exchange(false, std::memory_order_acq_rel);
        if (snapped) {
            cur_gain_ = cfg.gain_linear;
            cur_balance_ = cfg.balance;
        }

        // Bit-exact integer-sample delay fast path: preserves exact IEEE-754 sample values when
        // matrix, EQ, gain, balance, polarity, and limiter are all unity/neutral.
        bool any_eq = false;
        for (uint32_t b = 0; b < kMaxBiquadBands; ++b) {
            if (cfg.eq[b].enabled) { any_eq = true; break; }
        }
        const bool sample_preserving =
            !cfg.matrix_enabled && !any_eq && in_ch == out_ch &&
            cfg.gain_linear == 1.0f && cur_gain_ == 1.0f &&
            cfg.balance == 0.0f && cur_balance_ == 0.0f &&
            cfg.polarity == 1.0f && cfg.limiter_ceiling >= 0.9999f;
        if (sample_preserving) {
            delay_line_.set_target_delay_rt(cfg.delay_frames, snapped);
            delay_line_.process_frame_rt(frame_samples, std::min(out_ch, max_channels));
            return;
        }

        // 1. Optional M×N channel routing / VBAP spatial matrix
        std::array<float, max_channels> work{};
        const uint32_t active_in = std::min(in_ch, max_channels);
        const uint32_t active_out = std::min(out_ch, max_channels);
        if (cfg.matrix_enabled) {
            for (uint32_t o = 0; o < active_out; ++o) {
                float acc = 0.0f;
                for (uint32_t i = 0; i < active_in; ++i) {
                    acc += frame_samples[i] * cfg.matrix[o * max_channels + i];
                }
                work[o] = acc;
            }
        } else {
            for (uint32_t c = 0; c < active_out; ++c) {
                work[c] = c < active_in ? frame_samples[c] : 0.0f;
            }
        }

        // 2. Cascaded Transposed Direct Form II Biquad EQ
        for (uint32_t b = 0; b < kMaxBiquadBands; ++b) {
            const auto& eq = cfg.eq[b];
            if (!eq.enabled) continue;
            for (uint32_t c = 0; c < active_out; ++c) {
                const float x = work[c];
                const float y = eq.b0 * x + biquad_z1_[b][c];
                biquad_z1_[b][c] = eq.b1 * x - eq.a1 * y + biquad_z2_[b][c];
                biquad_z2_[b][c] = eq.b2 * x - eq.a2 * y;
                work[c] = y;
            }
        }

        // 3. Per-channel bounded smooth crossfaded variable delay line (up to 4000 ms+)
        delay_line_.set_target_delay_rt(cfg.delay_frames, snapped);
        delay_line_.process_frame_rt(work.data(), active_out);

        // 4. Smooth gain + balance + polarity inversion
        cur_gain_ += (cfg.gain_linear - cur_gain_) * ramp_alpha_;
        cur_balance_ += (cfg.balance - cur_balance_) * ramp_alpha_;
        const float left_bal = cur_balance_ > 0.0f ? (1.0f - cur_balance_) : 1.0f;
        const float right_bal = cur_balance_ < 0.0f ? (1.0f + cur_balance_) : 1.0f;

        float frame_peak = 0.0f;
        for (uint32_t c = 0; c < active_out; ++c) {
            float g = cur_gain_ * cfg.polarity;
            if (active_out == 2u) {
                g *= (c == 0u ? left_bal : right_bal);
            }
            work[c] *= g;
            frame_peak = std::max(frame_peak, std::abs(work[c]));
        }

        // 5. Brickwall limiter (zero-overshoot hard safety clamp with smooth release)
        const float ceil_lin = cfg.limiter_ceiling;
        const float target_lim = frame_peak > ceil_lin ? (ceil_lin / frame_peak) : 1.0f;
        if (target_lim < limiter_env_) {
            limiter_env_ = target_lim;
        } else {
            limiter_env_ += (1.0f - limiter_env_) * 0.002f;
        }
        for (uint32_t c = 0; c < active_out; ++c) {
            const float out_s = work[c] * limiter_env_;
            frame_samples[c] = std::isfinite(out_s) ? std::clamp(out_s, -ceil_lin, ceil_lin) : 0.0f;
        }
    }

    uint32_t resample_with_cfg_rt(
        const NativeDspConfig& cfg,
        const float* in_interleaved,
        uint32_t in_frames,
        float* out_interleaved,
        uint32_t max_out_frames,
        uint32_t ch
    ) noexcept {
        if (std::abs(cfg.drift_ppm) < 0.01f) {
            const uint32_t n = std::min(in_frames, max_out_frames);
            std::memcpy(out_interleaved, in_interleaved, static_cast<size_t>(n) * ch * sizeof(float));
            return n;
        }
        const double ratio = 1.0 + static_cast<double>(cfg.drift_ppm) * 1e-6;
        return resampler_.process_rt(ratio, in_interleaved, in_frames, out_interleaved, max_out_frames, ch);
    }

    static void init_identity_matrix(NativeDspConfig& cfg) noexcept {
        cfg.matrix.fill(0.0f);
        for (uint32_t i = 0; i < max_channels; ++i) {
            cfg.matrix[i * max_channels + i] = 1.0f;
        }
    }

    uint32_t rate_{48000u};
    float ramp_alpha_{0.0014f};
    std::mutex writer_mutex_{};
    NativeDspConfig staged_{};
    std::array<NativeDspConfig, 3> slots_{};
    uint32_t back_idx_{2u};
    uint32_t front_idx_{0u};
    std::atomic<uint32_t> middle_state_{1u};
    std::atomic<bool> instant_snap_{false};

    std::array<std::array<float, max_channels>, kMaxBiquadBands> biquad_z1_{};
    std::array<std::array<float, max_channels>, kMaxBiquadBands> biquad_z2_{};
    SmoothDelayLine delay_line_;
    float cur_gain_{1.0f};
    float cur_balance_{0.0f};
    float limiter_env_{1.0f};
    PolyphaseFirResampler resampler_{};
    std::array<float, 2048u * max_channels> block_scratch_{};
};

inline uint64_t read_little_u64(const uint8_t* bytes, size_t n) noexcept {
    uint64_t value = 0;
    for (size_t i = 0; i < n; ++i) value |= static_cast<uint64_t>(bytes[i]) << (8u * i);
    return value;
}

inline float read_little_f32(const uint8_t* bytes) noexcept {
    const uint32_t raw = static_cast<uint32_t>(read_little_u64(bytes, 4));
    float out = 0.0f;
    std::memcpy(&out, &raw, sizeof(float));
    return out;
}

template <typename InputStream>
inline bool apply_binary_dsp_command(NativeDspGraph& dsp, int command, InputStream& in) {
    if (command == 3) {
        std::array<uint8_t, 21> data{};
        if (!in.read(reinterpret_cast<char*>(data.data()), data.size())) return false;
        dsp.update_params(
            read_little_f32(data.data()), read_little_f32(data.data() + 4),
            (data[20] & 1u) != 0u, read_little_f32(data.data() + 8),
            read_little_f32(data.data() + 12), read_little_f32(data.data() + 16),
            (data[20] & 2u) != 0u, (data[20] & 4u) != 0u
        );
        return true;
    }
    if (command == 4) {
        std::array<uint8_t, 22> data{};
        if (!in.read(reinterpret_cast<char*>(data.data()), data.size())) return false;
        BiquadBandParams band{
            data[1] != 0u, read_little_f32(data.data() + 2), read_little_f32(data.data() + 6),
            read_little_f32(data.data() + 10), read_little_f32(data.data() + 14),
            read_little_f32(data.data() + 18)
        };
        dsp.set_biquad_band(data[0], band);
        return true;
    }
    if (command == 5) {
        std::array<uint8_t, 3> hdr{};
        if (!in.read(reinterpret_cast<char*>(hdr.data()), hdr.size())) return false;
        const uint32_t in_ch = std::clamp<uint32_t>(hdr[0], 1u, max_channels);
        const uint32_t out_ch = std::clamp<uint32_t>(hdr[1], 1u, max_channels);
        const size_t count = static_cast<size_t>(in_ch) * out_ch;
        std::array<uint8_t, max_channels * max_channels * 4> raw{};
        if (!in.read(reinterpret_cast<char*>(raw.data()), static_cast<std::streamsize>(count * 4u))) return false;
        std::array<float, max_channels * max_channels> gains{};
        for (size_t i = 0; i < count; ++i) gains[i] = read_little_f32(raw.data() + i * 4u);
        dsp.set_channel_matrix(in_ch, out_ch, gains.data(), hdr[2] != 0u);
        return true;
    }
    return false;
}

} // namespace haus::audio
