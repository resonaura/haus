// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once

#include "../../macos-hal/shm_ring.hpp"
#include "audio_probe.hpp"
#include <algorithm>
#include <array>
#include <atomic>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iostream>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#ifndef _WIN32
#include <unistd.h>
#endif

namespace haus::audio {

inline void append_u32_le(std::vector<uint8_t>& dst, uint32_t val) {
    for (int i = 0; i < 4; ++i) dst.push_back(static_cast<uint8_t>((val >> (8 * i)) & 0xffu));
}

inline void append_u64_le(std::vector<uint8_t>& dst, uint64_t val) {
    for (int i = 0; i < 8; ++i) dst.push_back(static_cast<uint8_t>((val >> (8 * i)) & 0xffu));
}

#if defined(__unix__) || defined(__APPLE__)
inline bool write_all_fd(int fd, const uint8_t* data, size_t size) {
    size_t sent = 0;
    while (sent < size) {
        const auto n = ::write(fd, data + sent, size - sent);
        if (n <= 0) return false;
        sent += static_cast<size_t>(n);
    }
    return true;
}

inline int run_shm_capture(
    const std::string& shm_path,
    const std::string& out_file,
    int out_fd,
    uint32_t requested_rate,
    uint32_t requested_channels,
    uint64_t max_frames,
    bool create_shm,
    const std::string& driver_uid = ""
) {
    haus::hal::ShmRingMapping mapping;
    bool opened = false;
    for (int attempt = 0; attempt < 200; ++attempt) {
        if (mapping.open(shm_path.c_str(), create_shm && attempt == 0)) {
            opened = true;
            break;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    if (!opened || !mapping.ring()) {
        std::cout << "{\"type\":\"unavailable\",\"reason\":\"shm_open_failed\",\"shm\":\""
                  << json_escape(shm_path) << "\"}\n" << std::flush;
        return 3;
    }

    auto* ring = mapping.ring();
    const uint32_t my_pid = static_cast<uint32_t>(::getpid());
    const uint32_t my_uid = static_cast<uint32_t>(::geteuid());
    if (!ring->try_claim_consumer(my_pid, my_uid)) {
        std::cout << "{\"type\":\"unavailable\",\"reason\":\"consumer_already_active\",\"ownerPid\":"
                  << ring->consumer_pid.load(std::memory_order_acquire) << "}\n" << std::flush;
        return 4;
    }
    struct ConsumerLease {
        haus::hal::SharedAudioRing* ring;
        uint32_t pid;
        ~ConsumerLease() { ring->release_consumer(pid); }
    } lease{ring, my_pid};
    const bool driver_only = !driver_uid.empty();
    const uint64_t epoch = ring->epoch.load(std::memory_order_acquire);

    const uint32_t rate = ring->sample_rate.load(std::memory_order_acquire) > 0
                              ? ring->sample_rate.load(std::memory_order_acquire)
                              : requested_rate;
    const uint32_t ch = std::clamp<uint32_t>(
        ring->channels.load(std::memory_order_acquire) > 0
            ? ring->channels.load(std::memory_order_acquire)
            : requested_channels,
        1u,
        haus::hal::kMaxChannels
    );
    if (driver_only && (rate != requested_rate || ch != requested_channels)) {
        std::cout << "{\"type\":\"unavailable\",\"reason\":\"driver_format_mismatch\",\"sampleRate\":"
                  << rate << ",\"channels\":" << ch << "}\n" << std::flush;
        return 3;
    }
    uint64_t stale_frames = 0;
    uint64_t max_backlog_frames = 0;
    if (driver_only) {
        const auto write = ring->write_frame.load(std::memory_order_acquire);
        const auto read = ring->read_frame.load(std::memory_order_relaxed);
        stale_frames = write >= read ? write - read : 0;
        // Only the claimed consumer advances the read cursor. Reconnect never replays old PCM.
        ring->read_frame.store(write, std::memory_order_release);
    }

    std::ofstream file_sink;
    if (!out_file.empty()) {
        file_sink.open(out_file, std::ios::binary | std::ios::trunc);
        if (!file_sink.is_open()) {
            std::cout << "{\"type\":\"unavailable\",\"reason\":\"capture_file_open_failed\"}\n" << std::flush;
            return 3;
        }
    }

    const auto report_capture = [&](const char* type) {
        const auto write = ring->write_frame.load(std::memory_order_acquire);
        const auto read = ring->read_frame.load(std::memory_order_acquire);
        const uint32_t driver_version = std::atomic_ref<uint32_t>(ring->abi_flags).load(std::memory_order_acquire);
        const std::string version = (driver_version & haus::hal::kDriverVersionFlag)
            ? ("\"" + std::to_string((driver_version >> 24) & 0x7fu) + "." +
               std::to_string((driver_version >> 16) & 0xffu) + "." + std::to_string(driver_version & 0xffffu) + "\"")
            : "null";
        std::cout << "{\"type\":\"" << type << "\",\"reason\":\"shm_capture\",\"backend\":\"driver-ipc\",\"shm\":\""
              << json_escape(shm_path) << "\",\"sampleRate\":" << rate
              << ",\"channels\":" << ch << ",\"sampleFormat\":\"float32le\",\"driverUid\":null,\"selectedDriverUid\":\""
              << json_escape(driver_uid) << "\",\"driverVersion\":" << version << ",\"ipcAbiVersion\":" << ring->version
              << ",\"epoch\":" << ring->epoch.load(std::memory_order_acquire)
              << ",\"writeFrame\":" << write << ",\"readFrame\":" << read
              << ",\"ringOccupancyFrames\":" << (write >= read ? write - read : 0)
              << ",\"maxRingOccupancyFrames\":" << max_backlog_frames
              << ",\"producerPid\":" << ring->producer_pid.load(std::memory_order_acquire)
              << ",\"producerRunning\":" << (ring->io_running.load(std::memory_order_acquire) ? "true" : "false")
              << ",\"consumerPid\":" << my_pid << ",\"consumerConnected\":true"
              << ",\"overruns\":" << ring->overruns.load(std::memory_order_relaxed)
              << ",\"underruns\":" << ring->underruns.load(std::memory_order_relaxed)
              << ",\"staleFrames\":" << stale_frames
              << ",\"lastHostTime\":" << ring->last_host_time.load(std::memory_order_acquire)
              << "}\n" << std::flush;
    };
    report_capture("ready");

    auto stopping = std::make_shared<std::atomic<bool>>(false);
    std::thread stdin_watch([stopping, use_limit = (max_frames > 0 && !out_file.empty())] {
        if (use_limit) return;
        for (int b = 0; !stopping->load(std::memory_order_relaxed) && (b = std::cin.get()) != EOF;) {}
        stopping->store(true, std::memory_order_release);
    });

    constexpr uint32_t kQuantumFrames = 256u;
    std::vector<float> buf(kQuantumFrames * ch, 0.0f);
    std::vector<uint8_t> packet;
    packet.reserve(4 + 8 + kQuantumFrames * ch * 4);
    uint64_t total_frames = 0;
    auto next_report = std::chrono::steady_clock::now() + std::chrono::seconds(1);
    int result = 0;

    while (!stopping->load(std::memory_order_acquire)) {
        if (ring->epoch.load(std::memory_order_acquire) != epoch ||
            ring->sample_rate.load(std::memory_order_acquire) != rate ||
            ring->channels.load(std::memory_order_acquire) != ch ||
            ring->consumer_pid.load(std::memory_order_acquire) != my_pid) {
            std::cout << "{\"type\":\"unavailable\",\"reason\":\"driver_state_changed\"}\n" << std::flush;
            result = 3;
            break;
        }
        const auto now = std::chrono::steady_clock::now();
        if (now >= next_report) {
            report_capture("capture_telemetry");
            next_report = now + std::chrono::seconds(1);
        }
        uint64_t avail = 0;
        {
            const uint64_t w = ring->write_frame.load(std::memory_order_acquire);
            const uint64_t r = ring->read_frame.load(std::memory_order_relaxed);
            avail = w >= r ? (w - r) : 0;
            // Drain immediately. Ring capacity already bounds scheduling bursts; an
            // arbitrary 50 ms discard turns a recoverable pipe stall into PCM loss.
            // Pre-connection PCM is fenced separately when the consumer claims the ring.
            max_backlog_frames = std::max(max_backlog_frames, avail);
        }
        if (avail == 0) {
            if (max_frames > 0 && total_frames >= max_frames) break;
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
            continue;
        }
        uint32_t want = static_cast<uint32_t>(std::min<uint64_t>(avail, kQuantumFrames));
        if (max_frames > 0 && total_frames + want > max_frames) {
            want = static_cast<uint32_t>(max_frames - total_frames);
        }
        const uint32_t active_ch = ch;
        if (buf.size() < want * active_ch) buf.resize(want * active_ch);
        const uint32_t got = ring->read_interleaved(buf.data(), want, active_ch);
        if (got == 0) continue;
        if (ring->epoch.load(std::memory_order_acquire) != epoch) continue;

        const double pts = static_cast<double>(total_frames) / static_cast<double>(rate);
        const uint32_t payload_len = 8u + got * active_ch * 4u;
        packet.clear();
        append_u32_le(packet, payload_len);
        append_u64_le(packet, std::bit_cast<uint64_t>(pts));
        for (uint32_t i = 0; i < got * active_ch; ++i) {
            append_u32_le(packet, std::bit_cast<uint32_t>(buf[i]));
        }

        if (file_sink.is_open()) {
            file_sink.write(reinterpret_cast<const char*>(packet.data()), static_cast<std::streamsize>(packet.size()));
            file_sink.flush();
        } else if (out_fd >= 0) {
            if (!write_all_fd(out_fd, packet.data(), packet.size())) break;
        }
        total_frames += got;
        if (max_frames > 0 && total_frames >= max_frames) break;
    }

    stopping->store(true, std::memory_order_release);
    if (stdin_watch.joinable()) stdin_watch.detach();
    std::cout << "{\"type\":\"capture_stopped\",\"frames\":" << total_frames
              << ",\"channels\":" << ch << ",\"sampleRate\":" << rate << "}\n" << std::flush;
    return result;
}
#else
inline int run_shm_capture(
    const std::string&, const std::string&, int, uint32_t, uint32_t, uint64_t, bool
) {
    std::cout << "{\"type\":\"unavailable\",\"reason\":\"shm_capture_unsupported\"}\n" << std::flush;
    return 3;
}
#endif

} // namespace haus::audio
