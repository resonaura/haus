/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// Cryptographic primitives for HomeKit HAP IP Controller:
// SHA-512, HKDF-SHA512, ChaCha20-Poly1305, X25519, Ed25519, and 3072-bit SRP-6a (g=5).
#define HAUS_HAP_KEY_BYTES 32U
#define HAUS_HAP_SIG_BYTES 64U
#define HAUS_HAP_TAG_BYTES 16U
#define HAUS_HAP_SHA512_BYTES 64U
#define HAUS_HAP_SRP_BYTES 384U // 3072-bit safe prime

bool haus_hap_random(uint8_t *out, size_t len);
bool haus_hap_sha512(const uint8_t *data, size_t len, uint8_t out[HAUS_HAP_SHA512_BYTES]);
bool haus_hap_hkdf_sha512(const uint8_t *salt, size_t salt_len, const uint8_t *ikm, size_t ikm_len,
                          const uint8_t *info, size_t info_len, uint8_t *okm, size_t okm_len);

bool haus_hap_aead_encrypt(const uint8_t key[32], const uint8_t nonce12[12], const uint8_t *aad,
                           size_t aad_len, const uint8_t *pt, size_t pt_len, uint8_t *ct,
                           uint8_t tag[16]);
bool haus_hap_aead_decrypt(const uint8_t key[32], const uint8_t nonce12[12], const uint8_t *aad,
                           size_t aad_len, const uint8_t *ct, size_t ct_len, const uint8_t tag[16],
                           uint8_t *pt);

bool haus_hap_x25519_keygen(uint8_t sk[32], uint8_t pk[32]);
bool haus_hap_x25519_shared(const uint8_t sk[32], const uint8_t peer_pk[32], uint8_t shared[32]);

bool haus_hap_ed25519_keygen(uint8_t seed[32], uint8_t pk[32]);
bool haus_hap_ed25519_sign(const uint8_t seed[32], const uint8_t *msg, size_t msg_len,
                           uint8_t sig[64]);
bool haus_hap_ed25519_verify(const uint8_t pk[32], const uint8_t *msg, size_t msg_len,
                             const uint8_t sig[64]);

// 3072-bit SRP-6a client exchange (username="Pair-Setup", g=5, SHA-512).
typedef struct {
    uint8_t client_pub[HAUS_HAP_SRP_BYTES];
    uint8_t session_key[HAUS_HAP_SHA512_BYTES];
    uint8_t client_proof[HAUS_HAP_SHA512_BYTES];
    uint8_t expected_server_proof[HAUS_HAP_SHA512_BYTES];
} haus_hap_srp_client_t;

bool haus_hap_srp_client_step(const char *pin, const uint8_t salt[16],
                              const uint8_t server_pub[HAUS_HAP_SRP_BYTES],
                              haus_hap_srp_client_t *out);

// Server-side SRP-6a helper used by local E2E HAP accessory test harness.
typedef struct {
    uint8_t salt[16];
    uint8_t verifier[HAUS_HAP_SRP_BYTES];
    uint8_t server_priv[32];
    uint8_t server_pub[HAUS_HAP_SRP_BYTES];
    uint8_t session_key[HAUS_HAP_SHA512_BYTES];
    uint8_t server_proof[HAUS_HAP_SHA512_BYTES];
} haus_hap_srp_server_t;

bool haus_hap_srp_server_start(const char *pin, haus_hap_srp_server_t *srv);
bool haus_hap_srp_server_verify(haus_hap_srp_server_t *srv,
                                const uint8_t client_pub[HAUS_HAP_SRP_BYTES],
                                const uint8_t client_proof[HAUS_HAP_SHA512_BYTES]);
