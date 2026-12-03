// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#include "../macos-hal/shm_ring.hpp"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <limits>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>
#include <vector>
#ifdef __APPLE__
#include <CoreAudio/AudioServerPlugIn.h>
#include <dlfcn.h>
#endif

#define HAUS_CHECK(cond)                                                               \
    do {                                                                               \
        if (!(cond)) {                                                                 \
            std::cerr << "HAL_RING_FAIL at line " << __LINE__ << ": " << #cond << "\n"; \
            return 1;                                                                  \
        }                                                                              \
    } while (0)

#ifdef __APPLE__
namespace {
std::atomic<uint32_t> g_notified_count{0};
std::atomic<uint32_t> g_last_notified_selector{0};

OSStatus MockHost_PropertiesChanged(
    AudioServerPlugInHostRef,
    AudioObjectID,
    UInt32 inNumberAddresses,
    const AudioObjectPropertyAddress* inAddresses
) {
    for (UInt32 i = 0; i < inNumberAddresses; ++i) {
        if (inAddresses[i].mSelector == kAudioDevicePropertyLatency) {
            g_last_notified_selector.store(inAddresses[i].mSelector, std::memory_order_release);
            g_notified_count.fetch_add(1u, std::memory_order_acq_rel);
        }
    }
    return kAudioHardwareNoError;
}

OSStatus MockHost_CopyFromStorage(AudioServerPlugInHostRef, CFStringRef, CFPropertyListRef*) {
    return kAudioHardwareUnsupportedOperationError;
}
OSStatus MockHost_WriteToStorage(AudioServerPlugInHostRef, CFStringRef, CFPropertyListRef) {
    return kAudioHardwareUnsupportedOperationError;
}
OSStatus MockHost_DeleteFromStorage(AudioServerPlugInHostRef, CFStringRef) {
    return kAudioHardwareUnsupportedOperationError;
}
OSStatus MockHost_RequestDeviceConfigurationChange(
    AudioServerPlugInHostRef, AudioObjectID, UInt64, void*
) {
    return kAudioHardwareNoError;
}
} // namespace
#endif

