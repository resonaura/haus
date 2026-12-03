// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once

#include "dsp_graph.hpp"
#include <algorithm>
#include <array>
#include <atomic>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <memory>
#include <thread>
#include <vector>
#ifdef _WIN32
#include <io.h>
#else
#include <cerrno>
#include <poll.h>
#include <unistd.h>
#endif

namespace haus::audio {

inline bool read_fd_exact(int fd, uint8_t* dst, size_t len, bool allow_eof = false) noexcept {
    size_t done = 0;
    while (done < len) {
#ifdef _WIN32
        const auto n = _read(fd, dst + done, static_cast<unsigned int>(len - done));
#else
        const auto n = ::read(fd, dst + done, len - done);
        if (n < 0 && errno == EINTR) continue;
#endif
        if (n == 0 && done == 0 && allow_eof) return false;
        if (n <= 0) return false;
        done += static_cast<size_t>(n);
    }
    return true;
}

#ifndef _WIN32
struct FdStreamReader {
    int fd{STDIN_FILENO};
    bool ok{true};
    bool read(char* dst, std::streamsize count) noexcept {
        if (count <= 0) return true;
        ok = read_fd_exact(fd, reinterpret_cast<uint8_t*>(dst), static_cast<size_t>(count), false);
        return ok;
    }
    explicit operator bool() const noexcept { return ok; }
};
#endif

inline bool write_fd_exact(int fd, const uint8_t* src, size_t len) noexcept {
    size_t done = 0;
    while (done < len) {
#ifdef _WIN32
        const auto n = _write(fd, src + done, static_cast<unsigned int>(len - done));
#else
        const auto n = ::write(fd, src + done, len - done);
#endif
        if (n <= 0) return false;
        done += static_cast<size_t>(n);
    }
    return true;
}

/**
 * Real-time production network-route DSP pipe mode (`--dsp-pipe`):
 * - stdin (fd 0): binary control opcodes (1=volume, 3=DSP params, 4=biquad band, 5=M×N matrix)
 * - fd 3: incoming framed Float32 PCM packets `[u32 len][f64 pts_sec][f32... in_ch]`
 * - stdout (fd 1): outgoing processed Float32 PCM packets `[u32 len][f64 pts_sec][f32... out_ch]`
 * - stderr (fd 2): JSON lifecycle & latency telemetry (`ready`, `ended`)
 */
inline int run_dsp_pipe_mode(uint32_t sample_rate_hz, uint32_t in_ch, uint32_t out_ch) {
    auto dsp = std::make_unique<NativeDspGraph>(sample_rate_hz, std::max(in_ch, out_ch), 4000u);
    std::atomic<float> volume{0.0f};
    std::atomic<bool> instant_volume{false};
    std::atomic<bool> stopping{false};
    std::atomic<uint64_t> rendered_frames{0u};
    std::atomic<uint64_t> max_block_us{0u};

    std::cerr << "{\"type\":\"ready\",\"mode\":\"dsp_pipe\",\"sampleRate\":" << sample_rate_hz
              << ",\"inChannels\":" << in_ch << ",\"outChannels\":" << out_ch
              << ",\"maxDelayMs\":" << kMaxNativeDelayMs
              << ",\"resamplerGroupDelayFrames\":" << NativeDspGraph::resampler_group_delay_frames()
              << "}\n"
              << std::flush;

#ifdef _WIN32
    std::thread control_thread([&] {
        for (int cmd; !stopping.load(std::memory_order_acquire) && (cmd = std::cin.get()) != EOF;) {
            if (cmd == 1 || cmd == 6) {
                std::array<uint8_t, 4> data{};
                if (!std::cin.read(reinterpret_cast<char*>(data.data()), data.size())) break;
                const float v = read_little_f32(data.data());
                if (std::isfinite(v) && v >= 0.0f && v <= 1.0f) {
                    volume.store(v, std::memory_order_release);
                    instant_volume.store(cmd == 6, std::memory_order_release);
                }
            } else if (cmd == 3 || cmd == 4 || cmd == 5) {
                if (!apply_binary_dsp_command(*dsp, cmd, std::cin)) break;
            } else if (cmd == 2) {
                std::array<uint8_t, 8> skip{};
                if (!std::cin.read(reinterpret_cast<char*>(skip.data()), skip.size())) break;
            } else {
                break;
            }
        }
    });
#endif

    const double tau_samples = std::max(1.0, static_cast<double>(sample_rate_hz) * 0.012);
    // Keep the smoothing accumulator precise enough to reach the commanded float
    // gain; float accumulation otherwise stalls hundreds of ULPs below the target.
    const double vol_alpha = 1.0 - std::exp(-1.0 / tau_samples);
    double cur_volume = 0.0;

    const size_t in_frame_bytes = static_cast<size_t>(in_ch) * sizeof(float);
    const size_t out_frame_bytes = static_cast<size_t>(out_ch) * sizeof(float);
    std::vector<uint8_t> in_packet(65536u);
    std::vector<float> in_floats(16384u);
    std::vector<float> out_floats(20480u);
    std::vector<uint8_t> out_packet(81920u);

#ifndef _WIN32
    bool stdin_open = true;
    auto drain_stdin_commands = [&]() {
        FdStreamReader fd_in{STDIN_FILENO};
        while (stdin_open) {
            pollfd pfd{STDIN_FILENO, POLLIN, 0};
            const int rc = ::poll(&pfd, 1, 0);
            if (rc < 0) {
                if (errno == EINTR) continue;
                stdin_open = false;
                break;
            }
            if (rc == 0) break;
            if ((pfd.revents & POLLIN) != 0) {
                uint8_t cmd_byte = 0;
                if (!read_fd_exact(STDIN_FILENO, &cmd_byte, 1u, true)) {
                    stdin_open = false;
                    break;
                }
                const int cmd = static_cast<int>(cmd_byte);
                if (cmd == 1 || cmd == 6) {
                    std::array<uint8_t, 4> data{};
                    if (!read_fd_exact(STDIN_FILENO, data.data(), data.size(), false)) {
                        stdin_open = false;
                        break;
                    }
                    const float v = read_little_f32(data.data());
                    if (std::isfinite(v) && v >= 0.0f && v <= 1.0f) {
                        volume.store(v, std::memory_order_release);
                        instant_volume.store(cmd == 6, std::memory_order_release);
                    }
                } else if (cmd == 3 || cmd == 4 || cmd == 5) {
                    if (!apply_binary_dsp_command(*dsp, cmd, fd_in)) {
                        stdin_open = false;
                        break;
                    }
                } else if (cmd == 2) {
                    std::array<uint8_t, 8> skip{};
                    if (!read_fd_exact(STDIN_FILENO, skip.data(), skip.size(), false)) {
                        stdin_open = false;
                        break;
                    }
                } else {
                    stdin_open = false;
                    break;
                }
            } else {
                stdin_open = false;
                break;
            }
        }
    };
#endif

    std::array<uint8_t, 4> hdr{};
    while (true) {
#ifndef _WIN32
        drain_stdin_commands();
        bool fd3_ready = false;
        while (!fd3_ready) {
            pollfd fds[2]{};
            nfds_t nfds = 0;
            if (stdin_open) fds[nfds++] = pollfd{STDIN_FILENO, POLLIN, 0};
            const nfds_t fd3_idx = nfds;
            fds[nfds++] = pollfd{3, POLLIN, 0};
            const int prc = ::poll(fds, nfds, -1);
            if (prc < 0) {
                if (errno == EINTR) continue;
                fd3_ready = true;
                break;
            }
            if (stdin_open && fds[0].revents != 0) drain_stdin_commands();
            if (fds[fd3_idx].revents != 0) fd3_ready = true;
        }
#endif
        if (!read_fd_exact(3, hdr.data(), 4u, true)) break;
        const uint32_t payload_len = static_cast<uint32_t>(read_little_u64(hdr.data(), 4u));
        if (payload_len < 8u + in_frame_bytes || payload_len > 1048576u ||
            (payload_len - 8u) % in_frame_bytes != 0u) {
            break;
        }
        if (in_packet.size() < payload_len) in_packet.resize(payload_len);
        if (!read_fd_exact(3, in_packet.data(), payload_len, false)) break;

        const uint64_t pts_bits = read_little_u64(in_packet.data(), 8u);
        const uint32_t in_frames = static_cast<uint32_t>((payload_len - 8u) / in_frame_bytes);
        const size_t in_samples = static_cast<size_t>(in_frames) * in_ch;
        if (in_floats.size() < in_samples) in_floats.resize(in_samples);
        std::memcpy(in_floats.data(), in_packet.data() + 8u, in_samples * sizeof(float));

        const uint32_t max_out_frames = in_frames + 32u;
        const size_t max_out_samples = static_cast<size_t>(max_out_frames) * out_ch;
        if (out_floats.size() < max_out_samples) out_floats.resize(max_out_samples);

        const auto t0 = std::chrono::steady_clock::now();
        const uint32_t out_frames = dsp->process_block_rt(
            in_floats.data(),
            in_frames,
            in_ch,
            out_ch,
            out_floats.data(),
            max_out_frames
        );
        const float target_vol = volume.load(std::memory_order_acquire);
        if (instant_volume.exchange(false, std::memory_order_acq_rel)) {
            cur_volume = target_vol;
        }
        const size_t out_samples = static_cast<size_t>(out_frames) * out_ch;
        if (target_vol <= 0.0f && cur_volume < 1e-5f) {
            cur_volume = 0.0f;
            std::fill_n(out_floats.data(), out_samples, 0.0f);
        } else if (target_vol < 0.9999f || cur_volume < 0.9999f) {
            for (uint32_t f = 0; f < out_frames; ++f) {
                cur_volume += (target_vol - cur_volume) * vol_alpha;
                const float g = cur_volume < 1e-5f && target_vol <= 0.0f ? 0.0f : static_cast<float>(cur_volume);
                const size_t base = static_cast<size_t>(f) * out_ch;
                for (uint32_t c = 0; c < out_ch; ++c) {
                    out_floats[base + c] = std::clamp(out_floats[base + c] * g, -1.0f, 1.0f);
                }
            }
        }
        const auto elapsed_us = static_cast<uint64_t>(
            std::chrono::duration_cast<std::chrono::microseconds>(
                std::chrono::steady_clock::now() - t0
            ).count()
        );
        uint64_t prev_max = max_block_us.load(std::memory_order_relaxed);
        while (elapsed_us > prev_max && !max_block_us.compare_exchange_weak(prev_max, elapsed_us)) {}
        rendered_frames.fetch_add(out_frames, std::memory_order_relaxed);

        const uint32_t out_payload_len = static_cast<uint32_t>(8u + out_frames * out_frame_bytes);
        const size_t total_out_bytes = 4u + out_payload_len;
        if (out_packet.size() < total_out_bytes) out_packet.resize(total_out_bytes);
        std::memcpy(out_packet.data(), &out_payload_len, 4u);
        std::memcpy(out_packet.data() + 4u, &pts_bits, 8u);
        std::memcpy(out_packet.data() + 12u, out_floats.data(), out_samples * sizeof(float));
        if (!write_fd_exact(1, out_packet.data(), total_out_bytes)) break;
    }

    stopping.store(true, std::memory_order_release);
#ifdef _WIN32
    if (control_thread.joinable()) {
        // Detach only if stdin is still open on shutdown; normally parent closes stdin cleanly.
        control_thread.join();
    }
#endif
    std::cerr << "{\"type\":\"ended\",\"mode\":\"dsp_pipe\",\"renderedFrames\":"
              << rendered_frames.load(std::memory_order_relaxed)
              << ",\"maxBlockUs\":" << max_block_us.load(std::memory_order_relaxed) << "}\n"
              << std::flush;
    return 0;
}

} // namespace haus::audio
