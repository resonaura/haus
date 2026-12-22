/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Outbound mbedTLS client adapter (`haus_tls_ops_t`) for MQTTS and TLS local integrations on Nano.
 * Fail-closed: enforces MBEDTLS_SSL_VERIFY_REQUIRED with SNI hostname verification and either an
 * explicit CA PEM bundle or a 32-byte leaf certificate SHA-256 pin.
 */

#pragma once

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "esp_random.h"
#include "haus/crypto/sha256.h"
#include "haus/platform/net.h"
#include "haus/runtime/proto/mqtt_types.h"
#include "mbedtls/ssl.h"
#include "mbedtls/x509_crt.h"

typedef struct {
    haus_tls_ops_t ops;
    mbedtls_ssl_context ssl;
    mbedtls_ssl_config conf;
    mbedtls_x509_crt ca;
    haus_socket_t fd;
    bool has_ca;
    bool has_pin;
    uint8_t pin[32];
    bool pin_matched;
    bool handshake_ok;
} haus_nano_tls_client_t;

static int haus_tls_cli_rng(void *ctx, unsigned char *out, size_t len) {
    (void)ctx;
    esp_fill_random(out, len);
    return 0;
}

static int haus_tls_bio_send(void *ctx, const unsigned char *buf, size_t len) {
    haus_nano_tls_client_t *c = (haus_nano_tls_client_t *)ctx;
    int n = haus_platform_send(c->fd, buf, len);
    return n > 0 ? n : MBEDTLS_ERR_SSL_INTERNAL_ERROR;
}

static int haus_tls_bio_recv(void *ctx, unsigned char *buf, size_t len) {
    haus_nano_tls_client_t *c = (haus_nano_tls_client_t *)ctx;
    int n = haus_platform_recv(c->fd, buf, len);
    if (n == 0) return MBEDTLS_ERR_SSL_PEER_CLOSE_NOTIFY;
    return n > 0 ? n : MBEDTLS_ERR_SSL_TIMEOUT;
}

static int haus_tls_pin_verify(void *ctx, mbedtls_x509_crt *crt, int depth, uint32_t *flags) {
    haus_nano_tls_client_t *c = (haus_nano_tls_client_t *)ctx;
    if (depth != 0 || !crt || !crt->raw.p || crt->raw.len == 0U) return 0;
    uint8_t digest[HAUS_SHA256_BYTES];
    haus_sha256_ctx_t sha;
    haus_sha256_init(&sha);
    haus_sha256_update(&sha, crt->raw.p, crt->raw.len);
    haus_sha256_final(&sha, digest);
    uint8_t diff = 0U;
    for (size_t i = 0U; i < 32U; ++i) diff |= (uint8_t)(digest[i] ^ c->pin[i]);
    if (diff != 0U) {
        *flags |= MBEDTLS_X509_BADCERT_OTHER;
        return MBEDTLS_ERR_X509_CERT_VERIFY_FAILED;
    }
    c->pin_matched = true;
    /* When pinning directly without CA chain, clear only NOT_TRUSTED (keep CN/EXPIRED/etc.). */
    if (!c->has_ca) *flags &= ~((uint32_t)MBEDTLS_X509_BADCERT_NOT_TRUSTED);
    return 0;
}

static int haus_nano_tls_connect(void *ctx, haus_socket_t fd, const char *sni_host) {
    haus_nano_tls_client_t *c = (haus_nano_tls_client_t *)ctx;
    if (!c || !haus_socket_valid(fd) || !sni_host || !sni_host[0]) return -1;
    c->fd = fd;
    c->pin_matched = false;
    if (mbedtls_ssl_set_hostname(&c->ssl, sni_host) != 0) return -1;
    mbedtls_ssl_set_bio(&c->ssl, c, haus_tls_bio_send, haus_tls_bio_recv, NULL);
    int rc = 0;
    while ((rc = mbedtls_ssl_handshake(&c->ssl)) == MBEDTLS_ERR_SSL_WANT_READ || rc == MBEDTLS_ERR_SSL_WANT_WRITE) {}
    if (rc != 0) return -1;
    if (mbedtls_ssl_get_verify_result(&c->ssl) != 0U) return -1;
    if (c->has_pin && !c->pin_matched) return -1;
    c->handshake_ok = true;
    return 0;
}

