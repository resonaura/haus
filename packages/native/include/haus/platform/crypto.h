/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Cryptography platform interface (Phase 78 §6.1): primitives the portable core takes from vetted
 * libraries instead of implementing them (§7.2). `platform/openssl` implements all of it for
 * POSIX hosts (libcrypto). On ESP-IDF `platform/mbedtls` implements the block cipher, hashes,
 * AEAD and modular arithmetic (mbedTLS, on the chip's AES, SHA and MPI accelerators where it has
 * them) and `platform/sodium` the curves (libsodium). Hashes and MACs the core proves at compile
 * time stay in haus/crypto/sha256.h.
 *
 * Every function returns false on bad arguments or a library failure; outputs are then
 * unspecified unless a function says otherwise. None of them promises constant time beyond what
 * its library documents.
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
 * (Tuya LAN).
 */
bool haus_platform_aes128_ecb(bool encrypt, const uint8_t key[16], const uint8_t *in, size_t len, uint8_t *out);

/**
 * AES-128-CBC over whole 16-byte blocks without padding (`len % 16 == 0`, `in` and `out` may alias).
 * `iv` is read-only (not mutated). Used only by local LAN device protocols (Broadlink, Sonoff, miIO).
 */
bool haus_platform_aes128_cbc(bool encrypt, const uint8_t key[16], const uint8_t iv[16], const uint8_t *in,
                              size_t len, uint8_t *out);

/** AES-128-GCM (NIST SP 800-38D) with 96-bit nonce and 128-bit tag (Tuya LAN v3.5). */
bool haus_platform_aes128_gcm_seal(const uint8_t key[16], const uint8_t nonce[12], const uint8_t *aad,
                                   size_t aad_len, const uint8_t *in, size_t len, uint8_t *out, uint8_t tag[16]);

/** Verifies the 128-bit tag before returning plaintext; zeroes `out` on authentication failure. */
bool haus_platform_aes128_gcm_open(const uint8_t key[16], const uint8_t nonce[12], const uint8_t *aad,
                                   size_t aad_len, const uint8_t *in, size_t len, const uint8_t tag[16],
                                   uint8_t *out);

/** One part of a message that is hashed as the concatenation of its parts. */
typedef struct {
    const uint8_t *data; /**< May be null only when `len` is 0. */
    size_t len;
} haus_platform_part_t;

/**
 * MD5 of `count` parts (RFC 1321). RESTRICTED strictly to legacy local device protocol
 * compatibility (Sonoff LAN key derivation, Xiaomi miIO packet framing); never for Haus auth/TLS.
 */
bool haus_platform_md5(const haus_platform_part_t *parts, size_t count, uint8_t out[16]);

/** SHA-512 of the concatenation of `count` parts (FIPS 180-4). */
bool haus_platform_sha512(const haus_platform_part_t *parts, size_t count, uint8_t out[64]);

/**
 * HKDF with HMAC-SHA512 (RFC 5869): `out_len` from 1 to 255 × 64 bytes, `ikm` at least one byte,
 * `info` at most 1024. An absent salt (`salt_len` 0) is the RFC's string of zeros.
 */
bool haus_platform_hkdf_sha512(const uint8_t *salt, size_t salt_len, const uint8_t *ikm, size_t ikm_len,
                               const uint8_t *info, size_t info_len, uint8_t *out, size_t out_len);

/**
 * ChaCha20-Poly1305 (RFC 8439) with a 96-bit nonce: encrypts `len` bytes of `in` into `out` and
 * writes the 16-byte tag. `in` and `out` may be the same buffer.
 */
bool haus_platform_aead_seal(const uint8_t key[32], const uint8_t nonce[12], const uint8_t *aad, size_t aad_len,
                             const uint8_t *in, size_t len, uint8_t *out, uint8_t tag[16]);

/** Checks the tag, then decrypts. On any failure `out` is zeroed: no unauthenticated plaintext. */
bool haus_platform_aead_open(const uint8_t key[32], const uint8_t nonce[12], const uint8_t *aad, size_t aad_len,
                             const uint8_t *in, size_t len, const uint8_t tag[16], uint8_t *out);

/**
 * X25519 (RFC 7748) of a scalar (clamped by the function) and a u-coordinate. False when the
 * result is all zeros, which a small-order point gives (RFC 7748 §6.1).
 */
bool haus_platform_x25519(uint8_t out[32], const uint8_t scalar[32], const uint8_t point[32]);

/** The X25519 public key of a scalar: its product with the base point 9. */
bool haus_platform_x25519_public(uint8_t out[32], const uint8_t scalar[32]);

/** The Ed25519 public key of a 32-byte seed (RFC 8032 §5.1.5). */
bool haus_platform_ed25519_public(uint8_t out[32], const uint8_t seed[32]);

/** A pure Ed25519 signature (RFC 8032 §5.1.6) of `len` bytes; deterministic. */
bool haus_platform_ed25519_sign(uint8_t sig[64], const uint8_t seed[32], const uint8_t *msg, size_t len);

/**
 * True when `sig` is a valid pure Ed25519 signature of `msg` under `key`. Libraries differ on
 * non-canonical and small-order encodings: callers refuse those first (haus/crypto/ed25519.hpp).
 */
bool haus_platform_ed25519_verify(const uint8_t sig[64], const uint8_t key[32], const uint8_t *msg, size_t len);

/*
 * Modular arithmetic for SRP-6a, on big-endian numbers of `len` bytes (at most 512) modulo an odd
 * `mod` of the same length whose top byte is not zero. Operands may be at least `mod` (they are
 * reduced first); `out` gets the result padded to `len` bytes and must not overlap the inputs.
 */

/** `out = base ^ exp mod mod`, `exp_len` from 1 to 512. The exponent is secret: the library's
 * constant-time exponentiation where it has one (OpenSSL's; for mbedTLS's own and the ESP
 * accelerator's see docs/history/2026-12-15-crypto-audit.md, C7). */
bool haus_platform_mod_exp(uint8_t *out, const uint8_t *base, const uint8_t *exp, size_t exp_len, const uint8_t *mod,
                           size_t len);

/** `out = a × b mod mod`. */
bool haus_platform_mod_mul(uint8_t *out, const uint8_t *a, const uint8_t *b, const uint8_t *mod, size_t len);

/** `out = a + b mod mod`. */
bool haus_platform_mod_add(uint8_t *out, const uint8_t *a, const uint8_t *b, const uint8_t *mod, size_t len);

/** `out = a − b mod mod`, in [0, mod). */
bool haus_platform_mod_sub(uint8_t *out, const uint8_t *a, const uint8_t *b, const uint8_t *mod, size_t len);

#ifdef __cplusplus
}
#endif

#endif
