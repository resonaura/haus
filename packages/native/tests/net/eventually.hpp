/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

#include <chrono>
#include <thread>

/** Asks for up to a second for what another thread is still sending; the first answer that is not zero. */
template <typename Ask> auto eventually(Ask ask) {
    auto answer = ask();
    for (int tries = 0; !answer && tries < 200; ++tries) {
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
        answer = ask();
    }
    return answer;
}
