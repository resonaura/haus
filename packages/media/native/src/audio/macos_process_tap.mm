// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#ifdef __APPLE__

#include "macos_process_tap.hpp"
#import <CoreAudio/AudioHardware.h>
#import <CoreAudio/AudioHardwareTapping.h>
#import <CoreAudio/CATapDescription.h>
#import <Foundation/Foundation.h>
#include <algorithm>
#include <atomic>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <thread>
#include <unistd.h>
#include <vector>

namespace haus::audio {
namespace {

inline std::string json_escape_tap(const std::string& in) {
    std::string out;
    out.reserve(in.size() + 8);
    for (unsigned char c : in) {
        if (c == '"') out += "\\\"";
        else if (c == '\\') out += "\\\\";
        else if (c == '\n') out += "\\n";
        else if (c == '\r') out += "\\r";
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

AudioObjectID translate_pid_to_process_object(pid_t pid) {
    if (pid <= 1) return kAudioObjectUnknown;
    AudioObjectPropertyAddress addr{
        kAudioHardwarePropertyTranslatePIDToProcessObject,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain,
    };
    AudioObjectID obj = kAudioObjectUnknown;
    UInt32 size = sizeof(AudioObjectID);
    OSStatus st = AudioObjectGetPropertyData(
        kAudioObjectSystemObject, &addr, sizeof(pid_t), &pid, &size, &obj);
    return (st == noErr && size == sizeof(AudioObjectID)) ? obj : kAudioObjectUnknown;
}

NSArray<NSNumber*>* collect_excluded_process_objects() {
    NSMutableArray<NSNumber*>* excluded = [NSMutableArray array];
    auto add_pid = [&](pid_t pid) {
        const AudioObjectID obj = translate_pid_to_process_object(pid);
        if (obj != kAudioObjectUnknown) {
            NSNumber* num = @(obj);
            if (![excluded containsObject:num]) {
                [excluded addObject:num];
            }
        }
    };
    add_pid(::getpid());
    if (const char* env_pids = std::getenv("HAUS_TAP_EXCLUDE_PIDS")) {
        std::string list(env_pids);
        size_t pos = 0;
        while (pos < list.size()) {
            size_t comma = list.find(',', pos);
            std::string tok = list.substr(pos, comma == std::string::npos ? std::string::npos : comma - pos);
            if (!tok.empty()) {
                add_pid(static_cast<pid_t>(std::atoi(tok.c_str())));
            }
            if (comma == std::string::npos) break;
            pos = comma + 1;
        }
    }
    return excluded;
}

struct TapSpscRing {
    static constexpr uint32_t kMaxCh = 12u;
    static constexpr uint32_t kCapacityFrames = 65536u;
    static constexpr uint32_t kMask = kCapacityFrames - 1u;

    alignas(64) std::atomic<uint64_t> write_pos{0u};
    alignas(64) std::atomic<uint64_t> read_pos{0u};
    std::atomic<uint64_t> overruns{0u};
    float samples[kCapacityFrames * kMaxCh]{};

    void push_interleaved(const float* src, uint32_t frames, uint32_t src_ch, uint32_t dst_ch) noexcept {
        if (!src || frames == 0 || src_ch == 0 || dst_ch == 0 || dst_ch > kMaxCh) return;
        const uint64_t r = read_pos.load(std::memory_order_acquire);
        const uint64_t w = write_pos.load(std::memory_order_relaxed);
        const uint64_t free_frames = kCapacityFrames > (w - r) ? (kCapacityFrames - (w - r)) : 0u;
        const uint32_t to_write = static_cast<uint32_t>(std::min<uint64_t>(frames, free_frames));
        if (to_write < frames) {
            overruns.fetch_add(frames - to_write, std::memory_order_relaxed);
        }
        for (uint32_t f = 0; f < to_write; ++f) {
            const uint32_t slot = static_cast<uint32_t>((w + f) & kMask) * kMaxCh;
            const size_t base = static_cast<size_t>(f) * src_ch;
            for (uint32_t c = 0; c < dst_ch; ++c) {
                const float v = c < src_ch ? src[base + c] : (src_ch == 1u ? src[base] : 0.0f);
                samples[slot + c] = std::isfinite(v) ? std::clamp(v, -1.0f, 1.0f) : 0.0f;
            }
        }
        write_pos.store(w + to_write, std::memory_order_release);
    }

    void push_planar(const AudioBufferList* abl, uint32_t frames, uint32_t dst_ch) noexcept {
        if (!abl || abl->mNumberBuffers == 0 || frames == 0 || dst_ch == 0 || dst_ch > kMaxCh) return;
        const uint64_t r = read_pos.load(std::memory_order_acquire);
        const uint64_t w = write_pos.load(std::memory_order_relaxed);
        const uint64_t free_frames = kCapacityFrames > (w - r) ? (kCapacityFrames - (w - r)) : 0u;
        const uint32_t to_write = static_cast<uint32_t>(std::min<uint64_t>(frames, free_frames));
        if (to_write < frames) {
            overruns.fetch_add(frames - to_write, std::memory_order_relaxed);
        }
        const uint32_t nbuf = abl->mNumberBuffers;
        for (uint32_t f = 0; f < to_write; ++f) {
            const uint32_t slot = static_cast<uint32_t>((w + f) & kMask) * kMaxCh;
            for (uint32_t c = 0; c < dst_ch; ++c) {
                float v = 0.0f;
                const uint32_t bi = c < nbuf ? c : (nbuf == 1u ? 0u : c % nbuf);
                const AudioBuffer& buf = abl->mBuffers[bi];
                if (buf.mData && buf.mDataByteSize >= (f + 1u) * sizeof(float)) {
                    v = static_cast<const float*>(buf.mData)[f];
                }
                samples[slot + c] = std::isfinite(v) ? std::clamp(v, -1.0f, 1.0f) : 0.0f;
            }
        }
        write_pos.store(w + to_write, std::memory_order_release);
    }

    uint32_t pop(float* dst, uint32_t max_frames, uint32_t ch) noexcept {
        const uint64_t r = read_pos.load(std::memory_order_relaxed);
        const uint64_t w = write_pos.load(std::memory_order_acquire);
        const uint32_t avail = static_cast<uint32_t>(std::min<uint64_t>(max_frames, w >= r ? (w - r) : 0u));
        for (uint32_t f = 0; f < avail; ++f) {
            const uint32_t slot = static_cast<uint32_t>((r + f) & kMask) * kMaxCh;
            const size_t base = static_cast<size_t>(f) * ch;
            for (uint32_t c = 0; c < ch; ++c) {
                dst[base + c] = samples[slot + c];
            }
        }
        read_pos.store(r + avail, std::memory_order_release);
        return avail;
    }
};

} // namespace

int capture_macos_process_tap(
    const std::string& target_uid,
    int out_fd,
    uint32_t requested_rate,
    uint32_t requested_channels
) {
    if (@available(macOS 14.2, *)) {
        @autoreleasepool {
            NSArray<NSNumber*>* excluded = collect_excluded_process_objects();
            NSString* uidStr = target_uid.empty() ? nil : [NSString stringWithUTF8String:target_uid.c_str()];
            CATapDescription* desc = nil;
            if (uidStr && ![uidStr isEqualToString:@"global"]) {
                desc = [[CATapDescription alloc] initExcludingProcesses:excluded
                                                           andDeviceUID:uidStr
                                                             withStream:0];
            }
            if (!desc) {
                desc = [[CATapDescription alloc] initStereoGlobalTapButExcludeProcesses:excluded];
            }
            desc.name = @"Haus Direct Playback Tap";
            desc.privateTap = YES;
            desc.muteBehavior = CATapUnmuted;

            AudioObjectID tap_id = kAudioObjectUnknown;
            OSStatus st = AudioHardwareCreateProcessTap(desc, &tap_id);
            if (st != noErr || tap_id == kAudioObjectUnknown) {
                std::cout << "{\"type\":\"unavailable\",\"reason\":\"macos_process_tap_create_failed\",\"osStatus\":"
                          << st << "}\n" << std::flush;
                return 3;
            }

            CFStringRef tap_uid_cf = nullptr;
            UInt32 prop_size = sizeof(CFStringRef);
            AudioObjectPropertyAddress uid_addr{
                kAudioTapPropertyUID, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain
            };
            st = AudioObjectGetPropertyData(tap_id, &uid_addr, 0, nullptr, &prop_size, &tap_uid_cf);
            if (st != noErr || !tap_uid_cf) {
                AudioHardwareDestroyProcessTap(tap_id);
                std::cout << "{\"type\":\"unavailable\",\"reason\":\"macos_process_tap_uid_failed\",\"osStatus\":"
                          << st << "}\n" << std::flush;
                return 3;
            }
            NSString* tap_uid = CFBridgingRelease(tap_uid_cf);

            AudioStreamBasicDescription tap_asbd{};
            UInt32 asbd_size = sizeof(tap_asbd);
            AudioObjectPropertyAddress fmt_addr{
                kAudioTapPropertyFormat, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain
            };
            AudioObjectGetPropertyData(tap_id, &fmt_addr, 0, nullptr, &asbd_size, &tap_asbd);

            const uint32_t tap_rate = tap_asbd.mSampleRate > 0 ? static_cast<uint32_t>(std::llround(tap_asbd.mSampleRate)) : requested_rate;
            const uint32_t tap_ch = tap_asbd.mChannelsPerFrame > 0 ? std::clamp<uint32_t>(tap_asbd.mChannelsPerFrame, 1u, TapSpscRing::kMaxCh) : requested_channels;
            const bool is_non_interleaved = (tap_asbd.mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0;

            NSMutableDictionary* agg_dict = [@{
                @kAudioAggregateDeviceNameKey: @"Haus Direct Tap Aggregate",
                @kAudioAggregateDeviceUIDKey: [NSString stringWithFormat:@"com.haus.audio.tap.agg.%@", [[NSUUID UUID] UUIDString]],
                @kAudioAggregateDeviceIsPrivateKey: @YES,
                @kAudioAggregateDeviceTapAutoStartKey: @YES,
                @kAudioAggregateDeviceTapListKey: @[
                    @{
                        @kAudioSubTapUIDKey: tap_uid,
                        @kAudioSubTapDriftCompensationKey: @YES,
                    }
                ],
            } mutableCopy];
            if (uidStr && ![uidStr isEqualToString:@"global"]) {
                agg_dict[@kAudioAggregateDeviceSubDeviceListKey] = @[
                    @{ @kAudioSubDeviceUIDKey: uidStr }
                ];
                agg_dict[@kAudioAggregateDeviceMainSubDeviceKey] = uidStr;
            }

            AudioObjectID agg_id = kAudioObjectUnknown;
            st = AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)agg_dict, &agg_id);
            if (st != noErr || agg_id == kAudioObjectUnknown) {
                AudioHardwareDestroyProcessTap(tap_id);
                std::cout << "{\"type\":\"unavailable\",\"reason\":\"macos_process_tap_aggregate_failed\",\"osStatus\":"
                          << st << "}\n" << std::flush;
                return 3;
            }

            auto ring = std::make_unique<TapSpscRing>();
            TapSpscRing* ring_raw = ring.get();
            std::atomic<bool> running{true};
            std::atomic<bool>* running_ptr = &running;

            AudioDeviceIOProcID io_proc = nullptr;
            st = AudioDeviceCreateIOProcIDWithBlock(&io_proc, agg_id, nil,
                ^(const AudioTimeStamp*,
                  const AudioBufferList* inInputData,
                  const AudioTimeStamp*,
                  AudioBufferList*,
                  const AudioTimeStamp*) {
                    if (!running_ptr->load(std::memory_order_relaxed) || !inInputData || inInputData->mNumberBuffers == 0) {
                        return;
                    }
                    const AudioBuffer& first = inInputData->mBuffers[0];
                    if (is_non_interleaved || inInputData->mNumberBuffers > 1) {
                        const uint32_t frames = first.mDataByteSize / sizeof(float);
                        ring_raw->push_planar(inInputData, frames, tap_ch);
                    } else if (first.mData && first.mNumberChannels > 0) {
                        const uint32_t src_ch = first.mNumberChannels;
                        const uint32_t frames = first.mDataByteSize / (src_ch * sizeof(float));
                        ring_raw->push_interleaved(static_cast<const float*>(first.mData), frames, src_ch, tap_ch);
                    }
                });

            if (st != noErr || !io_proc) {
                AudioHardwareDestroyAggregateDevice(agg_id);
                AudioHardwareDestroyProcessTap(tap_id);
                std::cout << "{\"type\":\"unavailable\",\"reason\":\"macos_process_tap_ioproc_failed\",\"osStatus\":"
                          << st << "}\n" << std::flush;
                return 3;
            }

            st = AudioDeviceStart(agg_id, io_proc);
            if (st != noErr) {
                AudioDeviceDestroyIOProcID(agg_id, io_proc);
                AudioHardwareDestroyAggregateDevice(agg_id);
                AudioHardwareDestroyProcessTap(tap_id);
                std::cout << "{\"type\":\"unavailable\",\"reason\":\"macos_process_tap_start_failed\",\"osStatus\":"
                          << st << "}\n" << std::flush;
                return 3;
            }

            std::thread writer([&] {
                constexpr uint32_t kChunkFrames = 480u; // 10 ms low-latency chunks
                std::vector<float> buf(static_cast<size_t>(kChunkFrames) * tap_ch);
                std::vector<uint8_t> pkt(12u + static_cast<size_t>(kChunkFrames) * tap_ch * 4u);
                uint64_t total_frames = 0u;
                while (running.load(std::memory_order_acquire)) {
                    const uint32_t got = ring_raw->pop(buf.data(), kChunkFrames, tap_ch);
                    if (got == 0u) {
                        std::this_thread::sleep_for(std::chrono::milliseconds(2));
                        continue;
                    }
                    const double pts = static_cast<double>(total_frames) / static_cast<double>(tap_rate);
                    total_frames += got;
                    const uint32_t pcm_bytes = got * tap_ch * 4u;
                    const uint32_t payload_len = 8u + pcm_bytes;
                    pkt.resize(4u + payload_len);
                    std::memcpy(pkt.data(), &payload_len, 4u);
                    const uint64_t pts_bits = std::bit_cast<uint64_t>(pts);
                    std::memcpy(pkt.data() + 4u, &pts_bits, 8u);
                    std::memcpy(pkt.data() + 12u, buf.data(), pcm_bytes);
                    size_t off = 0u;
                    while (off < pkt.size() && out_fd >= 0) {
                        const ssize_t n = ::write(out_fd, pkt.data() + off, pkt.size() - off);
                        if (n <= 0) break;
                        off += static_cast<size_t>(n);
                    }
                }
            });

            std::cout << "{\"type\":\"ready\",\"reason\":\"macos_process_tap\",\"uid\":\""
                      << json_escape_tap(target_uid) << "\",\"sampleRate\":" << tap_rate
                      << ",\"channels\":" << tap_ch << "}\n" << std::flush;

            for (int ch = 0; (ch = std::cin.get()) != EOF;) {}

            running.store(false, std::memory_order_release);
            AudioDeviceStop(agg_id, io_proc);
            if (writer.joinable()) writer.join();
            AudioDeviceDestroyIOProcID(agg_id, io_proc);
            AudioHardwareDestroyAggregateDevice(agg_id);
            AudioHardwareDestroyProcessTap(tap_id);
            return 0;
        }
    }
    return -1;
}

} // namespace haus::audio
#endif // __APPLE__
