// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once

#include "buffer.hpp"
#include <cstdint>
#include <string>
#include <string_view>

namespace haus::audio {

struct Options {
    bool test_null{false};
    bool live{false};
    bool dsp_pipe{false};
    bool list_devices{false};
    bool probe_macos_hal{false};
    bool watch_macos_default{false};
    bool capture_driver{false};
    bool capture_system{false};
    bool capture_macos_hal{false};
    bool create_shm{false};
    std::string probe_uid{"com.haus.audio.device.default"};
    std::string set_default_uid;
    std::string device_selector;
    std::string loopback_sink_path;
    std::string capture_shm;
    std::string capture_out_file;
    int capture_out_fd{4};
    uint64_t max_frames{0};
    uint32_t sample_rate_hz{sample_rate};
    uint32_t in_channels{0};
    uint32_t out_channels{channels};
};

inline bool parse_args(int argc, char** argv, Options& opts) {
    for (int i = 1; i < argc; ++i) {
        const std::string arg = argv[i];
        if (arg == "--test-null") { opts.test_null = true; }
        else if (arg == "--live") { opts.live = true; }
        else if (arg == "--dsp-pipe") { opts.dsp_pipe = true; }
        else if (arg == "--list-devices") { opts.list_devices = true; }
        else if (arg == "--probe-macos-hal") {
            opts.probe_macos_hal = true;
            if (i + 1 < argc && argv[i + 1][0] != '-') opts.probe_uid = argv[++i];
        } else if (arg == "--watch-macos-default") {
            opts.watch_macos_default = true;
            if (i + 1 < argc && argv[i + 1][0] != '-') opts.probe_uid = argv[++i];
        } else if (arg == "--set-default-output" && i + 1 < argc) { opts.set_default_uid = argv[++i]; }
        else if (arg == "--device" && i + 1 < argc) { opts.device_selector = argv[++i]; }
        else if (arg == "--in-channels" && i + 1 < argc) {
            const auto ch = std::stoul(argv[++i]);
            if (ch < 1 || ch > max_channels) return false;
            opts.in_channels = static_cast<uint32_t>(ch);
        } else if (arg == "--channels" && i + 1 < argc) {
            const auto ch = std::stoul(argv[++i]);
            if (ch < 1 || ch > max_channels) return false;
            opts.out_channels = static_cast<uint32_t>(ch);
        } else if (arg == "--sample-rate" && i + 1 < argc) {
            const auto sr = std::stoul(argv[++i]);
            if (sr < 8000 || sr > 192000) return false;
            opts.sample_rate_hz = static_cast<uint32_t>(sr);
        } else if (arg == "--loopback-sink" && i + 1 < argc) { opts.loopback_sink_path = argv[++i]; }
        else if (arg == "--capture-shm" && i + 1 < argc) { opts.capture_shm = argv[++i]; }
        else if (arg == "--capture-driver") {
            opts.capture_driver = true;
            if (i + 1 < argc && std::string_view(argv[i + 1]).rfind("--", 0) != 0) opts.probe_uid = argv[++i];
        } else if (arg == "--capture-system") {
            opts.capture_system = true;
            if (i + 1 < argc && std::string_view(argv[i + 1]).rfind("--", 0) != 0) opts.probe_uid = argv[++i];
        } else if (arg == "--capture-macos-hal") {
            opts.capture_macos_hal = true;
            if (i + 1 < argc && std::string_view(argv[i + 1]).rfind("--", 0) != 0) opts.probe_uid = argv[++i];
        }
        else if (arg == "--capture-out-file" && i + 1 < argc) { opts.capture_out_file = argv[++i]; }
        else if (arg == "--capture-out-fd" && i + 1 < argc) { opts.capture_out_fd = std::stoi(argv[++i]); }
        else if (arg == "--max-frames" && i + 1 < argc) { opts.max_frames = std::stoull(argv[++i]); }
        else if (arg == "--create-shm") { opts.create_shm = true; }
        else { return false; }
    }
    const unsigned capture_modes = static_cast<unsigned>(opts.capture_driver) +
        static_cast<unsigned>(opts.capture_system) + static_cast<unsigned>(opts.capture_macos_hal) +
        static_cast<unsigned>(!opts.capture_shm.empty());
    if (capture_modes > 1u || (opts.capture_driver && opts.create_shm)) return false;
    if (capture_modes > 0u && (opts.dsp_pipe || opts.test_null || opts.list_devices ||
        opts.probe_macos_hal || opts.watch_macos_default || !opts.set_default_uid.empty())) return false;
    return true;
}

} // namespace haus::audio
