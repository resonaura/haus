/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The retired ESP curve code (ed25519.h) as the retired ESP backend, hap_crypto_esp.c, called it,
 * exposed to the pairing test: its SHA-512 is the retired host backend's (pairing.c).
 */

#include "ed25519.h"

bool ref_esp_x25519(uint8_t out[32], const uint8_t scalar[32], const uint8_t point[32]) {
    return haus_x25519_scalarmult(out, scalar, point);
}

bool ref_esp_x25519_public(uint8_t out[32], const uint8_t scalar[32]) { return haus_x25519_base(out, scalar); }

bool ref_esp_ed25519_public(uint8_t out[32], const uint8_t seed[32]) {
    return haus_ed25519_pk_from_seed(seed, out);
}

bool ref_esp_ed25519_sign(uint8_t sig[64], const uint8_t seed[32], const uint8_t *msg, size_t len) {
    return haus_ed25519_sign_pure(seed, msg, len, sig);
}

bool ref_esp_ed25519_verify(const uint8_t sig[64], const uint8_t key[32], const uint8_t *msg, size_t len) {
    return haus_ed25519_verify_pure(key, msg, len, sig);
}
