// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#include "audio/synthetic.hpp"
#include "audio/ticker.hpp"
#undef NDEBUG
#include <cassert>
#include <iostream>
#ifdef __APPLE__
#include <sys/resource.h>
#endif

int main() {
    using namespace std::chrono_literals;
#ifdef __APPLE__
    // As a process in the background, where a plain sleep of 15 ms takes about 100.
    assert(setpriority(PRIO_DARWIN_PROCESS, 0, PRIO_DARWIN_BG) == 0);
#endif
    haus::audio::Ticker ticker(15ms);
    const auto start = std::chrono::steady_clock::now();
    for (int i = 0; i < 40; ++i) ticker.wait();
    const auto elapsed = std::chrono::steady_clock::now() - start;
    std::cout << std::chrono::duration_cast<std::chrono::milliseconds>(elapsed).count() << " ms\n";
    assert(elapsed >= 500ms);
    assert(elapsed < 1500ms);

    // The silent output keeps the pace of a sound card there too, without long gaps.
    std::atomic<uint64_t> frames{0};
    std::atomic<int> late{0};
    auto last = std::chrono::steady_clock::now();
    {
        haus::audio::SyntheticDevice device(44'100, 2, [&](float*, uint32_t count) {
            const auto now = std::chrono::steady_clock::now();
            if (now - last > 50ms) late++;
            last = now;
            frames += count;
        });
        std::this_thread::sleep_for(600ms);
    }
    std::cout << frames << " frames, " << late << " late\n";
    assert(frames >= 44'100 / 2);
    assert(late <= 3);
}
