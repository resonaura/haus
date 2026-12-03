// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once

#include <miniaudio.h>
#include <cstdio>
#include <cstring>
#include <iostream>
#include <string>
#include <vector>

#ifdef __APPLE__
#include <CoreAudio/CoreAudio.h>
#include <CoreFoundation/CoreFoundation.h>
#include <dispatch/dispatch.h>
#include <unistd.h>
#include <atomic>
#include <bit>
#endif

namespace haus::audio {

inline std::string json_escape(const std::string& in) {
    std::string out;
    out.reserve(in.size() + 8);
    for (unsigned char c : in) {
        if (c == '"') out += "\\\"";
        else if (c == '\\') out += "\\\\";
        else if (c == '\n') out += "\\n";
        else if (c == '\r') out += "\\r";
        else if (c == '\t') out += "\\t";
        else if (c < 0x20) {
            char buf[8];
            std::snprintf(buf, sizeof(buf), "\\u%04x", c);
            out += buf;
        } else {
            out.push_back(static_cast<char>(c));
        }
    }
    return out;
}

inline int list_miniaudio_devices() {
    const ma_backend backends[] = {
#ifdef _WIN32
        ma_backend_wasapi, ma_backend_dsound, ma_backend_winmm,
#elif defined(__APPLE__)
        ma_backend_coreaudio,
#else
        ma_backend_pulseaudio, ma_backend_alsa, ma_backend_jack,
#endif
    };
    ma_context context{};
    if (ma_context_init(backends, sizeof(backends) / sizeof(backends[0]), nullptr, &context) != MA_SUCCESS) {
        std::cout << "[]\n";
        return 0;
    }

    ma_device_info* playback = nullptr;
    ma_uint32 playback_count = 0;
    ma_device_info* capture = nullptr;
    ma_uint32 capture_count = 0;
    if (ma_context_get_devices(&context, &playback, &playback_count, &capture, &capture_count) != MA_SUCCESS) {
        ma_context_uninit(&context);
        std::cout << "[]\n";
        return 0;
    }

    std::cout << '[';
    bool first = true;
    auto emit = [&](const ma_device_info& info, const char* kind, ma_uint32 idx) {
        if (!first) std::cout << ',';
        first = false;
        const std::string id = std::string(kind) + ":" + std::to_string(idx) + ":" + info.name;
        std::cout << "{\"id\":\"" << json_escape(id) << "\",\"name\":\"" << json_escape(info.name)
                  << "\",\"isDefault\":" << (info.isDefault ? "true" : "false")
                  << ",\"kind\":\"" << kind << "\"}";
    };
    for (ma_uint32 i = 0; i < playback_count; ++i) emit(playback[i], "playback", i);
    for (ma_uint32 i = 0; i < capture_count; ++i) emit(capture[i], "capture", i);
    std::cout << "]\n";

    ma_context_uninit(&context);
    return 0;
}

#ifdef __APPLE__
inline std::string cfstr_to_utf8(CFStringRef ref) {
    if (!ref) return {};
    const char* cstr = CFStringGetCStringPtr(ref, kCFStringEncodingUTF8);
    if (cstr) return cstr;
    CFIndex len = CFStringGetLength(ref);
    CFIndex max_size = CFStringGetMaximumSizeForEncoding(len, kCFStringEncodingUTF8) + 1;
    std::string buf(static_cast<size_t>(max_size), '\0');
    if (CFStringGetCString(ref, buf.data(), max_size, kCFStringEncodingUTF8)) {
        buf.resize(std::strlen(buf.c_str()));
        return buf;
    }
    return {};
}

inline std::string resolve_macos_device_name_by_uid(const std::string& target_uid) {
    if (target_uid.empty()) return {};
    AudioObjectPropertyAddress list_addr{
        kAudioHardwarePropertyDevices,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain,
    };
    UInt32 data_size = 0;
    if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &list_addr, 0, nullptr, &data_size) != noErr ||
        data_size == 0) {
        return {};
    }
    std::vector<AudioObjectID> devices(data_size / sizeof(AudioObjectID));
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &list_addr, 0, nullptr, &data_size, devices.data()) != noErr) {
        return {};
    }
    for (AudioObjectID dev : devices) {
        CFStringRef uid_ref = nullptr;
        UInt32 sz = sizeof(CFStringRef);
        AudioObjectPropertyAddress uid_addr{
            kAudioDevicePropertyDeviceUID, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain
        };
        if (AudioObjectGetPropertyData(dev, &uid_addr, 0, nullptr, &sz, &uid_ref) != noErr || !uid_ref) continue;
        std::string uid = cfstr_to_utf8(uid_ref);
        CFRelease(uid_ref);
        if (uid != target_uid) continue;

        CFStringRef name_ref = nullptr;
        UInt32 nsz = sizeof(CFStringRef);
        AudioObjectPropertyAddress name_addr{
            kAudioObjectPropertyName, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain
        };
        if (AudioObjectGetPropertyData(dev, &name_addr, 0, nullptr, &nsz, &name_ref) == noErr && name_ref) {
            std::string name = cfstr_to_utf8(name_ref);
            CFRelease(name_ref);
            return name;
        }
    }
    return {};
}

