/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include "health.h"

// ABI 1, four opaque correlation bytes, reset reason and free heap (little endian).
static inline bool haus_health_reply(const uint8_t *request, size_t size, uint8_t reason,
                                     uint32_t heap, uint8_t out[HAUS_HEALTH_BYTES]) {
    if (!request || !out || size != HAUS_REQUEST_BYTES || request[0] != HAUS_HEALTH_VERSION) return false;
    memcpy(out, request, HAUS_REQUEST_BYTES);
    out[5] = reason;
    for (unsigned i = 0; i < 4; i++) out[6 + i] = (uint8_t)(heap >> (8 * i));
    return true;
}
