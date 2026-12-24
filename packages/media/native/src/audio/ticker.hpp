// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once
#include <chrono>
#include <thread>
#ifdef __APPLE__
#include <sys/event.h>
#include <unistd.h>
#endif

namespace haus::audio {

// Wakes at a steady interval. macOS stretches short sleeps of a process in the background to
// about 100 ms, whatever the priority of the thread, and video follows the clock that is
// reported here. Only a timer marked as critical is left alone.
class Ticker {
public:
    explicit Ticker(std::chrono::microseconds interval) : interval_(interval) {
#ifdef __APPLE__
        queue_ = kqueue();
        if (queue_ < 0) return;
        struct kevent64_s timer;
        EV_SET64(&timer, 1, EVFILT_TIMER, EV_ADD | EV_ENABLE,
                 NOTE_CRITICAL | NOTE_LEEWAY | NOTE_USECONDS, interval.count(), 0, 0, 0);
        armed_ = kevent64(queue_, &timer, 1, nullptr, 0, 0, nullptr) == 0;
#endif
    }
    ~Ticker() {
#ifdef __APPLE__
        if (queue_ >= 0) close(queue_);
#endif
    }
    Ticker(const Ticker&) = delete;
    Ticker& operator=(const Ticker&) = delete;

    void wait() {
#ifdef __APPLE__
        struct kevent64_s fired;
        if (armed_ && kevent64(queue_, nullptr, 0, &fired, 1, 0, nullptr) == 1) return;
#endif
        std::this_thread::sleep_for(interval_);
    }

private:
    std::chrono::microseconds interval_;
#ifdef __APPLE__
    int queue_{-1};
    bool armed_{false};
#endif
};

} // namespace haus::audio
