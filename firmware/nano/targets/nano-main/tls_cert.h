/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Persistent device-bound ECDSA P-256 TLS identity for Haus Nano/Mini HTTPS/WSS server
 * (Wave 1 §6). Generates a unique per-device key pair and self-signed X.509 v3 certificate on
 * first boot, persists both encrypted in haus_domain_store_t so clients can pin the certificate
 * fingerprint across reboots, and exposes the SHA-256 DER fingerprint for /api/auth/identity
 * and mDNS TXT advertisement.
 */

#pragma once

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "esp_random.h"
#include "haus/crypto/sha256.h"
#include "haus/runtime/hub.h"
#include "mbedtls/ecp.h"
#include "mbedtls/md.h"
#include "mbedtls/pk.h"
#include "mbedtls/x509_crt.h"

#define HAUS_TLS_CERT_MAX 1024U
#define HAUS_TLS_KEY_MAX 512U

typedef struct {
    uint8_t *cert_der;
    size_t cert_len;
    uint8_t *key_der;
    size_t key_len;
    char fingerprint[65];
} haus_device_tls_t;

static int haus_tls_rng(void *ctx, unsigned char *out, size_t len) {
    (void)ctx;
    esp_fill_random(out, len);
    return 0;
}

static void haus_tls_compute_fp(const uint8_t *cert_der, size_t cert_len, char out_hex[65]) {
    static const char hex[] = "0123456789abcdef";
    uint8_t digest[HAUS_SHA256_BYTES];
    haus_sha256(cert_der, cert_len, digest);
    for (size_t i = 0U; i < HAUS_SHA256_BYTES; ++i) {
        out_hex[i * 2U] = hex[digest[i] >> 4U];
        out_hex[i * 2U + 1U] = hex[digest[i] & 0x0fU];
    }
    out_hex[64] = '\0';
}

static void haus_device_tls_free(haus_device_tls_t *tls) {
    if (!tls) return;
    if (tls->key_der) {
        haus_zeroize(tls->key_der, tls->key_len);
        free(tls->key_der);
    }
    if (tls->cert_der) free(tls->cert_der);
    memset(tls, 0, sizeof(*tls));
}

static __attribute__((noinline)) bool haus_device_tls_generate(const char *hub_id, haus_device_tls_t *out) {
    mbedtls_pk_context key;
    mbedtls_x509write_cert crt;
    mbedtls_pk_init(&key);
    mbedtls_x509write_crt_init(&crt);

    uint8_t *scratch = (uint8_t *)calloc(1U, HAUS_TLS_CERT_MAX);
    bool ok = false;
    if (scratch &&
        mbedtls_pk_setup(&key, mbedtls_pk_info_from_type(MBEDTLS_PK_ECKEY)) == 0 &&
        mbedtls_ecp_gen_key(MBEDTLS_ECP_DP_SECP256R1, mbedtls_pk_ec(key), haus_tls_rng, NULL) == 0) {
        mbedtls_x509write_crt_set_version(&crt, MBEDTLS_X509_CRT_VERSION_3);
        mbedtls_x509write_crt_set_md_alg(&crt, MBEDTLS_MD_SHA256);
        mbedtls_x509write_crt_set_subject_key(&crt, &key);
        mbedtls_x509write_crt_set_issuer_key(&crt, &key);
        char subj[96];
        snprintf(subj, sizeof(subj), "CN=%s,O=Haus", hub_id && hub_id[0] ? hub_id : "haus-nano");
        uint8_t serial[16];
        esp_fill_random(serial, sizeof(serial));
        serial[0] = (uint8_t)((serial[0] & 0x7fU) | 0x01U);
        if (mbedtls_x509write_crt_set_subject_name(&crt, subj) == 0 &&
            mbedtls_x509write_crt_set_issuer_name(&crt, subj) == 0 &&
            mbedtls_x509write_crt_set_serial_raw(&crt, serial, sizeof(serial)) == 0 &&
            mbedtls_x509write_crt_set_validity(&crt, "20260101000000", "20460101000000") == 0 &&
            mbedtls_x509write_crt_set_basic_constraints(&crt, 0, -1) == 0 &&
            mbedtls_x509write_crt_set_key_usage(&crt, MBEDTLS_X509_KU_DIGITAL_SIGNATURE |
                                                         MBEDTLS_X509_KU_KEY_ENCIPHERMENT) == 0) {
            int clen = mbedtls_x509write_crt_der(&crt, scratch, HAUS_TLS_CERT_MAX, haus_tls_rng,
                                                 NULL);
            if (clen > 0) {
                out->cert_der = (uint8_t *)malloc((size_t)clen);
                if (out->cert_der) {
                    memcpy(out->cert_der, scratch + HAUS_TLS_CERT_MAX - (size_t)clen, (size_t)clen);
                    out->cert_len = (size_t)clen;
                    int klen = mbedtls_pk_write_key_der(&key, scratch, HAUS_TLS_KEY_MAX);
                    if (klen > 0) {
                        out->key_der = (uint8_t *)malloc((size_t)klen);
                        if (out->key_der) {
                            memcpy(out->key_der, scratch + HAUS_TLS_KEY_MAX - (size_t)klen,
                                   (size_t)klen);
                            out->key_len = (size_t)klen;
                            haus_tls_compute_fp(out->cert_der, out->cert_len, out->fingerprint);
                            ok = true;
                        }
                    }
                }
            }
        }
    }
    if (scratch) {
        haus_zeroize(scratch, HAUS_TLS_CERT_MAX);
        free(scratch);
    }
    mbedtls_x509write_crt_free(&crt);
    mbedtls_pk_free(&key);
    if (!ok) haus_device_tls_free(out);
    return ok;
}

