// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#include "audio_probe.hpp"
#include "buffer.hpp"
#include "cli_options.hpp"
#include "dsp_graph.hpp"
#include "macos_process_tap.hpp"
#include "pipe_mode.hpp"
#include "shm_capture.hpp"
#include "synthetic.hpp"
#include "ticker.hpp"
#include "broker_capture.hpp"
#include <miniaudio.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <string>
#include <thread>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#else
#include <csignal>
#include <unistd.h>
#endif

namespace haus::audio {
using namespace std::chrono_literals;

struct Output {
    FrameRing ring;
    std::unique_ptr<NativeDspGraph> dsp;
    uint32_t rate{sample_rate};
    uint32_t in_ch{channels};
    uint32_t ch{channels};
    bool live{false};
    std::atomic<int64_t> position{0};
    std::atomic<float> volume{0};
    std::atomic<float> input_peak{0}, output_peak{0};
    std::atomic<uint64_t> rendered_frames{0}, dropped_stale{0}, underrun_callbacks{0}, max_callback_us{0};
    std::atomic<bool> started{false}, stopping{false}, ended{false}, failed{false};
    std::mutex report_mutex;

    // Optional lock-free SPSC ring drained by non-RT thread when --loopback-sink is set.
    bool loopback_enabled{false};
    std::vector<float> loopback_buf;
    uint32_t loopback_cap_frames{65536};
    alignas(64) std::atomic<uint64_t> loopback_written{0};
    alignas(64) std::atomic<uint64_t> loopback_read{0};
};

void report(Output& state, const char* type, const char* reason = nullptr) {
    std::lock_guard lock(state.report_mutex);
    std::cout << "{\"type\":\"" << type << "\"";
    if (reason) std::cout << ",\"reason\":\"" << reason << "\"";
    if (std::strcmp(type, "clock") == 0) {
        std::cout << ",\"time\":" << static_cast<double>(state.position.load()) / static_cast<double>(state.rate)
                  << ",\"queued\":" << state.ring.size()
                  << ",\"inputPeak\":" << state.input_peak.exchange(0)
                  << ",\"outputPeak\":" << state.output_peak.exchange(0)
                  << ",\"renderedFrames\":" << state.rendered_frames.load(std::memory_order_relaxed)
                  << ",\"droppedStale\":" << state.dropped_stale.load(std::memory_order_relaxed)
                  << ",\"underruns\":" << state.underrun_callbacks.load(std::memory_order_relaxed)
                  << ",\"maxCallbackUs\":" << state.max_callback_us.load(std::memory_order_relaxed);
    } else if (std::strcmp(type, "ended") == 0) {
        std::cout << ",\"renderedFrames\":" << state.rendered_frames.load(std::memory_order_relaxed)
                  << ",\"droppedStale\":" << state.dropped_stale.load(std::memory_order_relaxed)
                  << ",\"underruns\":" << state.underrun_callbacks.load(std::memory_order_relaxed)
                  << ",\"maxCallbackUs\":" << state.max_callback_us.load(std::memory_order_relaxed);
    }
    std::cout << "}\n" << std::flush;
}

uint64_t little(std::span<const uint8_t> bytes) {
    uint64_t value = 0;
    for (size_t i = 0; i < bytes.size(); i++) value |= static_cast<uint64_t>(bytes[i]) << (8 * i);
    return value;
}

float read_f32_le(std::span<const uint8_t> bytes) {
    return std::bit_cast<float>(static_cast<uint32_t>(little(bytes.first(4))));
}

bool read_pcm(std::span<uint8_t> bytes, bool allow_end = false) {
    size_t done = 0;
    while (done < bytes.size()) {
#ifdef _WIN32
        const auto count = _read(3, bytes.data() + done, static_cast<unsigned int>(bytes.size() - done));
#else
        const auto count = ::read(3, bytes.data() + done, bytes.size() - done);
#endif
        if (count == 0 && done == 0 && allow_end) return false;
        if (count <= 0) throw std::runtime_error("truncated_pcm");
        done += static_cast<size_t>(count);
    }
    return true;
}

void receive(Output& state) {
    try {
        bool first_packet = true;
        std::array<uint8_t, 4> header{};
        const size_t frame_bytes = static_cast<size_t>(state.in_ch) * 4u;
        while (!state.stopping && read_pcm(header, true)) {
            const auto length = little(header);
            if (length < 8u + frame_bytes || length > 65536u || (length - 8u) % frame_bytes != 0) {
                throw std::runtime_error("invalid_pcm");
            }
            std::vector<uint8_t> packet(length);
            read_pcm(packet);
            const auto time = std::bit_cast<double>(little(std::span(packet).first(8)));
            if (!std::isfinite(time) || std::abs(time) > 1e8) throw std::runtime_error("invalid_pcm_time");
            const auto first = static_cast<int64_t>(std::llround(time * static_cast<double>(state.rate)));
            for (size_t at = 8, idx = 0; at < packet.size() && !state.stopping; at += frame_bytes, ++idx) {
                Frame frame{};
                frame.index = first + static_cast<int64_t>(idx);
                for (uint32_t c = 0; c < state.in_ch; ++c) {
                    const auto s = read_f32_le(std::span(packet).subspan(at + c * 4u, 4));
                    if (!std::isfinite(s)) throw std::runtime_error("invalid_pcm_sample");
                    frame.samples[c] = std::clamp(s, -1.0f, 1.0f);
                }
                while (!state.stopping && !state.ring.push(frame)) std::this_thread::sleep_for(1ms);
            }
            if (first_packet) { first_packet = false; report(state, "queued"); }
        }
        state.ended.store(true, std::memory_order_release);
    } catch (const std::exception&) {
        state.failed = true;
        report(state, "unavailable", "invalid_pcm");
    }
}

void push_loopback_frame_rt(Output& state, const float* frame_samples) noexcept {
    if (!state.loopback_enabled) return;
    const uint64_t w = state.loopback_written.load(std::memory_order_relaxed);
    const uint64_t r = state.loopback_read.load(std::memory_order_acquire);
    if (w - r >= state.loopback_cap_frames) return;
    const size_t slot = static_cast<size_t>(w % state.loopback_cap_frames) * state.ch;
    for (uint32_t c = 0; c < state.ch; ++c) {
        state.loopback_buf[slot + c] = frame_samples[c];
    }
    state.loopback_written.store(w + 1u, std::memory_order_release);
}

void drain_loopback(Output& state, std::ofstream& sink) {
    if (!state.loopback_enabled || !sink.is_open()) return;
    const uint64_t w = state.loopback_written.load(std::memory_order_acquire);
    uint64_t r = state.loopback_read.load(std::memory_order_relaxed);
    while (r < w) {
        const size_t slot = static_cast<size_t>(r % state.loopback_cap_frames) * state.ch;
        sink.write(
            reinterpret_cast<const char*>(state.loopback_buf.data() + slot),
            static_cast<std::streamsize>(state.ch * sizeof(float))
        );
        ++r;
    }
    state.loopback_read.store(r, std::memory_order_release);
    sink.flush();
}

void render(Output& state, float* samples, uint32_t count) noexcept {
    const auto t0 = std::chrono::steady_clock::now();
    std::fill_n(samples, static_cast<size_t>(count) * state.ch, 0.0f);
    if (!state.started.load(std::memory_order_acquire) || state.stopping) return;

    auto position = state.position.load(std::memory_order_relaxed);
    const auto volume = state.volume.load(std::memory_order_relaxed);
    float in_peak = 0.0f;
    float out_peak = 0.0f;
    uint32_t stale_budget = capacity;
    uint64_t rendered_here = 0u;
    uint64_t dropped_here = 0u;
    bool had_underrun = false;
    std::array<float, max_channels> work{};

    for (uint32_t i = 0; i < count; i++) {
        const auto* frame = state.ring.peek();
        while (frame && frame->index < position && stale_budget > 0) {
            state.ring.pop();
            stale_budget--;
            dropped_here++;
            frame = state.ring.peek();
        }
        if (!frame) {
            // Live time continues through silence; ordered playback preserves delayed PCM.
            if (state.live) position += count - i;
            had_underrun = !state.loopback_enabled && !state.ended.load(std::memory_order_acquire);
            break;
        }
        if (frame && frame->index == position) {
            work = frame->samples;
            for (uint32_t c = 0; c < state.in_ch; ++c) {
                in_peak = std::max(in_peak, std::abs(work[c]));
            }
            if (state.dsp) {
                state.dsp->process_frame_rt(work.data(), state.in_ch, state.ch);
            }
            for (uint32_t c = 0; c < state.ch; ++c) {
                const float y = std::clamp(work[c] * volume, -1.0f, 1.0f);
                samples[i * state.ch + c] = y;
                out_peak = std::max(out_peak, std::abs(y));
            }
            if (state.loopback_enabled) {
                push_loopback_frame_rt(state, samples + i * state.ch);
            }
            rendered_here++;
            state.ring.pop();
        } else if (!state.ended.load(std::memory_order_acquire)) {
            had_underrun = true;
        }
        position++;
    }

    state.position.store(position, std::memory_order_release);
    if (rendered_here > 0) state.rendered_frames.fetch_add(rendered_here, std::memory_order_relaxed);
    if (dropped_here > 0) state.dropped_stale.fetch_add(dropped_here, std::memory_order_relaxed);
    if (had_underrun) state.underrun_callbacks.fetch_add(1u, std::memory_order_relaxed);
    state.input_peak.store(std::max(state.input_peak.load(), in_peak));
    state.output_peak.store(std::max(state.output_peak.load(), out_peak));

    const auto elapsed_us = static_cast<uint64_t>(
        std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - t0).count()
    );
    uint64_t prev_max = state.max_callback_us.load(std::memory_order_relaxed);
    while (elapsed_us > prev_max && !state.max_callback_us.compare_exchange_weak(prev_max, elapsed_us)) {}
}

