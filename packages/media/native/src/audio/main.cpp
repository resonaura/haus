// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#include "buffer.hpp"
#include <miniaudio.h>
#include <algorithm>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstring>
#include <iostream>
#include <iomanip>
#include <mutex>
#include <span>
#include <thread>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#else
#include <unistd.h>
#include <csignal>
#endif

namespace haus::audio {
using namespace std::chrono_literals;
struct Output {
    FrameRing ring;
    std::atomic<int64_t> position{0};
    std::atomic<float> volume{0};
    std::atomic<float> input_peak{0}, output_peak{0};
    std::atomic<bool> started{false}, stopping{false}, ended{false}, failed{false};
    std::mutex report_mutex;
};

void report(Output& state, const char* type, const char* reason = nullptr) {
    std::lock_guard lock(state.report_mutex);
    std::cout << "{\"type\":\"" << type << "\"";
    if (reason) std::cout << ",\"reason\":\"" << reason << "\"";
    if (std::strcmp(type, "clock") == 0) {
        std::cout << ",\"time\":" << static_cast<double>(state.position.load()) / sample_rate
                  << ",\"queued\":" << state.ring.size()
                  << ",\"inputPeak\":" << state.input_peak.exchange(0)
                  << ",\"outputPeak\":" << state.output_peak.exchange(0);
    }
    std::cout << "}\n" << std::flush;
}

uint64_t little(std::span<const uint8_t> bytes) {
    uint64_t value = 0;
    for (size_t i = 0; i < bytes.size(); i++) value |= static_cast<uint64_t>(bytes[i]) << (8 * i);
    return value;
}

// fd 3 carries framed PCM; stdin is an independent control pipe so mute cannot queue behind audio.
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
        while (!state.stopping && read_pcm(header, true)) {
            const auto length = little(header);
            if (length < 16 || length > 65536 || length % 8 != 0) throw std::runtime_error("invalid_pcm");
            std::vector<uint8_t> packet(length);
            read_pcm(packet);
            const auto time = std::bit_cast<double>(little(std::span(packet).first(8)));
            if (!std::isfinite(time) || std::abs(time) > 1e8) throw std::runtime_error("invalid_pcm_time");
            const auto first = static_cast<int64_t>(std::llround(time * sample_rate));
            for (size_t at = 8; at < packet.size() && !state.stopping; at += 8) {
                auto left = std::bit_cast<float>(static_cast<uint32_t>(little(std::span(packet).subspan(at, 4))));
                auto right = std::bit_cast<float>(static_cast<uint32_t>(little(std::span(packet).subspan(at + 4, 4))));
                if (!std::isfinite(left) || !std::isfinite(right)) throw std::runtime_error("invalid_pcm_sample");
                const Frame frame{first + static_cast<int64_t>((at - 8) / 8), std::clamp(left, -1.0f, 1.0f), std::clamp(right, -1.0f, 1.0f)};
                while (!state.stopping && !state.ring.push(frame)) std::this_thread::sleep_for(1ms);
            }
            if (first_packet) { first_packet = false; report(state, "queued"); }
        }
        state.ended = true;
    } catch (const std::exception&) {
        state.failed = true;
        report(state, "unavailable", "invalid_pcm");
    }
}

void render(ma_device* device, void* output, const void*, ma_uint32 count) noexcept {
    auto& state = *static_cast<Output*>(device->pUserData);
    auto* samples = static_cast<float*>(output);
    std::fill_n(samples, count * channels, 0.0f);
    if (!state.started.load(std::memory_order_acquire) || state.stopping) return;
    auto position = state.position.load(std::memory_order_relaxed);
    const auto volume = state.volume.load(std::memory_order_relaxed);
    float peak = 0;
    uint32_t stale_budget = capacity;
    for (uint32_t i = 0; i < count; i++, position++) {
        const auto* frame = state.ring.peek();
        while (frame && frame->index < position && stale_budget > 0) {
            state.ring.pop(); stale_budget--; frame = state.ring.peek();
        }
        if (frame && frame->index == position) {
            samples[i * channels] = frame->left * volume;
            samples[i * channels + 1] = frame->right * volume;
            peak = std::max({peak, std::abs(frame->left), std::abs(frame->right)});
            state.ring.pop();
        }
    }
    state.position.store(position, std::memory_order_release);
    state.input_peak.store(std::max(state.input_peak.load(), peak));
    state.output_peak.store(std::max(state.output_peak.load(), peak * volume));
}

