// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
// Isolated real HAL output-callback source. Does not open an OS audio device.
#include "../macos-hal/shm_ring.hpp"
#include <CoreAudio/AudioServerPlugIn.h>
#include <CoreFoundation/CoreFoundation.h>
#include <mach/mach_time.h>
#include <dlfcn.h>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <iostream>
#include <thread>

namespace {
OSStatus changed(AudioServerPlugInHostRef, AudioObjectID, UInt32, const AudioObjectPropertyAddress*) { return noErr; }
OSStatus copy(AudioServerPlugInHostRef, CFStringRef, CFPropertyListRef*) { return kAudioHardwareUnsupportedOperationError; }
OSStatus store(AudioServerPlugInHostRef, CFStringRef, CFPropertyListRef) { return kAudioHardwareUnsupportedOperationError; }
OSStatus remove(AudioServerPlugInHostRef, CFStringRef) { return kAudioHardwareUnsupportedOperationError; }
OSStatus configure(AudioServerPlugInHostRef, AudioObjectID, UInt64, void*) { return noErr; }
}

int main(int argc, char** argv) {
    if (argc != 4) return 2;
    ::setenv("HAUS_AUDIO_SHM_PATH", argv[2], 1);
    const uint64_t frames = std::strtoull(argv[3], nullptr, 10);
    if (frames == 0 || frames % 480 != 0) return 2;
    void* library = ::dlopen(argv[1], RTLD_NOW | RTLD_LOCAL);
    if (!library) return 3;
    using Create = void* (*)(CFAllocatorRef, CFUUIDRef);
    auto create = reinterpret_cast<Create>(::dlsym(library, "HausAudioPlugIn_Create"));
    if (!create) return 4;
    auto driver = static_cast<AudioServerPlugInDriverInterface**>(create(nullptr, kAudioServerPlugInTypeUUID));
    AudioServerPlugInHostInterface host{changed, copy, store, remove, configure};
    if (!driver || (*driver)->Initialize(driver, &host) != noErr || (*driver)->StartIO(driver, 2u, 1u) != noErr) return 5;
    haus::hal::ShmRingMapping mapping;
    if (!mapping.open(argv[2], false)) return 6;
    auto* ring = mapping.ring();
    for (int i = 0; i < 2500 && !ring->consumer_connected.load(std::memory_order_acquire); ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    if (!ring->consumer_connected.load(std::memory_order_acquire)) return 7;
    std::this_thread::sleep_for(std::chrono::milliseconds(30));
    std::array<float, 480 * 2> pcm{};
    const auto start = std::chrono::steady_clock::now();
    uint64_t max_callback_us = 0;
    for (uint64_t first = 0; first < frames; first += 480) {
        for (uint64_t f = 0; f < 480; ++f) {
            pcm[f * 2] = 0.25f * std::sin(2.0 * 3.141592653589793 * 440.0 * static_cast<double>(first + f) / 48000.0);
            pcm[f * 2 + 1] = static_cast<float>((first + f) % 4096) / 8192.0f;
        }
        AudioServerPlugInIOCycleInfo cycle{};
        cycle.mOutputTime.mHostTime = mach_absolute_time();
        cycle.mOutputTime.mSampleTime = static_cast<double>(first);
        const auto before = std::chrono::steady_clock::now();
        if ((*driver)->DoIOOperation(driver, 2u, 3u, 1u, kAudioServerPlugInIOOperationWriteMix,
            480u, &cycle, pcm.data(), nullptr) != noErr) return 8;
        const auto elapsed = std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - before).count();
        max_callback_us = std::max(max_callback_us, static_cast<uint64_t>(elapsed));
        std::this_thread::sleep_until(start + std::chrono::microseconds((first + 480) * 1000000 / 48000));
    }
    for (int i = 0; i < 1000 && ring->read_frame.load() < ring->write_frame.load(); ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    std::cout << "{\"producedFrames\":" << frames << ",\"writtenFrames\":" << ring->write_frame.load()
              << ",\"consumedFrames\":" << ring->read_frame.load() << ",\"overruns\":" << ring->overruns.load()
              << ",\"maxCallbackUs\":" << max_callback_us << ",\"elapsedMs\":"
              << std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start).count() << "}\n";
    (*driver)->StopIO(driver, 2u, 1u);
    (*driver)->Release(driver);
    ::dlclose(library);
    return 0;
}