void render_device(ma_device* device, void* output, const void*, ma_uint32 count) noexcept {
    render(*static_cast<Output*>(device->pUserData), static_cast<float*>(output), count);
}

bool select_playback_device(ma_context& context, const std::string& selector, ma_device_id& out_id) {
    if (selector.empty()) return false;
    ma_device_info* playback = nullptr;
    ma_uint32 count = 0;
    if (ma_context_get_devices(&context, &playback, &count, nullptr, nullptr) != MA_SUCCESS) return false;
#ifdef __APPLE__
    const std::string resolved_name = resolve_macos_device_name_by_uid(selector);
#endif
    for (ma_uint32 i = 0; i < count; ++i) {
        const std::string indexed = "playback:" + std::to_string(i) + ":" + playback[i].name;
        if (selector == indexed || selector == playback[i].name) {
            out_id = playback[i].id;
            return true;
        }
#ifdef __APPLE__
        if (std::string(playback[i].id.coreaudio) == selector ||
            (!resolved_name.empty() && resolved_name == playback[i].name)) {
            out_id = playback[i].id;
            return true;
        }
#endif
    }
    return false;
}

bool handle_control_command(Output& state, int command) {
    if (command == 1) {
        std::array<uint8_t, 4> data{};
        if (!std::cin.read(reinterpret_cast<char*>(data.data()), data.size())) return false;
        const auto volume = read_f32_le(data);
        if (!std::isfinite(volume) || volume < 0.0f || volume > 1.0f) { state.failed = true; return false; }
        state.volume.store(volume, std::memory_order_relaxed);
        return true;
    }
    if (command == 2 && !state.started) {
        std::array<uint8_t, 8> data{};
        if (!std::cin.read(reinterpret_cast<char*>(data.data()), data.size())) return false;
        const auto time = std::bit_cast<double>(little(data));
        if (!std::isfinite(time) || time < 0 || time > 1e8) { state.failed = true; return false; }
        state.position.store(static_cast<int64_t>(std::llround(time * static_cast<double>(state.rate))), std::memory_order_release);
        state.started.store(true, std::memory_order_release);
        return true;
    }
    if ((command == 3 || command == 4 || command == 5) && state.dsp) {
        return apply_binary_dsp_command(*state.dsp, command, std::cin);
    }
    state.failed = true;
    return false;
}

