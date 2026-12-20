/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Persistent device-bound ECDSA P-256 TLS identity for Haus Nano/Mini HTTPS/WSS server
 * (Wave 1 §6). Generates a unique per-device key pair and self-signed X.509 v3 certificate on
 * first boot, persists the pair in one encrypted domain record, and exposes the SHA-256 DER
 * fingerprint for pinned HTTPS and WSS. Existing valid certificate and key records remain readable.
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
#define HAUS_TLS_PAIR_HEADER 6U
#define HAUS_TLS_PAIR_RECORD "tls_identity"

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

static bool haus_tls_copy_der(uint8_t **dst, size_t *dst_len, const uint8_t *src, size_t len, size_t cap) {
    if (len == 0U || len > cap) return false;
    *dst = (uint8_t *)malloc(len);
    if (!*dst) return false;
    memcpy(*dst, src, len);
    *dst_len = len;
    return true;
}

static __attribute__((noinline)) bool haus_device_tls_generate(const char *hub_id, haus_device_tls_t *out,
                                                              uint8_t *scratch) {
    mbedtls_pk_context key;
    mbedtls_x509write_cert crt;
    mbedtls_pk_init(&key);
    mbedtls_x509write_crt_init(&crt);

    bool ok = false;
    if (mbedtls_pk_setup(&key, mbedtls_pk_info_from_type(MBEDTLS_PK_ECKEY)) == 0 &&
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
            if (clen > 0 &&
                haus_tls_copy_der(&out->cert_der, &out->cert_len, scratch + HAUS_TLS_CERT_MAX - (size_t)clen,
                                  (size_t)clen, HAUS_TLS_CERT_MAX)) {
                const int klen = mbedtls_pk_write_key_der(&key, scratch, HAUS_TLS_KEY_MAX);
                if (klen > 0)
                    ok = haus_tls_copy_der(&out->key_der, &out->key_len, scratch + HAUS_TLS_KEY_MAX - (size_t)klen,
                                           (size_t)klen, HAUS_TLS_KEY_MAX);
            }
        }
    }
    mbedtls_x509write_crt_free(&crt);
    mbedtls_pk_free(&key);
    if (!ok) haus_device_tls_free(out);
    return ok;
}

/* Called before RF startup. Certificate time policy remains with pinned clients. */
static __attribute__((noinline)) bool haus_tls_validate_pair(const haus_device_tls_t *tls) {
    mbedtls_x509_crt cert;
    mbedtls_pk_context key;
    mbedtls_x509_crt_init(&cert);
    mbedtls_pk_init(&key);
    const bool ok = mbedtls_x509_crt_parse_der_nocopy(&cert, tls->cert_der, tls->cert_len) == 0 &&
                    mbedtls_pk_parse_key(&key, tls->key_der, tls->key_len, NULL, 0U, haus_tls_rng, NULL) == 0 &&
                    mbedtls_pk_check_pair(&cert.pk, &key, haus_tls_rng, NULL) == 0;
    mbedtls_pk_free(&key);
    mbedtls_x509_crt_free(&cert);
    return ok;
}

static haus_store_err_t haus_tls_load_legacy(haus_domain_store_t *store, uint8_t *scratch, haus_device_tls_t *out) {
    size_t len = 0U;
    const haus_store_err_t cert = haus_domain_get(store, HAUS_REC_HUB_IDENTITY, "tls_cert", scratch,
                                                 HAUS_TLS_CERT_MAX, &len, NULL);
    if (cert == HAUS_STORE_OK &&
        !haus_tls_copy_der(&out->cert_der, &out->cert_len, scratch, len, HAUS_TLS_CERT_MAX))
        return HAUS_STORE_ERR_IO;
    if (cert != HAUS_STORE_OK && cert != HAUS_STORE_ERR_NOT_FOUND) return cert;
    const haus_store_err_t key = haus_domain_get(store, HAUS_REC_HUB_IDENTITY, "tls_key", scratch,
                                                HAUS_TLS_KEY_MAX, &len, NULL);
    if (cert == HAUS_STORE_ERR_NOT_FOUND && key == HAUS_STORE_ERR_NOT_FOUND) return HAUS_STORE_ERR_NOT_FOUND;
    // A partial legacy pair is ambiguous. Changing its certificate would invalidate existing pins.
    if (cert != HAUS_STORE_OK || key != HAUS_STORE_OK) return HAUS_STORE_ERR_CORRUPT;
    return haus_tls_copy_der(&out->key_der, &out->key_len, scratch, len, HAUS_TLS_KEY_MAX)
             ? HAUS_STORE_OK : HAUS_STORE_ERR_IO;
}