int main(int argc, char** argv) {
    // 1. Multichannel 5.1 ring read/write & mute silence verification
    haus::hal::SharedAudioRing ring{};
    HAUS_CHECK(ring.valid_abi());
    ring.channels.store(6u);
    ring.volume_scalar.store(0.5f);

    std::vector<float> input(128 * 6);
    for (size_t i = 0; i < input.size(); ++i) {
        input[i] = static_cast<float>((i % 6) + 1) * 0.1f;
    }

    HAUS_CHECK(ring.write_interleaved(input.data(), 128u, 6u) == 128u);
    std::vector<float> output(128 * 6, 0.0f);
    HAUS_CHECK(ring.read_interleaved(output.data(), 128u, 6u) == 128u);
    for (size_t i = 0; i < output.size(); ++i) {
        HAUS_CHECK(std::abs(output[i] - input[i] * 0.5f) < 1e-6f);
    }

    ring.muted.store(true);
    ring.write_interleaved(input.data(), 32u, 6u);
    std::vector<float> muted_out(32 * 6, 1.0f);
    ring.read_interleaved(muted_out.data(), 32u, 6u);
    for (float s : muted_out) HAUS_CHECK(s == 0.0f);

    // 2. Single-authoritative-consumer atomic CAS arbitration + dead-PID crash recovery
    const uint32_t self_pid = static_cast<uint32_t>(::getpid());
    const uint32_t self_uid = static_cast<uint32_t>(::geteuid());
    HAUS_CHECK(ring.try_claim_consumer(self_pid, self_uid));
    HAUS_CHECK(!ring.try_claim_consumer(self_pid + 9999u, self_uid)); // competing client rejected
    ring.release_consumer(self_pid);

    // Non-finite controls/PCM must never escape to a destination.
    ring.reset();
    ring.muted.store(false);
    ring.volume_scalar.store(std::numeric_limits<float>::quiet_NaN());
    HAUS_CHECK(ring.write_interleaved(input.data(), 128u, 6u) == 128u);
    HAUS_CHECK(ring.read_interleaved(output.data(), 128u, 6u) == 128u);
    for (float s : output) HAUS_CHECK(s == 0.0f);

    // Simulate dead crashed consumer PID -> recovery succeeds
    ring.consumer_pid.store(999998u, std::memory_order_release);
    HAUS_CHECK(ring.try_claim_consumer(self_pid, self_uid));
    ring.release_consumer(self_pid);

    // 3. Symlink & world-writable precreation attack rejection
    namespace fs = std::filesystem;
    const auto base = fs::temp_directory_path() / ("haus-hal-sec-" + std::to_string(self_pid));
    fs::create_directories(base);

    const auto real_target = base / "real.shm";
    const auto link_path = base / "symlink.shm";
    {
        std::ofstream f(real_target, std::ios::binary);
        f << "seed";
    }
    fs::create_symlink(real_target, link_path);

    haus::hal::ShmRingMapping sym_map;
    HAUS_CHECK(!sym_map.open(link_path.c_str(), true)); // MUST reject symlink via O_NOFOLLOW!

    const auto world_path = base / "world.shm";
    {
        std::ofstream f(world_path, std::ios::binary);
        std::vector<char> zeros(sizeof(haus::hal::SharedAudioRing), 0);
        f.write(zeros.data(), static_cast<std::streamsize>(zeros.size()));
    }
    ::chmod(world_path.c_str(), 0666);
    haus::hal::ShmRingMapping world_map;
    HAUS_CHECK(!world_map.open(world_path.c_str(), false)); // MUST reject world-readable/writable precreation!

    // Valid private 0600 file succeeds and verifies reported_route_latency_frames
    const auto safe_path = base / "safe.shm";
    haus::hal::ShmRingMapping safe_map;
    HAUS_CHECK(safe_map.open(safe_path.c_str(), true));
    HAUS_CHECK(safe_map.ring() != nullptr && safe_map.ring()->valid_abi());
    HAUS_CHECK(safe_map.ring()->get_reported_latency_frames() == 64u);
    safe_map.ring()->set_reported_latency_frames(9600u);
    HAUS_CHECK(safe_map.ring()->get_reported_latency_frames() == 9600u);
    safe_map.close();
    // Attaching a producer must not erase an incompatible or truncated mapping.
    const auto incompatible_path = base / "incompatible.shm";
    { std::ofstream f(incompatible_path); f << "old"; }
    ::chmod(incompatible_path.c_str(), 0600);
    haus::hal::ShmRingMapping incompatible_map;
    HAUS_CHECK(!incompatible_map.open(incompatible_path.c_str(), true));
    HAUS_CHECK(fs::file_size(incompatible_path) == 3u);

#ifdef __APPLE__
    // 4. Isolated macOS AudioServerPlugIn runtime-to-driver latency reporting & PropertiesChanged proof
    //    Loads the freshly built .cache HausAudio.driver bundle without touching /Library/Audio/Plug-Ins/HAL!
    if (argc >= 2 && argv[1] && argv[1][0] != '\0') {
        const auto driver_shm = base / "driver-latency.shm";
        ::setenv("HAUS_AUDIO_SHM_PATH", driver_shm.c_str(), 1);
        void* handle = ::dlopen(argv[1], RTLD_NOW | RTLD_LOCAL);
        HAUS_CHECK(handle != nullptr);
        using CreateFn = void* (*)(CFAllocatorRef, CFUUIDRef);
        auto create_fn = reinterpret_cast<CreateFn>(::dlsym(handle, "HausAudioPlugIn_Create"));
        HAUS_CHECK(create_fn != nullptr);
        auto** driver = static_cast<AudioServerPlugInDriverInterface**>(
            create_fn(nullptr, kAudioServerPlugInTypeUUID));
        HAUS_CHECK(driver != nullptr && *driver != nullptr);

        static AudioServerPlugInHostInterface mock_host{
            MockHost_PropertiesChanged,
            MockHost_CopyFromStorage,
            MockHost_WriteToStorage,
            MockHost_DeleteFromStorage,
            MockHost_RequestDeviceConfigurationChange,
        };
        if ((*driver)->Initialize(driver, &mock_host) != kAudioHardwareNoError) return 10;

        // Read initial device latency property (64 frames)
        AudioObjectPropertyAddress lat_addr{
            kAudioDevicePropertyLatency, kAudioObjectPropertyScopeOutput, kAudioObjectPropertyElementMain};
        UInt32 out_val = 0u, out_size = 0u;
        if ((*driver)->GetPropertyData(driver, 2u, 0u, &lat_addr, 0u, nullptr, sizeof(out_val), &out_size, &out_val) != kAudioHardwareNoError) return 11;
        if (out_val != 64u) return 12;

        // Update reported downstream route latency in SHM (9600 frames = 200 ms @ 48 kHz)
        haus::hal::ShmRingMapping client_map;
        if (!client_map.open(driver_shm.c_str(), false)) return 13;
        HAUS_CHECK((*driver)->StartIO(driver, 2u, 1u) == kAudioHardwareNoError);
        AudioObjectPropertyAddress db_addr{
            kAudioLevelControlPropertyDecibelValue, kAudioObjectPropertyScopeOutput, kAudioObjectPropertyElementMain};
        AudioObjectPropertyAddress mute_addr{
            kAudioBooleanControlPropertyValue, kAudioObjectPropertyScopeOutput, kAudioObjectPropertyElementMain};
        float reference[4]{0.5f, -0.5f, 0.5f, -0.5f};
        AudioServerPlugInIOCycleInfo cycle{};
        float rendered[4]{};
        for (float db : {0.0f, -6.0f, -20.0f, -37.5f}) {
            HAUS_CHECK((*driver)->SetPropertyData(driver, 4u, self_pid, &db_addr, 0u, nullptr,
                sizeof(db), &db) == kAudioHardwareNoError);
            float reported_db = 99.0f;
            HAUS_CHECK((*driver)->GetPropertyData(driver, 4u, self_pid, &db_addr, 0u, nullptr,
                sizeof(reported_db), &out_size, &reported_db) == kAudioHardwareNoError);
            HAUS_CHECK(std::abs(reported_db - db) < 0.001f);
            // Invoke the real output callback; never open the virtual input or any audio device.
            HAUS_CHECK((*driver)->DoIOOperation(driver, 2u, 3u, 1u, kAudioServerPlugInIOOperationWriteMix,
                2u, &cycle, reference, nullptr) == kAudioHardwareNoError);
            HAUS_CHECK(client_map.ring()->read_interleaved(rendered, 2u, 2u) == 2u);
            const float ratio = std::pow(10.0f, db / 20.0f);
            for (unsigned i = 0; i < 4; ++i) HAUS_CHECK(std::abs(rendered[i] - reference[i] * ratio) < 1e-6f);
            std::cout << "driver_gain_db=" << db << " amplitude_ratio=" << rendered[0] / reference[0] << "\n";
        }
        const float invalid = std::numeric_limits<float>::quiet_NaN();
        HAUS_CHECK((*driver)->SetPropertyData(driver, 4u, self_pid, &db_addr, 0u, nullptr,
            sizeof(invalid), &invalid) != kAudioHardwareNoError);
        const UInt32 mute = 1u;
        HAUS_CHECK((*driver)->SetPropertyData(driver, 5u, self_pid, &mute_addr, 0u, nullptr,
            sizeof(mute), &mute) == kAudioHardwareNoError);
        HAUS_CHECK((*driver)->DoIOOperation(driver, 2u, 3u, 1u, kAudioServerPlugInIOOperationWriteMix,
            2u, &cycle, reference, nullptr) == kAudioHardwareNoError);
        HAUS_CHECK(client_map.ring()->read_interleaved(rendered, 2u, 2u) == 2u);
        for (float s : rendered) HAUS_CHECK(s == 0.0f);
        HAUS_CHECK((*driver)->StopIO(driver, 2u, 1u) == kAudioHardwareNoError);
        client_map.ring()->set_reported_latency_frames(9600u);

        // Wait up to 800 ms for non-RT dispatch watcher to fire CoreAudio PropertiesChanged
        for (int i = 0; i < 40 && g_notified_count.load(std::memory_order_acquire) == 0u; ++i) {
            std::this_thread::sleep_for(std::chrono::milliseconds(20));
        }
        if (g_notified_count.load(std::memory_order_acquire) < 1u) return 14;
        if (g_last_notified_selector.load(std::memory_order_acquire) != kAudioDevicePropertyLatency) return 15;
        if ((*driver)->GetPropertyData(driver, 2u, 0u, &lat_addr, 0u, nullptr, sizeof(out_val), &out_size, &out_val) != kAudioHardwareNoError) return 16;
        if (out_val != 9600u) return 17;
        std::cout << "macos_hal_latency_notify_verified=9600_frames notifications="
                  << g_notified_count.load() << "\n";
        (*driver)->Release(driver);
        client_map.close();
        ::dlclose(handle);
    }
#else
    (void)argc;
    (void)argv;
#endif

    fs::remove_all(base);
    return 0;
}