// Opens the sound card. Says why there is none, and then nothing is left open.
const char* start_device(Output& state, const std::string& selector, ma_context& context, ma_device& device) {
    const ma_backend backends[] = {
#ifdef _WIN32
        ma_backend_wasapi, ma_backend_dsound, ma_backend_winmm,
#elif defined(__APPLE__)
        ma_backend_coreaudio,
#else
        ma_backend_pulseaudio, ma_backend_alsa, ma_backend_jack,
#endif
    };
    if (ma_context_init(backends, sizeof(backends) / sizeof(backends[0]), nullptr, &context) != MA_SUCCESS)
        return "no_output_device";

    auto config = ma_device_config_init(ma_device_type_playback);
    config.playback.format = ma_format_f32;
    config.playback.channels = state.ch;
    config.sampleRate = state.rate;
    config.periodSizeInMilliseconds = 10;
    config.periods = 2;
    config.performanceProfile = ma_performance_profile_low_latency;
    config.dataCallback = render_device;
    config.pUserData = &state;

    ma_device_id selected_id{};
    if (!selector.empty()) {
        if (!select_playback_device(context, selector, selected_id)) {
            ma_context_uninit(&context);
            return "unknown_output_device";
        }
        config.playback.pDeviceID = &selected_id;
    }
    if (ma_device_init(&context, &config, &device) != MA_SUCCESS) {
        ma_context_uninit(&context);
        return "no_output_device";
    }
    if (ma_device_start(&device) != MA_SUCCESS) {
        ma_device_uninit(&device);
        ma_context_uninit(&context);
        return "output_start_failed";
    }
    return nullptr;
}

