/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Minimal loopback HAP accessory helpers for C11 host E2E fixtures. */

#pragma once

#include <assert.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>

#include "haus/crypto/pairing.h"

#define SRV_TLV_IDENTIFIER 0x01U
#define SRV_TLV_SALT 0x02U
#define SRV_TLV_PUBLIC_KEY 0x03U
#define SRV_TLV_PROOF 0x04U
#define SRV_TLV_ENCRYPTED 0x05U
#define SRV_TLV_STATE 0x06U
#define SRV_TLV_ERROR 0x07U
#define SRV_TLV_SIGNATURE 0x0aU

static size_t srv_tlv_append(uint8_t *buf, size_t cap, size_t pos, uint8_t type, const uint8_t *val,
                             size_t len) {
    size_t off = 0U;
    do {
        size_t chunk = (len - off > 255U) ? 255U : (len - off);
        assert(pos + 2U + chunk <= cap);
        buf[pos++] = type;
        buf[pos++] = (uint8_t)chunk;
        if (chunk > 0U) memcpy(buf + pos, val + off, chunk);
        pos += chunk;
        off += chunk;
    } while (off < len);
    return pos;
}

static bool srv_tlv_read(const uint8_t *buf, size_t len, uint8_t type, uint8_t *out, size_t cap,
                         size_t *out_len) {
    size_t pos = 0U, got = 0U;
    bool found = false;
    while (pos + 2U <= len) {
        uint8_t t = buf[pos], n = buf[pos + 1U];
        if (pos + 2U + n > len) return false;
        if (t == type) {
            if (got + n > cap) return false;
            memcpy(out + got, buf + pos + 2U, n);
            got += n;
            found = true;
            if (n < 255U) break;
        } else if (found) {
            break;
        }
        pos += 2U + n;
    }
    if (out_len) *out_len = got;
    return found;
}

typedef struct {
    int fd;
    uint8_t tx_key[32];
    uint8_t rx_key[32];
    uint64_t tx_ctr;
    uint64_t rx_ctr;
} srv_sess_t;

static void srv_nonce(uint64_t ctr, uint8_t out[12]) {
    memset(out, 0, 12U);
    for (unsigned i = 0; i < 8U; ++i) out[4U + i] = (uint8_t)((ctr >> (i * 8U)) & 0xffU);
}

static bool srv_send(srv_sess_t *s, const uint8_t *plain, size_t len) {
    uint8_t frame[2U + 1024U + 16U], nonce[12];
    for (size_t off = 0U; off < len;) {
        size_t n = (len - off > 1024U) ? 1024U : (len - off);
        frame[0] = (uint8_t)(n & 0xffU);
        frame[1] = (uint8_t)(n >> 8U);
        srv_nonce(s->tx_ctr++, nonce);
        if (!haus_hap_aead_encrypt(s->tx_key, nonce, frame, 2U, plain + off, n, frame + 2U,
                                   frame + 2U + n))
            return false;
        size_t total = 2U + n + 16U, sent = 0U;
        while (sent < total) {
            ssize_t w = send(s->fd, frame + sent, total - sent, 0);
            if (w <= 0) return false;
            sent += (size_t)w;
        }
        off += n;
    }
    return true;
}

static int srv_recv(srv_sess_t *s, uint8_t *out, size_t cap) {
    uint8_t aad[2], buf[1024U + 16U], nonce[12];
    for (size_t g = 0U; g < 2U;) {
        ssize_t r = recv(s->fd, aad + g, 2U - g, 0);
        if (r <= 0) return -1;
        g += (size_t)r;
    }
    size_t n = (size_t)aad[0] | ((size_t)aad[1] << 8U);
    if (n == 0U || n > 1024U || n > cap) return -1;
    for (size_t g = 0U; g < n + 16U;) {
        ssize_t r = recv(s->fd, buf + g, n + 16U - g, 0);
        if (r <= 0) return -1;
        g += (size_t)r;
    }
    srv_nonce(s->rx_ctr++, nonce);
    if (!haus_hap_aead_decrypt(s->rx_key, nonce, aad, 2U, buf, n, buf + n, out)) return -1;
    return (int)n;
}

static int srv_recv_http(srv_sess_t *s, uint8_t *out, size_t cap) {
    size_t got = 0U, clen = 0U;
    const uint8_t *body = NULL;
    while (got + 1U < cap) {
        int n = srv_recv(s, out + got, cap - 1U - got);
        if (n <= 0) return -1;
        got += (size_t)n;
        out[got] = '\0';
        if (!body) {
            const char *sep = strstr((const char *)out, "\r\n\r\n");
            if (sep) {
                body = (const uint8_t *)(sep + 4U);
                const char *cl = strstr((const char *)out, "Content-Length:");
                if (cl && cl < sep) clen = (size_t)strtoul(cl + 15U, NULL, 10);
            }
        }
        if (body && got >= (size_t)(body - out) + clen) return (int)got;
    }
    return -1;
}
