// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once

#include <CoreAudio/AudioServerPlugIn.h>
#include <CoreFoundation/CoreFoundation.h>
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <cmath>

namespace haus::hal_driver {

// Lock-free real-time overwrite loopback ring for CoreAudio WriteMix -> ReadInput.
// Never drops newest output samples when no capture client is attached, and snaps
// the read cursor on start/overrun so capture latency stays within one IO cycle.
struct LoopbackRing {
    static constexpr uint32_t kCap = 16384u;
    static constexpr uint32_t kMask = kCap - 1u;
    static constexpr uint32_t kMaxCh = 12u;

    alignas(64) std::atomic<uint64_t> write_pos{0u};
    alignas(64) std::atomic<uint64_t> read_pos{0u};
    float samples[kCap * kMaxCh]{};

    void reset() noexcept {
        write_pos.store(0u, std::memory_order_relaxed);
        read_pos.store(0u, std::memory_order_release);
    }

    void write(const float* src, uint32_t frames, uint32_t ch, float vol) noexcept {
        if (!src || ch == 0u || ch > kMaxCh || frames == 0u) return;
        const uint64_t w = write_pos.load(std::memory_order_relaxed);
        for (uint32_t f = 0u; f < frames; ++f) {
            const uint32_t slot = static_cast<uint32_t>((w + f) & kMask) * kMaxCh;
            const uint32_t base = f * ch;
            for (uint32_t c = 0u; c < ch; ++c) {
                samples[slot + c] = std::clamp(src[base + c] * vol, -1.0f, 1.0f);
            }
        }
        write_pos.store(w + frames, std::memory_order_release);
    }