inline int probe_macos_hal_endpoint(const std::string& expected_uid = "com.haus.audio.device.default") {
    AudioObjectPropertyAddress list_addr{
        kAudioHardwarePropertyDevices,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain,
    };
    UInt32 data_size = 0;
    if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &list_addr, 0, nullptr, &data_size) != noErr) {
        std::cout << "{\"present\":false,\"error\":\"coreaudio_query_failed\"}\n";
        return 1;
    }
    const size_t count = data_size / sizeof(AudioObjectID);
    std::vector<AudioObjectID> devices(count);
    if (count > 0 &&
        AudioObjectGetPropertyData(kAudioObjectSystemObject, &list_addr, 0, nullptr, &data_size, devices.data()) != noErr) {
        std::cout << "{\"present\":false,\"error\":\"coreaudio_list_failed\"}\n";
        return 1;
    }

    AudioObjectID default_out = kAudioObjectUnknown;
    UInt32 def_size = sizeof(AudioObjectID);
    AudioObjectPropertyAddress def_addr{
        kAudioHardwarePropertyDefaultOutputDevice,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain,
    };
    AudioObjectGetPropertyData(kAudioObjectSystemObject, &def_addr, 0, nullptr, &def_size, &default_out);

    std::string default_uid;
    if (default_out != kAudioObjectUnknown) {
        CFStringRef dref = nullptr;
        UInt32 sz = sizeof(CFStringRef);
        AudioObjectPropertyAddress uaddr{
            kAudioDevicePropertyDeviceUID, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain
        };
        if (AudioObjectGetPropertyData(default_out, &uaddr, 0, nullptr, &sz, &dref) == noErr && dref) {
            default_uid = cfstr_to_utf8(dref);
            CFRelease(dref);
        }
    }

    for (AudioObjectID dev : devices) {
        CFStringRef uid_ref = nullptr;
        UInt32 sz = sizeof(CFStringRef);
        AudioObjectPropertyAddress uid_addr{
            kAudioDevicePropertyDeviceUID, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain
        };
        if (AudioObjectGetPropertyData(dev, &uid_addr, 0, nullptr, &sz, &uid_ref) != noErr || !uid_ref) continue;
        std::string uid = cfstr_to_utf8(uid_ref);
        CFRelease(uid_ref);
        if (uid != expected_uid) continue;

        Float64 sample_rate = 0.0;
        UInt32 rsz = sizeof(Float64);
        AudioObjectPropertyAddress sr_addr{
            kAudioDevicePropertyNominalSampleRate, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain
        };
        AudioObjectGetPropertyData(dev, &sr_addr, 0, nullptr, &rsz, &sample_rate);

        auto query_u32 = [&](AudioObjectID obj, AudioObjectPropertySelector sel, AudioObjectPropertyScope scope, UInt32& out) -> bool {
            UInt32 sz32 = sizeof(UInt32);
            AudioObjectPropertyAddress pa{sel, scope, kAudioObjectPropertyElementMain};
            return AudioObjectGetPropertyData(obj, &pa, 0, nullptr, &sz32, &out) == noErr;
        };

        UInt32 dev_latency_frames = 0;
        const bool has_dev_latency = query_u32(dev, kAudioDevicePropertyLatency, kAudioObjectPropertyScopeOutput, dev_latency_frames);
        UInt32 safety_offset_frames = 0;
        const bool has_safety = query_u32(dev, kAudioDevicePropertySafetyOffset, kAudioObjectPropertyScopeOutput, safety_offset_frames);
        UInt32 buffer_frames = 0;
        const bool has_buf = query_u32(dev, kAudioDevicePropertyBufferFrameSize, kAudioObjectPropertyScopeOutput, buffer_frames);
        UInt32 transport_type = 0;
        query_u32(dev, kAudioDevicePropertyTransportType, kAudioObjectPropertyScopeGlobal, transport_type);

        UInt32 stream_latency_frames = 0;
        bool has_stream_latency = false;
        AudioObjectPropertyAddress st_addr{
            kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput, kAudioObjectPropertyElementMain
        };
        UInt32 st_bytes = 0;
        if (AudioObjectGetPropertyDataSize(dev, &st_addr, 0, nullptr, &st_bytes) == noErr && st_bytes >= sizeof(AudioObjectID)) {
            std::vector<AudioObjectID> streams(st_bytes / sizeof(AudioObjectID));
            if (AudioObjectGetPropertyData(dev, &st_addr, 0, nullptr, &st_bytes, streams.data()) == noErr && !streams.empty()) {
                has_stream_latency = query_u32(
                    streams[0], kAudioStreamPropertyLatency, kAudioObjectPropertyScopeGlobal, stream_latency_frames);
            }
        }

        const char* transport_label = "unknown";
        if (transport_type == kAudioDeviceTransportTypeVirtual) transport_label = "virtual";
        else if (transport_type == kAudioDeviceTransportTypeBuiltIn) transport_label = "built-in";
        else if (transport_type == kAudioDeviceTransportTypeUSB) transport_label = "usb";
        else if (transport_type == kAudioDeviceTransportTypeHDMI) transport_label = "hdmi";
        else if (transport_type == kAudioDeviceTransportTypeBluetooth) transport_label = "bluetooth";
        else if (transport_type == kAudioDeviceTransportTypeBluetoothLE) transport_label = "bluetooth-le";
        else if (transport_type == kAudioDeviceTransportTypeAirPlay) transport_label = "airplay";

        const double sr = sample_rate > 0.0 ? sample_rate : 48000.0;
        const uint64_t total_frames = static_cast<uint64_t>(dev_latency_frames) +
            static_cast<uint64_t>(stream_latency_frames) +
            static_cast<uint64_t>(safety_offset_frames) +
            static_cast<uint64_t>(buffer_frames);
        const double total_latency_ms = (static_cast<double>(total_frames) / sr) * 1000.0;

        std::cout << "{\"present\":true,\"uid\":\"" << json_escape(uid) << "\",\"isDefaultOutput\":"
                  << (dev == default_out ? "true" : "false") << ",\"defaultOutputUid\":\""
                  << json_escape(default_uid) << "\",\"sampleRate\":" << sample_rate
                  << ",\"transportType\":\"" << transport_label << "\""
                  << ",\"deviceLatencyFrames\":" << dev_latency_frames
                  << ",\"streamLatencyFrames\":" << stream_latency_frames
                  << ",\"safetyOffsetFrames\":" << safety_offset_frames
                  << ",\"bufferFrames\":" << buffer_frames
                  << ",\"hasHardwareTiming\":" << ((has_dev_latency || has_stream_latency || has_safety || has_buf) ? "true" : "false")
                  << ",\"totalReportedLatencyMs\":" << total_latency_ms << "}\n";
        return 0;
    }

    std::cout << "{\"present\":false,\"isDefaultOutput\":false,\"defaultOutputUid\":\""
              << json_escape(default_uid) << "\"}\n";
    return 0;
}

