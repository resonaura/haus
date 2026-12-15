/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Retired C11 health frame code: the differential oracle for haus/runtime/health.hpp. The reply
 * is the former firmware/nano/components/diagnostics.h. The request and parse are what
 * nano-main/main.c did inline (memcpy of native integers, on little-endian targets only), so
 * this oracle is valid on little-endian hosts.
 */

#include <string.h>

#include "haus/runtime/health.h"

// ABI 1, four opaque correlation bytes, reset reason and free heap (little endian).
bool haus_health_reply(const uint8_t *request, size_t size, uint8_t reason, uint32_t heap,
                       uint8_t out[HAUS_HEALTH_BYTES]) {
    if (!request || !out || size != HAUS_REQUEST_BYTES || request[0] != HAUS_HEALTH_VERSION) return false;
    memcpy(out, request, HAUS_REQUEST_BYTES);
    out[5] = reason;
    for (unsigned i = 0; i < 4; i++) out[6 + i] = (uint8_t)(heap >> (8 * i));
    return true;
}

// nano-main probe_coprocessor(): the caller made the nonce nonzero (esp_random() | 1).
bool haus_health_request(uint32_t nonce, uint8_t out[HAUS_REQUEST_BYTES]) {
    if (!out || nonce == 0) return false;
    memset(out, 0, HAUS_REQUEST_BYTES);
    out[0] = HAUS_HEALTH_VERSION;
    memcpy(out + 1, &nonce, sizeof(nonce));
    return true;
}

// nano-main health(): checks before the nonce is matched against the outstanding probe.
bool haus_health_parse(const uint8_t *data, size_t len, haus_health_status_t *out) {
    if (!data || !out || len != HAUS_HEALTH_BYTES || data[0] != HAUS_HEALTH_VERSION) return false;
    uint32_t nonce;
    uint32_t heap;
    memcpy(&nonce, data + 1, sizeof(nonce));
    if (!nonce) return false;
    memcpy(&heap, data + 6, sizeof(heap));
    out->nonce = nonce;
    out->reason = data[5];
    out->heap = heap;
    return true;
}
