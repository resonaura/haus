/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* The entropy platform interface over getentropy(3): Linux, macOS and ESP-IDF's C library. */

#include "haus/platform/entropy.h"

#include <cstring>
#include <unistd.h>
#if defined(__APPLE__)
#include <sys/random.h>
#endif

extern "C" bool haus_platform_entropy(uint8_t *out, size_t len) {
    if (len == 0U) return true;
    if (out == nullptr) return false;
    // getentropy(3) serves at most 256 bytes a call.
    for (size_t at = 0; at < len; at += 256U) {
        const size_t take = len - at < 256U ? len - at : 256U;
        if (getentropy(out + at, take) != 0) {
            std::memset(out, 0, len);
            return false;
        }
    }
    return true;
}
