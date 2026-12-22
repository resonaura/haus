/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Forced into the ESP-IDF adapters (platform/mbedtls, platform/sodium) when the crypto test links
 * them beside OpenSSL's: their functions become haus_esp_*.
 */

#define haus_platform_aes128_ecb haus_esp_aes128_ecb
#define haus_platform_aes128_cbc haus_esp_aes128_cbc
#define haus_platform_aes128_gcm_seal haus_esp_aes128_gcm_seal
#define haus_platform_aes128_gcm_open haus_esp_aes128_gcm_open
#define haus_platform_md5 haus_esp_md5
#define haus_platform_sha512 haus_esp_sha512
#define haus_platform_hkdf_sha512 haus_esp_hkdf_sha512
#define haus_platform_aead_seal haus_esp_aead_seal
#define haus_platform_aead_open haus_esp_aead_open
#define haus_platform_x25519 haus_esp_x25519
#define haus_platform_x25519_public haus_esp_x25519_public
#define haus_platform_ed25519_public haus_esp_ed25519_public
#define haus_platform_ed25519_sign haus_esp_ed25519_sign
#define haus_platform_ed25519_verify haus_esp_ed25519_verify
#define haus_platform_mod_exp haus_esp_mod_exp
#define haus_platform_mod_mul haus_esp_mod_mul
#define haus_platform_mod_add haus_esp_mod_add
#define haus_platform_mod_sub haus_esp_mod_sub
