/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Parts of mbedTLS that ESP-IDF has no Kconfig option for and that a Nano/Mini main image cannot
 * reach (MBEDTLS_USER_CONFIG_FILE, read after ESP-IDF's own configuration).
 */

#pragma once

/*
 * Keys encrypted with a password. The only private keys are the image's own TLS key and it is
 * parsed without a password (tls_cert.h); no interface accepts a key and a password for it.
 */
#undef MBEDTLS_PKCS5_C
#undef MBEDTLS_PKCS12_C

/*
 * AES modes nothing names. TLS uses GCM, CCM and CBC, Wi-Fi has its own code over AES-ECB, and
 * the drivers call ECB, CBC and GCM. XTS stays: the headers of nvs_flash name its type.
 */
#undef MBEDTLS_CIPHER_MODE_CFB
#undef MBEDTLS_CIPHER_MODE_OFB

/* TLS pads CBC records itself; these three serve callers of the cipher layer, of which none exist. */
#undef MBEDTLS_CIPHER_PADDING_ONE_AND_ZEROS
#undef MBEDTLS_CIPHER_PADDING_ZEROS_AND_LEN
#undef MBEDTLS_CIPHER_PADDING_ZEROS
