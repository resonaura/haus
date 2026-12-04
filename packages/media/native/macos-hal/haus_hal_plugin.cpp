// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#ifdef __APPLE__

#include "hal_driver_state.hpp"
#include "hal_properties.hpp"
#include "shm_ring.hpp"
#include "broker.hpp"
#include <CoreAudio/AudioServerPlugIn.h>
#include <CoreFoundation/CoreFoundation.h>
#include <mach/mach_time.h>
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <cmath>

namespace {

using namespace haus::hal_driver;

DriverState g_state;
haus::hal::PcmBroker g_broker;

void notify_host_property(AudioObjectID obj, AudioObjectPropertySelector sel, AudioObjectPropertyScope scope = kAudioObjectPropertyScopeGlobal) noexcept {
    haus::hal_driver::notify_host_property(g_state, obj, sel, scope);
}

void update_clock_scale() noexcept {
    haus::hal_driver::update_clock_scale(g_state);
}

HRESULT Haus_QueryInterface(void* driver, REFIID iid, LPVOID* out) {
    if (!out) return kAudioHardwareIllegalOperationError;
    *out = nullptr;
    const CFUUIDBytes bytes = CFUUIDGetUUIDBytes(kAudioServerPlugInDriverInterfaceUUID);
    const CFUUIDBytes iunknown = CFUUIDGetUUIDBytes(IUnknownUUID);
    if (std::memcmp(&iid, &bytes, sizeof(REFIID)) == 0 ||
        std::memcmp(&iid, &iunknown, sizeof(REFIID)) == 0) {
        g_state.ref_count.fetch_add(1, std::memory_order_relaxed);
        *out = driver;
        return S_OK;
    }
    return E_NOINTERFACE;
}

ULONG Haus_AddRef(void*) {
    return g_state.ref_count.fetch_add(1, std::memory_order_relaxed) + 1;
}

ULONG Haus_Release(void*) {
    const auto prev = g_state.ref_count.fetch_sub(1, std::memory_order_acq_rel);
    if (prev == 1u) {
        g_broker.stop();
        haus::hal_driver::stop_latency_watcher(g_state);
        g_state.host = nullptr;
    }
    return prev > 0 ? prev - 1 : 0;
}

OSStatus Haus_Initialize(AudioServerPlugInDriverRef, AudioServerPlugInHostRef inHost) {
    g_state.host = inHost;
    g_state.fallback_ring.initialize_header();
    const char* target = std::getenv("HAUS_AUDIO_SHM_PATH");
    if (!target || !target[0]) {
        target = haus::hal::kDefaultShmName;
    }
    if (g_state.shm.open(target, true) && g_state.shm.ring()) {
        std::atomic_ref<uint32_t>(g_state.shm.ring()->abi_flags).store(haus::hal::kDriverVersion, std::memory_order_release);
        g_state.shm.ring()->producer_pid.store(static_cast<uint32_t>(::getpid()), std::memory_order_relaxed);
        g_state.shm.ring()->producer_uid.store(static_cast<uint32_t>(::geteuid()), std::memory_order_relaxed);
        g_state.ring_ptr.store(g_state.shm.ring(), std::memory_order_release);
    } else {
        g_state.ring_ptr.store(&g_state.fallback_ring, std::memory_order_release);
    }
    auto* active = g_state.active_ring();
    std::atomic_ref<uint32_t>(active->abi_flags).store(haus::hal::kDriverVersion);
    active->producer_pid.store(static_cast<uint32_t>(::getpid()));
    active->producer_uid.store(static_cast<uint32_t>(::geteuid()));
    const char* isolated_broker = std::getenv("HAUS_AUDIO_BROKER_PATH");
    if (isolated_broker || !std::getenv("HAUS_AUDIO_SHM_PATH")) {
        const std::string path = isolated_broker ? isolated_broker :
            "/tmp/haus-audio-" + std::to_string(::geteuid()) + ".sock";
        try { if (!g_broker.start(*active, path)) return kAudioHardwareUnspecifiedError; }
        catch (...) { g_broker.stop(); return kAudioHardwareUnspecifiedError; }
    }
    update_clock_scale();
    haus::hal_driver::start_latency_watcher(g_state);
    return kAudioHardwareNoError;
}

OSStatus Haus_CreateDevice(AudioServerPlugInDriverRef, CFDictionaryRef, const AudioServerPlugInClientInfo*, AudioObjectID* outDevice) {
    if (!outDevice) return kAudioHardwareIllegalOperationError;
    *outDevice = kObjectID_Device;
    return kAudioHardwareNoError;
}

OSStatus Haus_DestroyDevice(AudioServerPlugInDriverRef, AudioObjectID) {
    return kAudioHardwareNoError;
}

OSStatus Haus_AddDeviceClient(AudioServerPlugInDriverRef, AudioObjectID, const AudioServerPlugInClientInfo*) {
    return kAudioHardwareNoError;
}

OSStatus Haus_RemoveDeviceClient(AudioServerPlugInDriverRef, AudioObjectID, const AudioServerPlugInClientInfo*) {
    return kAudioHardwareNoError;
}

OSStatus Haus_PerformDeviceConfigurationChange(AudioServerPlugInDriverRef, AudioObjectID, UInt64 action, void*) {
    auto* ring = g_state.active_ring();
    if (action == kConfigChangeRateAndCh) {
        const Float64 rate = g_state.pending_sample_rate.load(std::memory_order_acquire);
        const UInt32 ch = g_state.pending_channels.load(std::memory_order_acquire);
        ring->sample_rate.store(static_cast<uint32_t>(rate), std::memory_order_relaxed);
        ring->channels.store(ch, std::memory_order_relaxed);
        ring->reset();
        g_state.loopback.reset();
        update_clock_scale();
        g_state.timestamp_seed.fetch_add(1, std::memory_order_release);
        notify_host_property(kObjectID_Device, kAudioDevicePropertyNominalSampleRate);
        notify_host_property(kObjectID_Device, kAudioDevicePropertyPreferredChannelLayout, kAudioObjectPropertyScopeOutput);
        notify_host_property(kObjectID_Stream_Output, kAudioStreamPropertyVirtualFormat);
        notify_host_property(kObjectID_Stream_Output, kAudioStreamPropertyPhysicalFormat);
    }
    return kAudioHardwareNoError;
}

OSStatus Haus_AbortDeviceConfigurationChange(AudioServerPlugInDriverRef, AudioObjectID, UInt64, void*) {
    return kAudioHardwareNoError;
}

Boolean Haus_HasProperty(AudioServerPlugInDriverRef, AudioObjectID objectId, pid_t, const AudioObjectPropertyAddress* addr) {
    return has_property_helper(objectId, addr);
}

OSStatus Haus_IsPropertySettable(AudioServerPlugInDriverRef, AudioObjectID objectId, pid_t, const AudioObjectPropertyAddress* addr, Boolean* outSettable) {
    if (!addr || !outSettable) return kAudioHardwareIllegalOperationError;
    *outSettable =
        (objectId == kObjectID_Device && addr->mSelector == kAudioDevicePropertyNominalSampleRate) ||
        (objectId == kObjectID_Stream_Output &&
         (addr->mSelector == kAudioStreamPropertyVirtualFormat ||
          addr->mSelector == kAudioStreamPropertyPhysicalFormat)) ||
        (objectId == kObjectID_Volume_Output &&
         (addr->mSelector == kAudioLevelControlPropertyScalarValue ||
          addr->mSelector == kAudioLevelControlPropertyDecibelValue)) ||
        (objectId == kObjectID_Mute_Output &&
         addr->mSelector == kAudioBooleanControlPropertyValue);
    return kAudioHardwareNoError;
}

OSStatus Haus_GetPropertyDataSize(AudioServerPlugInDriverRef, AudioObjectID objectId, pid_t, const AudioObjectPropertyAddress* addr, UInt32, const void*, UInt32* outSize) {
    return get_property_data_size_helper(objectId, addr, outSize);
}

OSStatus Haus_GetPropertyData(AudioServerPlugInDriverRef, AudioObjectID objectId, pid_t, const AudioObjectPropertyAddress* addr, UInt32 inQualifierSize, const void* inQualifierData, UInt32 inMax, UInt32* outSize, void* outData) {
    if (!addr || !outSize || !outData) return kAudioHardwareIllegalOperationError;
    auto* ring = g_state.active_ring();
    const auto writeU32 = [&](UInt32 v) -> OSStatus {
        if (inMax < sizeof(UInt32)) return kAudioHardwareBadPropertySizeError;
        *static_cast<UInt32*>(outData) = v;
        *outSize = sizeof(UInt32);
        return kAudioHardwareNoError;
    };
    const auto writeStr = [&](CFStringRef s) -> OSStatus {
        if (inMax < sizeof(CFStringRef)) return kAudioHardwareBadPropertySizeError;
        CFRetain(s);
        *static_cast<CFStringRef*>(outData) = s;
        *outSize = sizeof(CFStringRef);
        return kAudioHardwareNoError;
    };

    if (objectId == kObjectID_PlugIn) {
        if (addr->mSelector == kAudioObjectPropertyBaseClass) return writeU32(kAudioObjectClassID);
        if (addr->mSelector == kAudioObjectPropertyClass) return writeU32(kAudioPlugInClassID);
        if (addr->mSelector == kAudioObjectPropertyOwner) return writeU32(kAudioObjectUnknown);
        if (addr->mSelector == kAudioObjectPropertyManufacturer) return writeStr(CFSTR("Haus"));
        if (addr->mSelector == kAudioPlugInPropertyResourceBundle) return writeStr(CFSTR(""));
        if (addr->mSelector == kAudioPlugInPropertyDeviceList ||
            addr->mSelector == kAudioObjectPropertyOwnedObjects) {
            return writeU32(kObjectID_Device);
        }
        if (addr->mSelector == kAudioPlugInPropertyTranslateUIDToDevice) {
            if (inQualifierSize == sizeof(CFStringRef) && inQualifierData) {
                auto uid = *static_cast<const CFStringRef*>(inQualifierData);
                if (uid && CFStringCompare(uid, CFSTR("com.haus.audio.device.default"), 0) == kCFCompareEqualTo) {
                    return writeU32(kObjectID_Device);
                }
            }
            return writeU32(kAudioObjectUnknown);
        }
    }

    if (objectId == kObjectID_Device) {
        switch (addr->mSelector) {
            case kAudioObjectPropertyBaseClass: return writeU32(kAudioObjectClassID);
            case kAudioObjectPropertyClass: return writeU32(kAudioDeviceClassID);
            case kAudioObjectPropertyOwner: return writeU32(kObjectID_PlugIn);
            case kAudioObjectPropertyName: return writeStr(CFSTR("Haus Audio"));
            case kAudioObjectPropertyManufacturer: return writeStr(CFSTR("Haus"));
            case kAudioDevicePropertyDeviceUID: return writeStr(CFSTR("com.haus.audio.device.default"));
            case kAudioDevicePropertyModelUID: return writeStr(CFSTR("com.haus.audio.model.virtual"));
            case kAudioDevicePropertyTransportType: return writeU32(kAudioDeviceTransportTypeVirtual);
            case kAudioDevicePropertyRelatedDevices: return writeU32(kObjectID_Device);
            case kAudioDevicePropertyIsHidden: return writeU32(0u);
            case kAudioDevicePropertyDeviceCanBeDefaultDevice:
            case kAudioDevicePropertyDeviceCanBeDefaultSystemDevice:
                return writeU32(addr->mScope == kAudioObjectPropertyScopeOutput ? 1u : 0u);
            case kAudioDevicePropertyDeviceIsAlive: return writeU32(1u);
            case kAudioDevicePropertyDeviceIsRunning: return writeU32(ring->io_running.load() ? 1u : 0u);
            case kAudioDevicePropertyLatency: return writeU32(ring->get_reported_latency_frames());
            case kAudioDevicePropertySafetyOffset: return writeU32(64u);
            case kAudioDevicePropertyZeroTimeStampPeriod: return writeU32(kZeroTimestampPeriodFrames);
            case kAudioDevicePropertyClockDomain: return writeU32(0x48415553u);
            case kAudioDevicePropertyNominalSampleRate:
                if (inMax < sizeof(Float64)) return kAudioHardwareBadPropertySizeError;
                *static_cast<Float64*>(outData) = static_cast<Float64>(ring->sample_rate.load());
                *outSize = sizeof(Float64);
                return kAudioHardwareNoError;
            case kAudioDevicePropertyAvailableNominalSampleRates: {
                constexpr size_t n = sizeof(kSupportedRates) / sizeof(kSupportedRates[0]);
                if (inMax < sizeof(AudioValueRange) * n) return kAudioHardwareBadPropertySizeError;
                auto* ranges = static_cast<AudioValueRange*>(outData);
                for (size_t i = 0; i < n; ++i) { ranges[i] = {kSupportedRates[i], kSupportedRates[i]}; }
                *outSize = static_cast<UInt32>(sizeof(AudioValueRange) * n);
                return kAudioHardwareNoError;
            }
            case kAudioDevicePropertyStreams: {
                if (addr->mScope == kAudioObjectPropertyScopeOutput) return writeU32(kObjectID_Stream_Output);
                if (addr->mScope == kAudioObjectPropertyScopeInput) return writeU32(kObjectID_Stream_Input);
                if (addr->mScope == kAudioObjectPropertyScopeGlobal) {
                    if (inMax < sizeof(AudioObjectID) * 2) return kAudioHardwareBadPropertySizeError;
                    auto* ids = static_cast<AudioObjectID*>(outData);
                    ids[0] = kObjectID_Stream_Output; ids[1] = kObjectID_Stream_Input;
                    *outSize = sizeof(AudioObjectID) * 2;
                    return kAudioHardwareNoError;
                }
                *outSize = 0; return kAudioHardwareNoError;
            }
            case kAudioObjectPropertyOwnedObjects: {
                AudioObjectID list[4]{kObjectID_Stream_Output, kObjectID_Stream_Input, kObjectID_Volume_Output, kObjectID_Mute_Output};
                UInt32 count = 4;
                if (addr->mScope == kAudioObjectPropertyScopeInput) { list[0] = kObjectID_Stream_Input; count = 1; }
                else if (addr->mScope == kAudioObjectPropertyScopeOutput) { list[1] = kObjectID_Volume_Output; list[2] = kObjectID_Mute_Output; count = 3; }
                const UInt32 bytes = count * sizeof(AudioObjectID);
                if (inMax < bytes) return kAudioHardwareBadPropertySizeError;
                std::memcpy(outData, list, bytes);
                *outSize = bytes;
                return kAudioHardwareNoError;
            }
            case kAudioDevicePropertyPreferredChannelsForStereo: {
                if (inMax < sizeof(UInt32) * 2) return kAudioHardwareBadPropertySizeError;
                auto* chs = static_cast<UInt32*>(outData);
                chs[0] = 1u; chs[1] = 2u;
                *outSize = sizeof(UInt32) * 2;
                return kAudioHardwareNoError;
            }
            case kAudioDevicePropertyPreferredChannelLayout: {
                if (inMax < sizeof(AudioChannelLayout)) return kAudioHardwareBadPropertySizeError;
                auto* layout = static_cast<AudioChannelLayout*>(outData);
                std::memset(layout, 0, sizeof(AudioChannelLayout));
                layout->mChannelLayoutTag = layout_tag_for_channels(ring->channels.load());
                *outSize = sizeof(AudioChannelLayout);
                return kAudioHardwareNoError;
            }
            case kAudioObjectPropertyControlList: {
                if (addr->mScope == kAudioObjectPropertyScopeInput) { *outSize = 0; return kAudioHardwareNoError; }
                if (inMax < sizeof(AudioObjectID) * 2) return kAudioHardwareBadPropertySizeError;
                auto* ids = static_cast<AudioObjectID*>(outData);
                ids[0] = kObjectID_Volume_Output; ids[1] = kObjectID_Mute_Output;
                *outSize = sizeof(AudioObjectID) * 2;
                return kAudioHardwareNoError;
            }
            default: return kAudioHardwareUnknownPropertyError;
        }
    }

    if (objectId == kObjectID_Stream_Output || objectId == kObjectID_Stream_Input) {
        return get_stream_property_data_helper(
            objectId,
            addr,
            ring->channels.load(std::memory_order_relaxed),
            static_cast<Float64>(ring->sample_rate.load(std::memory_order_relaxed)),
            inMax,
            outSize,
            outData
        );
    }

    if (objectId == kObjectID_Volume_Output || objectId == kObjectID_Mute_Output) {
        return get_control_property_data_helper(
            objectId, addr, ring->volume_scalar.load(), ring->muted.load(), inMax, outSize, outData);
    }

    return kAudioHardwareUnknownPropertyError;
}

OSStatus Haus_SetPropertyData(AudioServerPlugInDriverRef, AudioObjectID objectId, pid_t, const AudioObjectPropertyAddress* addr, UInt32, const void*, UInt32 inSize, const void* inData) {
    if (!addr || !inData) return kAudioHardwareIllegalOperationError;
    auto* ring = g_state.active_ring();
    if (objectId == kObjectID_Device && addr->mSelector == kAudioDevicePropertyNominalSampleRate && inSize >= sizeof(Float64)) {
        const Float64 requested = *static_cast<const Float64*>(inData);
        for (Float64 valid : kSupportedRates) {
            if (valid == requested) {
                g_state.pending_sample_rate.store(requested, std::memory_order_release);
                g_state.pending_channels.store(ring->channels.load(std::memory_order_relaxed), std::memory_order_release);
                if (g_state.host) {
                    g_state.host->RequestDeviceConfigurationChange(
                        g_state.host, kObjectID_Device, kConfigChangeRateAndCh, nullptr);
                }
                return kAudioHardwareNoError;
            }
        }
        return kAudioHardwareUnsupportedOperationError;
    }
    if (objectId == kObjectID_Stream_Output &&
        (addr->mSelector == kAudioStreamPropertyVirtualFormat ||
         addr->mSelector == kAudioStreamPropertyPhysicalFormat) &&
        inSize >= sizeof(AudioStreamBasicDescription)) {
        const auto* fmt = static_cast<const AudioStreamBasicDescription*>(inData);
        bool rate_ok = false;
        for (Float64 r : kSupportedRates) if (r == fmt->mSampleRate) rate_ok = true;
        bool ch_ok = false;
        for (UInt32 ch : kSupportedChannels) if (ch == fmt->mChannelsPerFrame) ch_ok = true;
        if (!rate_ok || !ch_ok || fmt->mFormatID != kAudioFormatLinearPCM) {
            return kAudioHardwareUnsupportedOperationError;
        }
        g_state.pending_sample_rate.store(fmt->mSampleRate, std::memory_order_release);
        g_state.pending_channels.store(fmt->mChannelsPerFrame, std::memory_order_release);
        if (g_state.host) {
            g_state.host->RequestDeviceConfigurationChange(
                g_state.host, kObjectID_Device, kConfigChangeRateAndCh, nullptr);
        }
        return kAudioHardwareNoError;
    }
    if (objectId == kObjectID_Volume_Output && addr->mSelector == kAudioLevelControlPropertyScalarValue && inSize >= sizeof(Float32)) {
        const Float32 scalar = *static_cast<const Float32*>(inData);
        if (!std::isfinite(scalar) || scalar < 0.0f || scalar > 1.0f) return kAudioHardwareIllegalOperationError;
        ring->volume_scalar.store(scalar, std::memory_order_relaxed);
        notify_host_property(kObjectID_Volume_Output, kAudioLevelControlPropertyScalarValue, kAudioObjectPropertyScopeOutput);
        notify_host_property(kObjectID_Volume_Output, kAudioLevelControlPropertyDecibelValue, kAudioObjectPropertyScopeOutput);
        return kAudioHardwareNoError;
    }
    if (objectId == kObjectID_Volume_Output && addr->mSelector == kAudioLevelControlPropertyDecibelValue && inSize >= sizeof(Float32)) {
        const Float32 db = *static_cast<const Float32*>(inData);
        if (!std::isfinite(db) || db < -60.0f || db > 0.0f) return kAudioHardwareIllegalOperationError;
        ring->volume_scalar.store(std::pow(10.0f, db / 20.0f), std::memory_order_relaxed);
        notify_host_property(kObjectID_Volume_Output, kAudioLevelControlPropertyScalarValue, kAudioObjectPropertyScopeOutput);
        notify_host_property(kObjectID_Volume_Output, kAudioLevelControlPropertyDecibelValue, kAudioObjectPropertyScopeOutput);
        return kAudioHardwareNoError;
    }
    if (objectId == kObjectID_Mute_Output && addr->mSelector == kAudioBooleanControlPropertyValue && inSize >= sizeof(UInt32)) {
        ring->muted.store(*static_cast<const UInt32*>(inData) != 0u, std::memory_order_relaxed);
        notify_host_property(kObjectID_Mute_Output, kAudioBooleanControlPropertyValue, kAudioObjectPropertyScopeOutput);
        return kAudioHardwareNoError;
    }
    return kAudioHardwareUnsupportedOperationError;
}

OSStatus Haus_StartIO(AudioServerPlugInDriverRef, AudioObjectID, UInt32) {
    auto* ring = g_state.active_ring();
    if (g_state.io_client_count.fetch_add(1u, std::memory_order_acq_rel) == 0u) {
        g_state.anchor_host_time.store(mach_absolute_time(), std::memory_order_release);
        ring->reset();
        g_state.loopback.reset();
        ring->io_running.store(true, std::memory_order_release);
        notify_host_property(kObjectID_Device, kAudioDevicePropertyDeviceIsRunning);
    }
    return kAudioHardwareNoError;
}

OSStatus Haus_StopIO(AudioServerPlugInDriverRef, AudioObjectID, UInt32) {
    uint32_t prev = g_state.io_client_count.load(std::memory_order_acquire);
    while (prev > 0u && !g_state.io_client_count.compare_exchange_weak(prev, prev - 1u, std::memory_order_acq_rel)) {}
    if (prev == 1u) {
        g_state.active_ring()->io_running.store(false, std::memory_order_release);
        notify_host_property(kObjectID_Device, kAudioDevicePropertyDeviceIsRunning);
    }
    return kAudioHardwareNoError;
}

OSStatus Haus_GetZeroTimeStamp(AudioServerPlugInDriverRef, AudioObjectID, UInt32, Float64* outSampleTime, UInt64* outHostTime, UInt64* outSeed) {
    if (!outSampleTime || !outHostTime || !outSeed) return kAudioHardwareIllegalOperationError;
    const uint64_t now = mach_absolute_time();
    const uint64_t anchor = g_state.anchor_host_time.load(std::memory_order_acquire);
    const uint64_t elapsed = now >= anchor ? (now - anchor) : 0u;
    const double ticksPerPeriod = g_state.ticks_per_frame.load(std::memory_order_acquire) * kZeroTimestampPeriodFrames;
    const uint64_t periods = ticksPerPeriod > 1.0 ? static_cast<uint64_t>(elapsed / ticksPerPeriod) : 0u;
    *outSampleTime = static_cast<Float64>(periods * kZeroTimestampPeriodFrames);
    *outHostTime = anchor + static_cast<uint64_t>(periods * ticksPerPeriod);
    *outSeed = g_state.timestamp_seed.load(std::memory_order_acquire);
    return kAudioHardwareNoError;
}

OSStatus Haus_WillDoIOOperation(AudioServerPlugInDriverRef, AudioObjectID, UInt32, UInt32 opId, Boolean* outWillDo, Boolean* outInPlace) {
    if (!outWillDo || !outInPlace) return kAudioHardwareIllegalOperationError;
    *outWillDo = (opId == kAudioServerPlugInIOOperationWriteMix || opId == kAudioServerPlugInIOOperationReadInput);
    *outInPlace = true;
    return kAudioHardwareNoError;
}

OSStatus Haus_BeginIOOperation(AudioServerPlugInDriverRef, AudioObjectID, UInt32, UInt32, UInt32, const AudioServerPlugInIOCycleInfo*) {
    return kAudioHardwareNoError;
}

OSStatus Haus_DoIOOperation(AudioServerPlugInDriverRef, AudioObjectID, AudioObjectID, UInt32, UInt32 opId, UInt32 frameSize, const AudioServerPlugInIOCycleInfo* cycle, void* ioMainBuffer, void*) {
    if (!ioMainBuffer) return kAudioHardwareNoError;
    auto* ring = g_state.active_ring();
    const uint32_t ch = ring->channels.load(std::memory_order_relaxed);
    if (opId == kAudioServerPlugInIOOperationWriteMix) {
        const auto* src = static_cast<const float*>(ioMainBuffer);
        const float vol = ring->muted.load(std::memory_order_relaxed) ? 0.0f : ring->volume_scalar.load(std::memory_order_relaxed);
        g_state.loopback.write(src, frameSize, ch, vol);
        ring->write_interleaved(src, frameSize, ch);
        if (cycle) ring->last_host_time.store(cycle->mOutputTime.mHostTime, std::memory_order_relaxed);
    } else if (opId == kAudioServerPlugInIOOperationReadInput) {
        g_state.loopback.read(static_cast<float*>(ioMainBuffer), frameSize, ch);
    }
    return kAudioHardwareNoError;
}

OSStatus Haus_EndIOOperation(AudioServerPlugInDriverRef, AudioObjectID, UInt32, UInt32, UInt32, const AudioServerPlugInIOCycleInfo*) {
    return kAudioHardwareNoError;
}

AudioServerPlugInDriverInterface g_interface = {
    nullptr,
    Haus_QueryInterface,
    Haus_AddRef,
    Haus_Release,
    Haus_Initialize,
    Haus_CreateDevice,
    Haus_DestroyDevice,
    Haus_AddDeviceClient,
    Haus_RemoveDeviceClient,
    Haus_PerformDeviceConfigurationChange,
    Haus_AbortDeviceConfigurationChange,
    Haus_HasProperty,
    Haus_IsPropertySettable,
    Haus_GetPropertyDataSize,
    Haus_GetPropertyData,
    Haus_SetPropertyData,
    Haus_StartIO,
    Haus_StopIO,
    Haus_GetZeroTimeStamp,
    Haus_WillDoIOOperation,
    Haus_BeginIOOperation,
    Haus_DoIOOperation,
    Haus_EndIOOperation,
};

AudioServerPlugInDriverInterface* g_interface_ptr = &g_interface;

} // namespace

extern "C" __attribute__((visibility("default"))) void* HausAudioPlugIn_Create(CFAllocatorRef, CFUUIDRef requestedTypeUUID) {
    if (CFEqual(requestedTypeUUID, kAudioServerPlugInTypeUUID)) {
        return &g_interface_ptr;
    }
    return nullptr;
}

#endif // __APPLE__