int run_playback(const Options& opts) {
    Output state;
    state.rate = opts.sample_rate_hz;
    state.live = opts.live;
    state.ch = opts.out_channels;
    state.in_ch = opts.in_channels > 0 ? opts.in_channels : opts.out_channels;
    state.dsp = std::make_unique<NativeDspGraph>(state.rate);

    std::ofstream loopback_file;
    if (!opts.loopback_sink_path.empty()) {
        loopback_file.open(opts.loopback_sink_path, std::ios::binary | std::ios::trunc);
        if (!loopback_file.is_open()) {
            report(state, "unavailable", "loopback_open_failed");
            return 3;
        }
        state.loopback_enabled = true;
        state.loopback_buf.assign(static_cast<size_t>(state.loopback_cap_frames) * state.ch, 0.0f);
    }

    const bool synthetic = opts.test_null || state.loopback_enabled;
    std::optional<SyntheticDevice> silent;
    ma_context context;
    ma_device device;
    if (synthetic) {
        silent.emplace(state.rate, state.ch, [&state](float* samples, uint32_t count) {
            render(state, samples, count);
        });
    } else if (const char* failure = start_device(state, opts.device_selector, context, device)) {
        report(state, "unavailable", failure);
        return 3;
    }

    const char* ready_reason =
        state.loopback_enabled ? "loopback_sink" : (opts.test_null ? "test_null" : ma_get_backend_name(context.backend));
    report(state, "ready", ready_reason);

    std::thread input([&] { receive(state); });
    std::thread telemetry([&] {
        bool reported_end = false;
        Ticker ticker(15ms);
        while (!state.stopping) {
            ticker.wait();
            drain_loopback(state, loopback_file);
            if (state.started) report(state, "clock");
            if (!reported_end && state.ended.load(std::memory_order_acquire) && state.ring.size() == 0) {
                drain_loopback(state, loopback_file);
                if (!state.loopback_enabled ||
                    state.loopback_read.load(std::memory_order_acquire) ==
                        state.loopback_written.load(std::memory_order_acquire)) {
                    reported_end = true;
                    report(state, "ended");
                }
            }
        }
        drain_loopback(state, loopback_file);
    });

    for (int command; !state.failed && (command = std::cin.get()) != EOF;) {
        if (!handle_control_command(state, command)) break;
    }

    state.stopping = true;
    input.join();
    telemetry.join();
    if (synthetic) {
        silent.reset();
    } else {
        ma_device_uninit(&device);
        ma_context_uninit(&context);
    }
    drain_loopback(state, loopback_file);
    return state.failed ? 4 : 0;
}

} // namespace haus::audio