static __attribute__((noinline)) bool haus_device_tls_load_or_create(haus_hub_t *hub, haus_device_tls_t *out) {
    if (!hub || !out) return false;
    memset(out, 0, sizeof(*out));
    uint8_t *scratch = (uint8_t *)malloc(HAUS_TLS_CERT_MAX);
    if (!scratch) return false;
    size_t clen = 0U, klen = 0U;
    bool loaded = false;
    if (hub->store.mounted &&
        haus_domain_get(&hub->store, HAUS_REC_HUB_IDENTITY, "tls_cert", scratch, HAUS_TLS_CERT_MAX,
                        &clen, NULL) == HAUS_STORE_OK &&
        clen > 0U) {
        out->cert_der = (uint8_t *)malloc(clen);
        if (out->cert_der) {
            memcpy(out->cert_der, scratch, clen);
            out->cert_len = clen;
            if (haus_domain_get(&hub->store, HAUS_REC_HUB_IDENTITY, "tls_key", scratch,
                                HAUS_TLS_KEY_MAX, &klen, NULL) == HAUS_STORE_OK &&
                klen > 0U) {
                out->key_der = (uint8_t *)malloc(klen);
                if (out->key_der) {
                    memcpy(out->key_der, scratch, klen);
                    out->key_len = klen;
                    haus_tls_compute_fp(out->cert_der, out->cert_len, out->fingerprint);
                    loaded = true;
                }
            }
        }
        if (!loaded) haus_device_tls_free(out);
    }
    haus_zeroize(scratch, HAUS_TLS_CERT_MAX);
    free(scratch);
    if (!loaded) {
        if (!haus_device_tls_generate(hub->auth.identity.hub_id, out)) return false;
        if (hub->store.mounted) {
            (void)haus_domain_put(&hub->store, HAUS_REC_HUB_IDENTITY, "tls_cert", out->cert_der,
                                  out->cert_len, true, NULL);
            (void)haus_domain_put(&hub->store, HAUS_REC_HUB_IDENTITY, "tls_key", out->key_der,
                                  out->key_len, true, NULL);
        }
    }
    strncpy(hub->auth.identity.tls_fingerprint, out->fingerprint,
            sizeof(hub->auth.identity.tls_fingerprint) - 1U);
    hub->auth.identity.tls_fingerprint[sizeof(hub->auth.identity.tls_fingerprint) - 1U] = '\0';
    return true;
}
