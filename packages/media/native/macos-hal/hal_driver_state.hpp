// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once
#ifdef __APPLE__

#include "hal_properties.hpp"
#include "shm_ring.hpp"
#include <CoreAudio/AudioServerPlugIn.h>
#include <dispatch/dispatch.h>
#include <mach/mach_time.h>
#include <atomic>

namespace haus::hal_driver {

struct DriverState {
    std::atomic<ULONG> ref_count{1};
    AudioServerPlugInHostRef host{nullptr};
    haus::hal::ShmRingMapping shm{};
    haus::hal::SharedAudioRing fallback_ring{};
    LoopbackRing loopback{};
    std::atomic<haus::hal::SharedAudioRing*> ring_ptr{nullptr};
    std::atomic<uint32_t> io_client_count{0};
    std::atomic<uint64_t> anchor_host_time{0};
    std::atomic<uint64_t> timestamp_seed{1};
    std::atomic<Float64> pending_sample_rate{48000.0};
    std::atomic<UInt32> pending_channels{2u};
    std::atomic<double> ticks_per_frame{1.0};
    std::atomic<uint32_t> last_notified_latency_frames{64u};
    std::atomic<bool> watch_active{false};
    dispatch_queue_t watch_queue{nullptr};
    dispatch_source_t latency_watch_timer{nullptr};
    dispatch_group_t watching{nullptr};

    haus::hal::SharedAudioRing* active_ring() noexcept {
        auto* p = ring_ptr.load(std::memory_order_acquire);
        return p ? p : &fallback_ring;
    }
};

inline void notify_host_property(
    DriverState& state,
    AudioObjectID obj,
    AudioObjectPropertySelector sel,
    AudioObjectPropertyScope scope = kAudioObjectPropertyScopeGlobal
) noexcept {
    if (!state.host || !state.host->PropertiesChanged) return;
    AudioObjectPropertyAddress changed{sel, scope, kAudioObjectPropertyElementMain};
    state.host->PropertiesChanged(state.host, obj, 1u, &changed);
}

inline void update_clock_scale(DriverState& state) noexcept {
    mach_timebase_info_data_t tb{};
    mach_timebase_info(&tb);
    const double nanos_per_tick = tb.denom ? (static_cast<double>(tb.numer) / tb.denom) : 1.0;
    const double rate =
        static_cast<double>(state.active_ring()->sample_rate.load(std::memory_order_relaxed));
    const double nanos_per_frame = 1e9 / (rate > 0.0 ? rate : 48000.0);
    state.ticks_per_frame.store(nanos_per_frame / nanos_per_tick, std::memory_order_release);
}

inline void start_latency_watcher(DriverState& state) noexcept {
    state.last_notified_latency_frames.store(
        state.active_ring()->get_reported_latency_frames(), std::memory_order_release);
    state.watch_active.store(true, std::memory_order_release);
    if (state.latency_watch_timer) return;
    if (!state.watch_queue) {
        state.watch_queue = dispatch_queue_create("com.haus.audio.latencywatch", DISPATCH_QUEUE_SERIAL);
    }
    dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, state.watch_queue);
    if (!timer) return;
    dispatch_source_set_timer(
        timer, dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), 100 * NSEC_PER_MSEC, 20 * NSEC_PER_MSEC);
    DriverState* st = &state;
    dispatch_source_set_event_handler(timer, ^{
        if (!st->watch_active.load(std::memory_order_acquire)) return;
        const uint32_t cur = st->active_ring()->get_reported_latency_frames();
        const uint32_t prev = st->last_notified_latency_frames.exchange(cur, std::memory_order_acq_rel);
        if (cur != prev) {
            notify_host_property(*st, kObjectID_Device, kAudioDevicePropertyLatency, kAudioObjectPropertyScopeOutput);
        }
    });
    // The last thing a cancelled timer does. It is a function of the system, because the driver
    // may be unloaded as soon as the group is empty.
    if (!state.watching) state.watching = dispatch_group_create();
    dispatch_group_enter(state.watching);
    dispatch_set_context(timer, state.watching);
    dispatch_source_set_cancel_handler_f(timer, reinterpret_cast<dispatch_function_t>(dispatch_group_leave));
    dispatch_resume(timer);
    state.latency_watch_timer = timer;
}

inline void stop_latency_watcher(DriverState& state) noexcept {
    state.watch_active.store(false, std::memory_order_release);
    if (state.latency_watch_timer) {
        dispatch_source_cancel(state.latency_watch_timer);
        dispatch_group_wait(state.watching, DISPATCH_TIME_FOREVER);
        dispatch_release(state.latency_watch_timer);
        state.latency_watch_timer = nullptr;
    }
}

} // namespace haus::hal_driver

#endif // __APPLE__
