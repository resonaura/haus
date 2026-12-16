/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The cryptography of HomeKit pairing and sessions, as the C ABI of the native core: SHA-512,
 * HKDF-SHA512, ChaCha20-Poly1305, X25519, Ed25519 and 3072-bit SRP-6a (g = 5, SHA-512). The
 * primitives come from the platform's vetted libraries (haus/platform/crypto.h), keys and nonces
 * from its entropy source; SRP and the Ed25519 encoding checks are the core's (src/pairing).
 * Every function returns false on a null argument it needs or on a failure; outputs are then
 * unspecified unless a function says otherwise.
 */

#ifndef HAUS_CRYPTO_PAIRING_H
#define HAUS_CRYPTO_PAIRING_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_HAP_KEY_BYTES 32U
#define HAUS_HAP_SIG_BYTES 64U
#define HAUS_HAP_TAG_BYTES 16U
#define HAUS_HAP_SHA512_BYTES 64U
#define HAUS_HAP_SRP_BYTES 384U /* the 3072-bit group's numbers */

/** `len` (at least 1) random bytes from the platform's entropy source. */
bool haus_hap_random(uint8_t *out, size_t len);

bool haus_hap_sha512(const uint8_t *data, size_t len, uint8_t out[HAUS_HAP_SHA512_BYTES]);

/** RFC 5869 with SHA-512: `okm_len` 1 to 16320, `ikm` at least one byte, `info` at most 1024;
 * a null or empty salt is the RFC's zeros. */
bool haus_hap_hkdf_sha512(const uint8_t *salt, size_t salt_len, const uint8_t *ikm, size_t ikm_len,
                          const uint8_t *info, size_t info_len, uint8_t *okm, size_t okm_len);

/** ChaCha20-Poly1305: `pt_len` bytes to `ct` and the tag. */
bool haus_hap_aead_encrypt(const uint8_t key[32], const uint8_t nonce12[12], const uint8_t *aad, size_t aad_len,
                           const uint8_t *pt, size_t pt_len, uint8_t *ct, uint8_t tag[16]);

/** Checks the tag and decrypts; `pt` is zeroed on failure. */
bool haus_hap_aead_decrypt(const uint8_t key[32], const uint8_t nonce12[12], const uint8_t *aad, size_t aad_len,
                           const uint8_t *ct, size_t ct_len, const uint8_t tag[16], uint8_t *pt);

/** A fresh X25519 key pair. */
bool haus_hap_x25519_keygen(uint8_t sk[32], uint8_t pk[32]);

/** The shared secret; false for an all-zero one (a small-order peer key). */
bool haus_hap_x25519_shared(const uint8_t sk[32], const uint8_t peer_pk[32], uint8_t shared[32]);

/** A fresh Ed25519 seed and its public key. */
bool haus_hap_ed25519_keygen(uint8_t seed[32], uint8_t pk[32]);

bool haus_hap_ed25519_sign(const uint8_t seed[32], const uint8_t *msg, size_t msg_len, uint8_t sig[64]);

/** True for a valid signature under an acceptable key: non-canonical and small-order keys, a
 * small-order R and a non-canonical S are refused before any library sees them. */
bool haus_hap_ed25519_verify(const uint8_t pk[32], const uint8_t *msg, size_t msg_len, const uint8_t sig[64]);

/** The controller's SRP step (username "Pair-Setup"). */
typedef struct {
    uint8_t client_pub[HAUS_HAP_SRP_BYTES];
    uint8_t session_key[HAUS_HAP_SHA512_BYTES];
    uint8_t client_proof[HAUS_HAP_SHA512_BYTES];
    uint8_t expected_server_proof[HAUS_HAP_SHA512_BYTES];
} haus_hap_srp_client_t;

/** From the setup code (at most 52 bytes), the accessory's salt and B, which must lie in (0, N).
 * `out` is cleared on failure. */
bool haus_hap_srp_client_step(const char *pin, const uint8_t salt[16], const uint8_t server_pub[HAUS_HAP_SRP_BYTES],
                              haus_hap_srp_client_t *out);

/** The accessory's side, for the local accessory of tests and fixtures. */
typedef struct {
    uint8_t salt[16];
    uint8_t verifier[HAUS_HAP_SRP_BYTES];
    uint8_t server_priv[32];
    uint8_t server_pub[HAUS_HAP_SRP_BYTES];
    uint8_t session_key[HAUS_HAP_SHA512_BYTES];
    uint8_t server_proof[HAUS_HAP_SHA512_BYTES];
} haus_hap_srp_server_t;

/** A fresh salt and b, the verifier and B. */
bool haus_hap_srp_server_start(const char *pin, haus_hap_srp_server_t *srv);

/** Checks A (in (0, N)) and M1. Only an accepted proof sets `session_key` and `server_proof`; a
 * refused one leaves them zero. */
bool haus_hap_srp_server_verify(haus_hap_srp_server_t *srv, const uint8_t client_pub[HAUS_HAP_SRP_BYTES],
                                const uint8_t client_proof[HAUS_HAP_SHA512_BYTES]);

#ifdef __cplusplus
}
#endif

#endif
