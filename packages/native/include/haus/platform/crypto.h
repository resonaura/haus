/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Cryptography platform interface (Phase 78 §6.1): block ciphers the portable core takes from a
 * vetted library instead of implementing them. `platform/mbedtls` implements it for ESP-IDF
 * (mbedTLS, with the hardware AES where the chip has one), `platform/openssl` for POSIX hosts
 * (libcrypto). Hashes and MACs the core proves at compile time stay in haus/crypto/sha256.h.
 */

#ifndef HAUS_PLATFORM_CRYPTO_H
#define HAUS_PLATFORM_CRYPTO_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * AES-128 in ECB mode over whole blocks, without padding: `len` must be a multiple of 16 (0 is
 * allowed). `in` and `out` may be the same buffer. ECB is only for protocols that prescribe it
 * (Tuya LAN). False on bad arguments or a library failure, with `out` then unspecified.
 */
bool haus_platform_aes128_ecb(bool encrypt, const uint8_t key[16], const uint8_t *in, size_t len, uint8_t *out);

#ifdef __cplusplus
}
#endif

#endif