int run(bool test_null) {
    Output state;
    const ma_backend backends[] = {
#ifdef _WIN32
        ma_backend_wasapi, ma_backend_dsound, ma_backend_winmm,
#elif defined(__APPLE__)
        ma_backend_coreaudio,
#else
        ma_backend_pulseaudio, ma_backend_alsa, ma_backend_jack,
#endif
    };
    const ma_backend null_backend = ma_backend_null;
    ma_context context;
    const auto result = ma_context_init(test_null ? &null_backend : backends,
        test_null ? 1 : sizeof(backends) / sizeof(backends[0]), nullptr, &context);
    if (result != MA_SUCCESS) { report(state, "unavailable", "no_output_device"); return 3; }
    auto config = ma_device_config_init(ma_device_type_playback);
    config.playback.format = ma_format_f32;
    config.playback.channels = channels;
    config.sampleRate = sample_rate;
    config.periodSizeInMilliseconds = 10;
    config.periods = 2;
    config.performanceProfile = ma_performance_profile_low_latency;
    config.dataCallback = render;
    config.pUserData = &state;
    ma_device device;
    if (ma_device_init(&context, &config, &device) != MA_SUCCESS) {
        ma_context_uninit(&context); report(state, "unavailable", "no_output_device"); return 3;
    }
    if (ma_device_start(&device) != MA_SUCCESS) {
        ma_device_uninit(&device); ma_context_uninit(&context);
        report(state, "unavailable", "output_start_failed"); return 3;
    }
    report(state, "ready", test_null ? "test_null" : ma_get_backend_name(context.backend));
    std::thread input([&] { receive(state); });
    std::thread telemetry([&] {
        bool reported_end = false;
        while (!state.stopping) {
            std::this_thread::sleep_for(20ms);
            if (state.started) report(state, "clock");
            if (!reported_end && state.ended && state.ring.size() == 0) {
                reported_end = true; report(state, "ended");
            }
        }
    });
    for (int command; !state.failed && (command = std::cin.get()) != EOF;) {
        if (command == 1) {
            std::array<uint8_t, 4> data{};
            if (!std::cin.read(reinterpret_cast<char*>(data.data()), data.size())) break;
            const auto volume = std::bit_cast<float>(static_cast<uint32_t>(little(data)));
            if (!std::isfinite(volume) || volume < 0 || volume > 1) { state.failed = true; break; }
            state.volume = volume;
        } else if (command == 2 && !state.started) {
            std::array<uint8_t, 8> data{};
            if (!std::cin.read(reinterpret_cast<char*>(data.data()), data.size())) break;
            const auto time = std::bit_cast<double>(little(data));
            if (!std::isfinite(time) || time < 0 || time > 1e8) { state.failed = true; break; }
            state.position = static_cast<int64_t>(std::llround(time * sample_rate));
            state.started.store(true, std::memory_order_release);
        } else { state.failed = true; break; }
    }
    state.stopping = true;
    input.join(); telemetry.join();
    ma_device_uninit(&device); ma_context_uninit(&context);
    return state.failed ? 4 : 0;
}
} // namespace haus::audio

int main(int argc, char** argv) {
#ifdef _WIN32
    _setmode(0, _O_BINARY); _setmode(3, _O_BINARY);
#else
    std::signal(SIGPIPE, SIG_IGN);
#endif
    std::ios_base::sync_with_stdio(false); std::cin.tie(nullptr); std::cout << std::setprecision(12);
    if (argc > 2 || (argc == 2 && std::strcmp(argv[1], "--test-null") != 0)) return 2;
    return haus::audio::run(argc == 2);
}
