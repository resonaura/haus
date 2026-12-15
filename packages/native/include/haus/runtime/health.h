/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI of the Nano/Mini health frames (haus/runtime/health.hpp), exchanged between the main
 * MCU and its network coprocessor over ESP-Hosted peer data (Phase 78 §5.2 diagnostics).
 *
 * Request (HAUS_REQUEST_BYTES): version, then four correlation bytes. Reply
 * (HAUS_HEALTH_BYTES): the request bytes unchanged, the coprocessor reset reason, then its free
 * internal heap. Integers are little endian. The probe is read-only: it cannot change the radio
 * or authorise anything.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/health.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    uint32_t nonce;  /* The correlation bytes, little endian; never 0. */
    uint8_t reason;  /* esp_reset_reason_t of the coprocessor. */
    uint32_t heap;   /* Free internal heap of the coprocessor, bytes. */
} haus_health_status_t;

/** Request with correlation `nonce`; false for nonce 0 (no probe outstanding) or a null `out`. */
bool haus_health_request(uint32_t nonce, uint8_t out[HAUS_REQUEST_BYTES]);

/** The coprocessor's reply to `request`; false for any other size or version. */
bool haus_health_reply(const uint8_t *request, size_t size, uint8_t reason, uint32_t heap,
                       uint8_t out[HAUS_HEALTH_BYTES]);

/** Decodes a reply; false for any other size or version, a zero nonce or a null argument. */
bool haus_health_parse(const uint8_t *frame, size_t size, haus_health_status_t *out);

#ifdef __cplusplus
}
#endif
