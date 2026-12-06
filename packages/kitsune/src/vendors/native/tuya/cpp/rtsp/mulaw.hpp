/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 only; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-only.
 */

#pragma once

#include <cstdint>

namespace haus {

inline uint8_t linear_to_mulaw(int16_t pcm_val) {
    int16_t mask;
    int16_t seg;

    if (pcm_val == -32768)
        pcm_val = -32767;
    if (pcm_val < 0) {
        pcm_val = -pcm_val;
        mask = 0x7F;
    } else {
        mask = 0xFF;
    }

    if (pcm_val > 32635)
        pcm_val = 32635;
    pcm_val += 0x84;

    if (pcm_val >= 0x4000)
        seg = 7;
    else if (pcm_val >= 0x2000)
        seg = 6;
    else if (pcm_val >= 0x1000)
        seg = 5;
    else if (pcm_val >= 0x0800)
        seg = 4;
    else if (pcm_val >= 0x0400)
        seg = 3;
    else if (pcm_val >= 0x0200)
        seg = 2;
    else if (pcm_val >= 0x0100)
        seg = 1;
    else
        seg = 0;

    const auto uval = static_cast<uint8_t>((seg << 4) | ((pcm_val >> (seg + 3)) & 0x0F));
    return static_cast<uint8_t>(uval ^ mask);
}

}  // namespace haus