int main(int argc, char** argv) {
#ifdef _WIN32
    _setmode(0, _O_BINARY); _setmode(1, _O_BINARY); _setmode(3, _O_BINARY);
#else
    std::signal(SIGPIPE, SIG_IGN);
#endif
    std::ios_base::sync_with_stdio(false); std::cin.tie(nullptr); std::cout << std::setprecision(12);
    haus::audio::Options opts;
    try { if (!haus::audio::parse_args(argc, argv, opts)) return 2; } catch (...) { return 2; }
    if (opts.dsp_pipe) {
        const uint32_t in_ch = opts.in_channels > 0 ? opts.in_channels : opts.out_channels;
        return haus::audio::run_dsp_pipe_mode(opts.sample_rate_hz, in_ch, opts.out_channels);
    }
    if (opts.list_devices) return haus::audio::list_miniaudio_devices();
    if (opts.probe_macos_hal) {
#ifdef __APPLE__
        return haus::audio::probe_macos_hal_endpoint(opts.probe_uid);
#else
        std::cout << "{\"present\":false,\"unsupported\":true}\n";
        return 0;
#endif
    }
    if (opts.watch_macos_default) {
#ifdef __APPLE__
        return haus::audio::watch_macos_default_output(opts.probe_uid);
#else
        std::cout << "{\"present\":false,\"unsupported\":true}\n";
        return 0;
#endif
    }
    if (!opts.set_default_uid.empty()) {
#ifdef __APPLE__
        return haus::audio::set_macos_default_output(opts.set_default_uid);
#else
        return 2;
#endif
    }
    if (opts.capture_driver) {
#ifdef __APPLE__
        // Explicit private mappings remain available to isolated fixtures only.
        const char* env_shm = std::getenv("HAUS_AUDIO_SHM_PATH");
        if (!env_shm || !env_shm[0]) return haus::audio::run_broker_capture(
            opts.probe_uid, opts.capture_out_file, opts.capture_out_fd,
            opts.sample_rate_hz, opts.out_channels, opts.max_frames);
        const std::string shm_target = (env_shm && env_shm[0]) ? std::string(env_shm) : std::string(haus::hal::kDefaultShmName);
        return haus::audio::run_shm_capture(
            shm_target, opts.capture_out_file, opts.capture_out_fd,
            opts.sample_rate_hz, opts.out_channels, opts.max_frames, false, opts.probe_uid
        );
#else
        return 2;
#endif
    }
    if (opts.capture_system || opts.capture_macos_hal) {
#ifdef __APPLE__
        if (opts.capture_system) {
            const int result = haus::audio::capture_macos_process_tap(
                opts.probe_uid, opts.capture_out_fd, opts.sample_rate_hz, opts.out_channels);
            if (result >= 0) return result;
        } else {
            return haus::audio::capture_macos_hal_coreaudio(
                opts.probe_uid, opts.capture_out_fd, opts.sample_rate_hz, opts.out_channels);
        }
        std::cout << "{\"type\":\"unavailable\",\"reason\":\"system_capture_unavailable\"}\n" << std::flush;
        return 3;
#else
        return 2;
#endif
    }
    if (!opts.capture_shm.empty()) {
        return haus::audio::run_shm_capture(
            opts.capture_shm, opts.capture_out_file, opts.capture_out_fd,
            opts.sample_rate_hz, opts.out_channels, opts.max_frames, opts.create_shm
        );
    }
    return haus::audio::run_playback(opts);
}
