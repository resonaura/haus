/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Entropy platform interface (Phase 78 §6.1): the random bytes keys, nonces and salts come from.
 * `platform/posix` implements it with getentropy(3) on Linux and macOS and on ESP-IDF, whose C
 * library takes it from the chip's RNG (esp_fill_random). That RNG is true random only while a
 * radio runs or the SAR ADC entropy source is on; the Nano images keep one of them running.
 */

#ifndef HAUS_PLATFORM_ENTROPY_H
#define HAUS_PLATFORM_ENTROPY_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/** Fills `out` with `len` random bytes. False on a null buffer or a source failure, with `out`
 * then zeroed: a caller that ignores the result does not use stale secrets. `len` 0 is true. */
bool haus_platform_entropy(uint8_t *out, size_t len);

#ifdef __cplusplus
}
#endif

#endif