static bool haus_tls_unpack(const uint8_t *buf, size_t len, haus_device_tls_t *out) {
    if (len <= HAUS_TLS_PAIR_HEADER || memcmp(buf, "HTL1", 4U) != 0) return false;
    const size_t cert_len = (size_t)buf[4] | ((size_t)buf[5] << 8U);
    if (cert_len >= len - HAUS_TLS_PAIR_HEADER) return false;
    return haus_tls_copy_der(&out->cert_der, &out->cert_len, buf + HAUS_TLS_PAIR_HEADER, cert_len, HAUS_TLS_CERT_MAX) &&
           haus_tls_copy_der(&out->key_der, &out->key_len, buf + HAUS_TLS_PAIR_HEADER + cert_len,
                             len - HAUS_TLS_PAIR_HEADER - cert_len, HAUS_TLS_KEY_MAX);
}

static bool haus_tls_persist_pair(haus_domain_store_t *store, const haus_device_tls_t *tls, uint8_t *scratch) {
    const size_t len = HAUS_TLS_PAIR_HEADER + tls->cert_len + tls->key_len;
    if (len > HAUS_DOMAIN_MAX_VAL) return false;
    memcpy(scratch, "HTL1", 4U);
    scratch[4] = (uint8_t)tls->cert_len;
    scratch[5] = (uint8_t)(tls->cert_len >> 8U);
    memcpy(scratch + HAUS_TLS_PAIR_HEADER, tls->cert_der, tls->cert_len);
    memcpy(scratch + HAUS_TLS_PAIR_HEADER + tls->cert_len, tls->key_der, tls->key_len);
    return haus_domain_put(store, HAUS_REC_HUB_IDENTITY, HAUS_TLS_PAIR_RECORD, scratch, len, true, NULL) ==
           HAUS_STORE_OK;
}

static __attribute__((noinline)) bool haus_device_tls_load_or_create(haus_hub_t *hub, haus_device_tls_t *out) {
    if (!hub || !out || !hub->store.mounted) return false;
    memset(out, 0, sizeof(*out));
    const size_t scratch_size = HAUS_TLS_CERT_MAX > HAUS_DOMAIN_MAX_VAL ? HAUS_TLS_CERT_MAX : HAUS_DOMAIN_MAX_VAL;
    uint8_t *scratch = (uint8_t *)malloc(scratch_size);
    if (!scratch) return false;
    size_t len = 0U;
    haus_store_err_t result = haus_domain_get(&hub->store, HAUS_REC_HUB_IDENTITY, HAUS_TLS_PAIR_RECORD,
                                             scratch, HAUS_DOMAIN_MAX_VAL, &len, NULL);
    bool ok = false;
    if (result == HAUS_STORE_OK) {
        ok = haus_tls_unpack(scratch, len, out) && haus_tls_validate_pair(out);
    } else if (result == HAUS_STORE_ERR_NOT_FOUND) {
        result = haus_tls_load_legacy(&hub->store, scratch, out);
        if (result == HAUS_STORE_OK) {
            ok = haus_tls_validate_pair(out);
        } else if (result == HAUS_STORE_ERR_NOT_FOUND) {
            ok = haus_device_tls_generate(hub->auth.identity.hub_id, out, scratch) &&
                 haus_tls_persist_pair(&hub->store, out, scratch);
        }
    }
    haus_zeroize(scratch, scratch_size);
    free(scratch);
    if (!ok) {
        haus_device_tls_free(out);
        return false;
    }
    haus_tls_compute_fp(out->cert_der, out->cert_len, out->fingerprint);
    memcpy(hub->auth.identity.tls_fingerprint, out->fingerprint, sizeof out->fingerprint);
    return true;
}