inline int set_macos_default_output(const std::string& target_uid) {
    AudioObjectPropertyAddress list_addr{
        kAudioHardwarePropertyDevices,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain,
    };
    UInt32 data_size = 0;
    if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &list_addr, 0, nullptr, &data_size) != noErr) {
        return 1;
    }
    const size_t count = data_size / sizeof(AudioObjectID);
    std::vector<AudioObjectID> devices(count);
    if (count > 0 &&
        AudioObjectGetPropertyData(kAudioObjectSystemObject, &list_addr, 0, nullptr, &data_size, devices.data()) != noErr) {
        return 1;
    }
    for (AudioObjectID dev : devices) {
        CFStringRef uid_ref = nullptr;
        UInt32 sz = sizeof(CFStringRef);
        AudioObjectPropertyAddress uid_addr{
            kAudioDevicePropertyDeviceUID, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain
        };
        if (AudioObjectGetPropertyData(dev, &uid_addr, 0, nullptr, &sz, &uid_ref) != noErr || !uid_ref) continue;
        std::string uid = cfstr_to_utf8(uid_ref);
        CFRelease(uid_ref);
        if (uid == target_uid) {
            AudioObjectPropertyAddress def_addr{
                kAudioHardwarePropertyDefaultOutputDevice,
                kAudioObjectPropertyScopeGlobal,
                kAudioObjectPropertyElementMain,
            };
            OSStatus st = AudioObjectSetPropertyData(
                kAudioObjectSystemObject, &def_addr, 0, nullptr, sizeof(AudioObjectID), &dev);
            return st == noErr ? 0 : 1;
        }
    }
    return 2;
}