    void read(float* dst, uint32_t frames, uint32_t ch) noexcept {
        if (!dst || ch == 0u || ch > kMaxCh || frames == 0u) return;
        const uint64_t w = write_pos.load(std::memory_order_acquire);
        uint64_t r = read_pos.load(std::memory_order_relaxed);
        if (w <= r) {
            std::memset(dst, 0, static_cast<size_t>(frames) * ch * sizeof(float));
            return;
        }
        const uint64_t max_lag = std::max<uint64_t>(static_cast<uint64_t>(frames) * 4u, 4096u);
        if (w - r > max_lag) {
            r = w > frames ? (w - frames) : 0u;
        }
        const uint32_t to_read = static_cast<uint32_t>(std::min<uint64_t>(frames, w - r));
        for (uint32_t f = 0u; f < to_read; ++f) {
            const uint32_t slot = static_cast<uint32_t>((r + f) & kMask) * kMaxCh;
            const uint32_t base = f * ch;
            for (uint32_t c = 0u; c < ch; ++c) {
                dst[base + c] = samples[slot + c];
            }
        }
        if (to_read < frames) {
            std::memset(dst + static_cast<size_t>(to_read) * ch, 0,
                        static_cast<size_t>(frames - to_read) * ch * sizeof(float));
        }
        read_pos.store(r + to_read, std::memory_order_release);
    }
};

enum ObjectId : AudioObjectID {
    kObjectID_PlugIn = kAudioObjectPlugInObject,
    kObjectID_Device = 2,
    kObjectID_Stream_Output = 3,
    kObjectID_Volume_Output = 4,
    kObjectID_Mute_Output = 5,
    kObjectID_Stream_Input = 6,
};

constexpr Float64 kSupportedRates[] = {44100.0, 48000.0, 88200.0, 96000.0, 192000.0};
constexpr UInt32 kSupportedChannels[] = {2u, 6u, 8u, 12u}; // 2.0, 5.1, 7.1, 7.1.4
constexpr UInt32 kZeroTimestampPeriodFrames = 4096u;
constexpr UInt32 kConfigChangeRateAndCh = 1u;

inline AudioStreamBasicDescription make_asbd(Float64 sample_rate, UInt32 channels) noexcept {
    AudioStreamBasicDescription desc{};
    desc.mSampleRate = sample_rate;
    desc.mFormatID = kAudioFormatLinearPCM;
    desc.mFormatFlags =
        static_cast<AudioFormatFlags>(kAudioFormatFlagIsFloat) |
        static_cast<AudioFormatFlags>(kAudioFormatFlagsNativeEndian) |
        static_cast<AudioFormatFlags>(kAudioFormatFlagIsPacked);
    desc.mBitsPerChannel = 32u;
    desc.mChannelsPerFrame = channels;
    desc.mFramesPerPacket = 1u;
    desc.mBytesPerFrame = sizeof(Float32) * channels;
    desc.mBytesPerPacket = sizeof(Float32) * channels;
    return desc;
}

inline AudioChannelLayoutTag layout_tag_for_channels(UInt32 ch) noexcept {
    switch (ch) {
        case 12: return kAudioChannelLayoutTag_Atmos_7_1_4;
        case 8: return kAudioChannelLayoutTag_MPEG_7_1_A;
        case 6: return kAudioChannelLayoutTag_MPEG_5_1_A;
        default: return kAudioChannelLayoutTag_Stereo;
    }
}

inline Boolean has_property_helper(AudioObjectID objectId, const AudioObjectPropertyAddress* addr) noexcept {
    if (!addr) return false;
    switch (objectId) {
        case kObjectID_PlugIn:
            return addr->mSelector == kAudioObjectPropertyBaseClass ||
                   addr->mSelector == kAudioObjectPropertyClass ||
                   addr->mSelector == kAudioObjectPropertyOwner ||
                   addr->mSelector == kAudioObjectPropertyManufacturer ||
                   addr->mSelector == kAudioObjectPropertyOwnedObjects ||
                   addr->mSelector == kAudioPlugInPropertyDeviceList ||
                   addr->mSelector == kAudioPlugInPropertyTranslateUIDToDevice ||
                   addr->mSelector == kAudioPlugInPropertyResourceBundle;
        case kObjectID_Device:
            return addr->mSelector == kAudioObjectPropertyBaseClass ||
                   addr->mSelector == kAudioObjectPropertyClass ||
                   addr->mSelector == kAudioObjectPropertyOwner ||
                   addr->mSelector == kAudioObjectPropertyName ||
                   addr->mSelector == kAudioObjectPropertyManufacturer ||
                   addr->mSelector == kAudioObjectPropertyOwnedObjects ||
                   addr->mSelector == kAudioDevicePropertyDeviceUID ||
                   addr->mSelector == kAudioDevicePropertyModelUID ||
                   addr->mSelector == kAudioDevicePropertyTransportType ||
                   addr->mSelector == kAudioDevicePropertyRelatedDevices ||
                   addr->mSelector == kAudioDevicePropertyIsHidden ||
                   addr->mSelector == kAudioDevicePropertyDeviceIsAlive ||
                   addr->mSelector == kAudioDevicePropertyDeviceIsRunning ||
                   addr->mSelector == kAudioDevicePropertyDeviceCanBeDefaultDevice ||
                   addr->mSelector == kAudioDevicePropertyDeviceCanBeDefaultSystemDevice ||
                   addr->mSelector == kAudioDevicePropertyNominalSampleRate ||
                   addr->mSelector == kAudioDevicePropertyAvailableNominalSampleRates ||
                   addr->mSelector == kAudioDevicePropertyStreams ||
                   addr->mSelector == kAudioDevicePropertyPreferredChannelsForStereo ||
                   addr->mSelector == kAudioDevicePropertyPreferredChannelLayout ||
                   addr->mSelector == kAudioObjectPropertyControlList ||
                   addr->mSelector == kAudioDevicePropertyLatency ||
                   addr->mSelector == kAudioDevicePropertySafetyOffset ||
                   addr->mSelector == kAudioDevicePropertyZeroTimeStampPeriod ||
                   addr->mSelector == kAudioDevicePropertyClockDomain;
        case kObjectID_Stream_Output:
        case kObjectID_Stream_Input:
            return addr->mSelector == kAudioObjectPropertyBaseClass ||
                   addr->mSelector == kAudioObjectPropertyClass ||
                   addr->mSelector == kAudioObjectPropertyOwner ||
                   addr->mSelector == kAudioStreamPropertyIsActive ||
                   addr->mSelector == kAudioStreamPropertyDirection ||
                   addr->mSelector == kAudioStreamPropertyTerminalType ||
                   addr->mSelector == kAudioStreamPropertyStartingChannel ||
                   addr->mSelector == kAudioStreamPropertyLatency ||
                   addr->mSelector == kAudioStreamPropertyVirtualFormat ||
                   addr->mSelector == kAudioStreamPropertyPhysicalFormat ||
                   addr->mSelector == kAudioStreamPropertyAvailableVirtualFormats ||
                   addr->mSelector == kAudioStreamPropertyAvailablePhysicalFormats;
        case kObjectID_Volume_Output:
            return addr->mSelector == kAudioObjectPropertyBaseClass ||
                   addr->mSelector == kAudioObjectPropertyClass ||
                   addr->mSelector == kAudioObjectPropertyOwner ||
                   addr->mSelector == kAudioControlPropertyScope ||
                   addr->mSelector == kAudioControlPropertyElement ||
                   addr->mSelector == kAudioLevelControlPropertyScalarValue ||
                   addr->mSelector == kAudioLevelControlPropertyDecibelValue ||
                   addr->mSelector == kAudioLevelControlPropertyDecibelRange;
        case kObjectID_Mute_Output:
            return addr->mSelector == kAudioObjectPropertyBaseClass ||
                   addr->mSelector == kAudioObjectPropertyClass ||
                   addr->mSelector == kAudioObjectPropertyOwner ||
                   addr->mSelector == kAudioControlPropertyScope ||
                   addr->mSelector == kAudioControlPropertyElement ||
                   addr->mSelector == kAudioBooleanControlPropertyValue;
        default:
            return false;
    }
}

inline OSStatus get_property_data_size_helper(AudioObjectID objectId, const AudioObjectPropertyAddress* addr, UInt32* outSize) noexcept {
    if (!addr || !outSize) return kAudioHardwareIllegalOperationError;
    *outSize = 0;
    if (objectId == kObjectID_PlugIn) {
        if (addr->mSelector == kAudioPlugInPropertyDeviceList ||
            addr->mSelector == kAudioObjectPropertyOwnedObjects ||
            addr->mSelector == kAudioPlugInPropertyTranslateUIDToDevice) {
            *outSize = sizeof(AudioObjectID);
            return kAudioHardwareNoError;
        }
    }
    if (objectId == kObjectID_Device) {
        if (addr->mSelector == kAudioDevicePropertyAvailableNominalSampleRates) {
            *outSize = sizeof(AudioValueRange) * (sizeof(kSupportedRates) / sizeof(kSupportedRates[0]));
            return kAudioHardwareNoError;
        }
        if (addr->mSelector == kAudioDevicePropertyStreams) {
            *outSize = (addr->mScope == kAudioObjectPropertyScopeGlobal)
                           ? sizeof(AudioObjectID) * 2
                           : (addr->mScope == kAudioObjectPropertyScopeOutput ||
                              addr->mScope == kAudioObjectPropertyScopeInput)
                                 ? sizeof(AudioObjectID)
                                 : 0;
            return kAudioHardwareNoError;
        }
        if (addr->mSelector == kAudioObjectPropertyOwnedObjects) {
            if (addr->mScope == kAudioObjectPropertyScopeInput) *outSize = sizeof(AudioObjectID);
            else if (addr->mScope == kAudioObjectPropertyScopeOutput) *outSize = sizeof(AudioObjectID) * 3;
            else *outSize = sizeof(AudioObjectID) * 4;
            return kAudioHardwareNoError;
        }
        if (addr->mSelector == kAudioObjectPropertyControlList) {
            *outSize = (addr->mScope == kAudioObjectPropertyScopeInput) ? 0 : sizeof(AudioObjectID) * 2;
            return kAudioHardwareNoError;
        }
        if (addr->mSelector == kAudioDevicePropertyPreferredChannelsForStereo) {
            *outSize = sizeof(UInt32) * 2;
            return kAudioHardwareNoError;
        }
        if (addr->mSelector == kAudioDevicePropertyPreferredChannelLayout) {
            *outSize = sizeof(AudioChannelLayout);
            return kAudioHardwareNoError;
        }
        if (addr->mSelector == kAudioDevicePropertyRelatedDevices) {
            *outSize = sizeof(AudioObjectID);
            return kAudioHardwareNoError;
        }
    }
    if (objectId == kObjectID_Stream_Output || objectId == kObjectID_Stream_Input) {
        if (addr->mSelector == kAudioStreamPropertyVirtualFormat ||
            addr->mSelector == kAudioStreamPropertyPhysicalFormat) {
            *outSize = sizeof(AudioStreamBasicDescription);
            return kAudioHardwareNoError;
        }
        if (addr->mSelector == kAudioStreamPropertyAvailableVirtualFormats ||
            addr->mSelector == kAudioStreamPropertyAvailablePhysicalFormats) {
            constexpr size_t nr = sizeof(kSupportedRates) / sizeof(kSupportedRates[0]);
            constexpr size_t nc = sizeof(kSupportedChannels) / sizeof(kSupportedChannels[0]);
            *outSize = static_cast<UInt32>(sizeof(AudioStreamRangedDescription) * nr * nc);
            return kAudioHardwareNoError;
        }
    }
    *outSize = sizeof(UInt32);
    if (addr->mSelector == kAudioObjectPropertyName ||
        addr->mSelector == kAudioObjectPropertyManufacturer ||
        addr->mSelector == kAudioDevicePropertyDeviceUID ||
        addr->mSelector == kAudioDevicePropertyModelUID ||
        addr->mSelector == kAudioPlugInPropertyResourceBundle) {
        *outSize = sizeof(CFStringRef);
    } else if (addr->mSelector == kAudioDevicePropertyNominalSampleRate) {
        *outSize = sizeof(Float64);
    } else if (addr->mSelector == kAudioLevelControlPropertyDecibelValue) {
        *outSize = sizeof(Float32);
    } else if (addr->mSelector == kAudioLevelControlPropertyDecibelRange) {
        *outSize = sizeof(AudioValueRange);
    }
    return kAudioHardwareNoError;
}

inline OSStatus get_stream_property_data_helper(
    AudioObjectID objectId,
    const AudioObjectPropertyAddress* addr,
    UInt32 channels,
    Float64 sampleRate,
    UInt32 inMax,
    UInt32* outSize,
    void* outData
) noexcept {
    const auto writeU32 = [&](UInt32 v) -> OSStatus {
        if (inMax < sizeof(UInt32)) return kAudioHardwareBadPropertySizeError;
        *static_cast<UInt32*>(outData) = v;
        *outSize = sizeof(UInt32);
        return kAudioHardwareNoError;
    };
    const bool isInput = (objectId == kObjectID_Stream_Input);
    if (addr->mSelector == kAudioObjectPropertyBaseClass) return writeU32(kAudioObjectClassID);
    if (addr->mSelector == kAudioObjectPropertyClass) return writeU32(kAudioStreamClassID);
    if (addr->mSelector == kAudioObjectPropertyOwner) return writeU32(kObjectID_Device);
    if (addr->mSelector == kAudioStreamPropertyIsActive) return writeU32(1u);
    if (addr->mSelector == kAudioStreamPropertyDirection) return writeU32(isInput ? 1u : 0u);
    if (addr->mSelector == kAudioStreamPropertyTerminalType) {
        return writeU32(isInput ? kAudioStreamTerminalTypeLine : kAudioStreamTerminalTypeSpeaker);
    }
    if (addr->mSelector == kAudioStreamPropertyStartingChannel) return writeU32(1u);
    if (addr->mSelector == kAudioStreamPropertyLatency) return writeU32(0u);
    if (addr->mSelector == kAudioStreamPropertyVirtualFormat ||
        addr->mSelector == kAudioStreamPropertyPhysicalFormat) {
        if (inMax < sizeof(AudioStreamBasicDescription)) return kAudioHardwareBadPropertySizeError;
        *static_cast<AudioStreamBasicDescription*>(outData) = make_asbd(sampleRate, channels);
        *outSize = sizeof(AudioStreamBasicDescription);
        return kAudioHardwareNoError;
    }
    if (addr->mSelector == kAudioStreamPropertyAvailableVirtualFormats ||
        addr->mSelector == kAudioStreamPropertyAvailablePhysicalFormats) {
        constexpr size_t nr = sizeof(kSupportedRates) / sizeof(kSupportedRates[0]);
        constexpr size_t nc = sizeof(kSupportedChannels) / sizeof(kSupportedChannels[0]);
        const UInt32 needed = static_cast<UInt32>(sizeof(AudioStreamRangedDescription) * nr * nc);
        if (inMax < needed) return kAudioHardwareBadPropertySizeError;
        auto* out = static_cast<AudioStreamRangedDescription*>(outData);
        size_t idx = 0;
        for (UInt32 ch : kSupportedChannels) {
            for (Float64 rate : kSupportedRates) {
                out[idx].mFormat = make_asbd(rate, ch);
                out[idx].mSampleRateRange = {rate, rate};
                ++idx;
            }
        }
        *outSize = needed;
        return kAudioHardwareNoError;
    }
    return kAudioHardwareUnknownPropertyError;
}

inline OSStatus get_control_property_data_helper(
    AudioObjectID objectId,
    const AudioObjectPropertyAddress* addr,
    Float32 volumeScalar,
    bool muted,
    UInt32 inMax,
    UInt32* outSize,
    void* outData
) noexcept {
    const auto writeU32 = [&](UInt32 v) -> OSStatus {
        if (inMax < sizeof(UInt32)) return kAudioHardwareBadPropertySizeError;
        *static_cast<UInt32*>(outData) = v;
        *outSize = sizeof(UInt32);
        return kAudioHardwareNoError;
    };
    if (objectId == kObjectID_Volume_Output) {
        if (addr->mSelector == kAudioObjectPropertyBaseClass) return writeU32(kAudioLevelControlClassID);
        if (addr->mSelector == kAudioObjectPropertyClass) return writeU32(kAudioVolumeControlClassID);
        if (addr->mSelector == kAudioObjectPropertyOwner) return writeU32(kObjectID_Device);
        if (addr->mSelector == kAudioControlPropertyScope) return writeU32(kAudioObjectPropertyScopeOutput);
        if (addr->mSelector == kAudioControlPropertyElement) return writeU32(kAudioObjectPropertyElementMain);
        if (addr->mSelector == kAudioLevelControlPropertyScalarValue) {
            if (inMax < sizeof(Float32)) return kAudioHardwareBadPropertySizeError;
            *static_cast<Float32*>(outData) = volumeScalar;
            *outSize = sizeof(Float32);
            return kAudioHardwareNoError;
        }
        if (addr->mSelector == kAudioLevelControlPropertyDecibelValue) {
            if (inMax < sizeof(Float32)) return kAudioHardwareBadPropertySizeError;
            *static_cast<Float32*>(outData) = volumeScalar > 0.0f && std::isfinite(volumeScalar)
                ? std::max(-60.0f, 20.0f * std::log10(std::min(1.0f, volumeScalar))) : -60.0f;
            *outSize = sizeof(Float32);
            return kAudioHardwareNoError;
        }
        if (addr->mSelector == kAudioLevelControlPropertyDecibelRange) {
            if (inMax < sizeof(AudioValueRange)) return kAudioHardwareBadPropertySizeError;
            auto* r = static_cast<AudioValueRange*>(outData);
            r->mMinimum = -60.0; r->mMaximum = 0.0;
            *outSize = sizeof(AudioValueRange);
            return kAudioHardwareNoError;
        }
    }
    if (objectId == kObjectID_Mute_Output) {
        if (addr->mSelector == kAudioObjectPropertyBaseClass) return writeU32(kAudioBooleanControlClassID);
        if (addr->mSelector == kAudioObjectPropertyClass) return writeU32(kAudioMuteControlClassID);
        if (addr->mSelector == kAudioObjectPropertyOwner) return writeU32(kObjectID_Device);
        if (addr->mSelector == kAudioControlPropertyScope) return writeU32(kAudioObjectPropertyScopeOutput);
        if (addr->mSelector == kAudioControlPropertyElement) return writeU32(kAudioObjectPropertyElementMain);
        if (addr->mSelector == kAudioBooleanControlPropertyValue) return writeU32(muted ? 1u : 0u);
    }
    return kAudioHardwareUnknownPropertyError;
}

} // namespace haus::hal_driver