static int haus_nano_tls_send(void *ctx, const uint8_t *buf, size_t len) {
    haus_nano_tls_client_t *c = (haus_nano_tls_client_t *)ctx;
    int rc = mbedtls_ssl_write(&c->ssl, buf, len);
    return rc > 0 ? rc : -1;
}

static int haus_nano_tls_recv(void *ctx, uint8_t *buf, size_t len) {
    haus_nano_tls_client_t *c = (haus_nano_tls_client_t *)ctx;
    int rc = mbedtls_ssl_read(&c->ssl, buf, len);
    if (rc == MBEDTLS_ERR_SSL_PEER_CLOSE_NOTIFY) return 0;
    return rc >= 0 ? rc : -1;
}

static void haus_nano_tls_close(void *ctx) {
    haus_nano_tls_client_t *c = (haus_nano_tls_client_t *)ctx;
    if (!c) return;
    if (c->handshake_ok) {
        (void)mbedtls_ssl_close_notify(&c->ssl);
        c->handshake_ok = false;
    }
    c->fd = HAUS_INVALID_SOCKET;
}

static bool haus_nano_tls_client_pending(void *ctx) {
    haus_nano_tls_client_t *c = (haus_nano_tls_client_t *)ctx;
    return c != NULL && mbedtls_ssl_get_bytes_avail(&c->ssl) > 0U;
}

static haus_tls_ops_t *haus_nano_tls_client_create(void *ctx, const haus_tls_client_cfg_t *cfg) {
    (void)ctx;
    if (!cfg || (!cfg->has_sha256_pin && (!cfg->ca_pem || cfg->ca_pem_len == 0U))) return NULL;
    haus_nano_tls_client_t *c = (haus_nano_tls_client_t *)calloc(1U, sizeof(*c));
    if (!c) return NULL;
    mbedtls_ssl_init(&c->ssl);
    mbedtls_ssl_config_init(&c->conf);
    mbedtls_x509_crt_init(&c->ca);
    c->fd = HAUS_INVALID_SOCKET;
    if (mbedtls_ssl_config_defaults(&c->conf, MBEDTLS_SSL_IS_CLIENT, MBEDTLS_SSL_TRANSPORT_STREAM,
                                    MBEDTLS_SSL_PRESET_DEFAULT) != 0)
        goto fail;
    mbedtls_ssl_conf_rng(&c->conf, haus_tls_cli_rng, NULL);
    mbedtls_ssl_conf_authmode(&c->conf, MBEDTLS_SSL_VERIFY_REQUIRED);
    if (cfg->ca_pem && cfg->ca_pem_len > 0U) {
        if (cfg->ca_pem_len > 8192U) goto fail;
        unsigned char *pem_z = (unsigned char *)malloc(cfg->ca_pem_len + 1U);
        if (!pem_z) goto fail;
        memcpy(pem_z, cfg->ca_pem, cfg->ca_pem_len);
        pem_z[cfg->ca_pem_len] = '\0';
        int prc = mbedtls_x509_crt_parse(&c->ca, pem_z, cfg->ca_pem_len + 1U);
        free(pem_z);
        if (prc != 0) goto fail;
        mbedtls_ssl_conf_ca_chain(&c->conf, &c->ca, NULL);
        c->has_ca = true;
    }
    if (cfg->has_sha256_pin) {
        memcpy(c->pin, cfg->sha256_pin, 32U);
        c->has_pin = true;
        mbedtls_ssl_conf_verify(&c->conf, haus_tls_pin_verify, c);
    }
    if (mbedtls_ssl_setup(&c->ssl, &c->conf) != 0) goto fail;
    c->ops.tls_ctx = c;
    c->ops.connect_tls = haus_nano_tls_connect;
    c->ops.send_tls = haus_nano_tls_send;
    c->ops.recv_tls = haus_nano_tls_recv;
    c->ops.close_tls = haus_nano_tls_close;
    return &c->ops;
fail:
    mbedtls_ssl_free(&c->ssl);
    mbedtls_ssl_config_free(&c->conf);
    mbedtls_x509_crt_free(&c->ca);
    free(c);
    return NULL;
}

static void haus_nano_tls_client_destroy(void *ctx, haus_tls_ops_t *ops) {
    (void)ctx;
    if (!ops || !ops->tls_ctx) return;
    haus_nano_tls_client_t *c = (haus_nano_tls_client_t *)ops->tls_ctx;
    mbedtls_ssl_free(&c->ssl);
    mbedtls_ssl_config_free(&c->conf);
    mbedtls_x509_crt_free(&c->ca);
    free(c);
}