// Event-driven CoreAudio default-output & device-list watcher (zero polling).
// Emits one JSON line per OS event until stdin reaches EOF.
inline int watch_macos_default_output(const std::string& expected_uid = "com.haus.audio.device.default") {
    auto emit_current = [&]() {
        probe_macos_hal_endpoint(expected_uid);
        std::cout << std::flush;
    };
    emit_current();

    dispatch_queue_t q = dispatch_queue_create("com.haus.audio.default-watch", DISPATCH_QUEUE_SERIAL);
    AudioObjectPropertyAddress def_addr{
        kAudioHardwarePropertyDefaultOutputDevice,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain,
    };
    AudioObjectPropertyAddress list_addr{
        kAudioHardwarePropertyDevices,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain,
    };

    AudioObjectPropertyListenerBlock listener = ^(UInt32, const AudioObjectPropertyAddress*) {
        probe_macos_hal_endpoint(expected_uid);
        std::cout << std::flush;
    };
    AudioObjectAddPropertyListenerBlock(kAudioObjectSystemObject, &def_addr, q, listener);
    AudioObjectAddPropertyListenerBlock(kAudioObjectSystemObject, &list_addr, q, listener);

    for (int ch = 0; (ch = std::cin.get()) != EOF;) {}

    AudioObjectRemovePropertyListenerBlock(kAudioObjectSystemObject, &def_addr, q, listener);
    AudioObjectRemovePropertyListenerBlock(kAudioObjectSystemObject, &list_addr, q, listener);
    dispatch_release(q);
    return 0;
}

// Captures real-time Float32LE PCM from the installed Haus Audio CoreAudio HAL loopback input
// using standard CoreAudio APIs (100% compatible with Core-Audio-Driver-Service sandbox).
inline int capture_macos_hal_coreaudio(
    const std::string& target_uid,
    int out_fd,
    uint32_t rate,
    uint32_t channels
) {
    const ma_backend backends[] = {ma_backend_coreaudio};
    ma_context ctx{};
    if (ma_context_init(backends, 1, nullptr, &ctx) != MA_SUCCESS) {
        std::cout << "{\"type\":\"unavailable\",\"reason\":\"coreaudio_context_failed\"}\n" << std::flush;
        return 3;
    }
    ma_device_info* pb = nullptr; ma_uint32 pb_cnt = 0;
    ma_device_info* cap = nullptr; ma_uint32 cap_cnt = 0;
    if (ma_context_get_devices(&ctx, &pb, &pb_cnt, &cap, &cap_cnt) != MA_SUCCESS) {
        ma_context_uninit(&ctx);
        std::cout << "{\"type\":\"unavailable\",\"reason\":\"coreaudio_enum_failed\"}\n" << std::flush;
        return 3;
    }
    const ma_device_id* chosen = nullptr;
    for (ma_uint32 i = 0; i < cap_cnt; ++i) {
        if (std::string(cap[i].id.coreaudio) == target_uid || std::string(cap[i].name) == "Haus Audio") {
            chosen = &cap[i].id;
            break;
        }
    }
    if (!chosen) {
        ma_context_uninit(&ctx);
        std::cout << "{\"type\":\"unavailable\",\"reason\":\"haus_audio_input_not_found\"}\n" << std::flush;
        return 3;
    }
    struct CaptureState {
        int fd;
        uint32_t rate;
        uint32_t channels;
        std::atomic<uint64_t> frames{0};
        std::vector<uint8_t> pkt;
    } state{out_fd, rate, channels, {0}, {}};
    state.pkt.reserve(12 + 4096 * channels * 4);

    ma_device_config cfg = ma_device_config_init(ma_device_type_capture);
    cfg.capture.pDeviceID = chosen;
    cfg.capture.format = ma_format_f32;
    cfg.capture.channels = channels;
    cfg.sampleRate = rate;
    cfg.pUserData = &state;
    cfg.dataCallback = [](ma_device* dev, void*, const void* input, ma_uint32 frame_count) {
        auto* st = static_cast<CaptureState*>(dev->pUserData);
        if (!st || !input || frame_count == 0 || st->fd < 0) return;
        const uint64_t cur = st->frames.fetch_add(frame_count, std::memory_order_relaxed);
        const double pts = static_cast<double>(cur) / static_cast<double>(st->rate);
        const uint32_t pcm_bytes = frame_count * st->channels * 4u;
        const uint32_t payload_len = 8u + pcm_bytes;
        st->pkt.resize(4u + payload_len);
        std::memcpy(st->pkt.data(), &payload_len, 4u);
        const uint64_t pts_bits = std::bit_cast<uint64_t>(pts);
        std::memcpy(st->pkt.data() + 4u, &pts_bits, 8u);
        std::memcpy(st->pkt.data() + 12u, input, pcm_bytes);
        size_t off = 0;
        while (off < st->pkt.size()) {
            const ssize_t n = ::write(st->fd, st->pkt.data() + off, st->pkt.size() - off);
            if (n <= 0) break;
            off += static_cast<size_t>(n);
        }
    };

    ma_device device{};
    if (ma_device_init(&ctx, &cfg, &device) != MA_SUCCESS || ma_device_start(&device) != MA_SUCCESS) {
        ma_device_uninit(&device);
        ma_context_uninit(&ctx);
        std::cout << "{\"type\":\"unavailable\",\"reason\":\"coreaudio_capture_start_failed\"}\n" << std::flush;
        return 3;
    }
    std::cout << "{\"type\":\"ready\",\"reason\":\"macos_hal_capture\",\"uid\":\""
              << json_escape(target_uid) << "\",\"sampleRate\":" << rate
              << ",\"channels\":" << channels << "}\n" << std::flush;
    for (int ch = 0; (ch = std::cin.get()) != EOF;) {}
    ma_device_uninit(&device);
    ma_context_uninit(&ctx);
    return 0;
}
#endif

} // namespace haus::audio
