/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "haus/net/tuya.h"
#include "haus/crypto/sha256.h"
#include "haus/net/http.h"

#include <stdio.h>
#include <string.h>
#include <unistd.h>

#if defined(HAUS_DRV_TUYA_LAN) || defined(HAUS_DRV_ALL)

#if defined(ESP_PLATFORM)
#include "mbedtls/aes.h"
#else
#include <openssl/evp.h>
#endif

static void put_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v >> 24);
    p[1] = (uint8_t)(v >> 16);
    p[2] = (uint8_t)(v >> 8);
    p[3] = (uint8_t)(v & 0xffU);
}

static uint32_t get_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}

uint32_t haus_tuya_crc32(const uint8_t *data, size_t len) {
    uint32_t c = 0xffffffffU;
    for (size_t i = 0U; i < len; ++i) {
        c ^= data[i];
        for (int b = 0; b < 8; ++b) {
            c = (c & 1U) ? (0xedb88320U ^ (c >> 1)) : (c >> 1);
        }
    }
    return c ^ 0xffffffffU;
}

static bool aes128_ecb_crypt(bool encrypt, const uint8_t key[16], const uint8_t *in, size_t len,
                             uint8_t *out) {
    if ((len % 16U) != 0U) return false;
#if defined(ESP_PLATFORM)
    mbedtls_aes_context ctx;
    mbedtls_aes_init(&ctx);
    int rc = encrypt ? mbedtls_aes_setkey_enc(&ctx, key, 128) : mbedtls_aes_setkey_dec(&ctx, key, 128);
    if (rc != 0) {
        mbedtls_aes_free(&ctx);
        return false;
    }
    for (size_t off = 0U; off < len; off += 16U) {
        rc = mbedtls_aes_crypt_ecb(&ctx, encrypt ? MBEDTLS_AES_ENCRYPT : MBEDTLS_AES_DECRYPT,
                                   in + off, out + off);
        if (rc != 0) {
            mbedtls_aes_free(&ctx);
            return false;
        }
    }
    mbedtls_aes_free(&ctx);
    return true;
#else
    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    if (!ctx) return false;
    int ok = EVP_CipherInit_ex(ctx, EVP_aes_128_ecb(), NULL, key, NULL, encrypt ? 1 : 0);
    if (ok == 1) ok = EVP_CIPHER_CTX_set_padding(ctx, 0);
    int outl = 0, finl = 0;
    if (ok == 1) ok = EVP_CipherUpdate(ctx, out, &outl, in, (int)len);
    if (ok == 1) ok = EVP_CipherFinal_ex(ctx, out + outl, &finl);
    EVP_CIPHER_CTX_free(ctx);
    return ok == 1 && (size_t)(outl + finl) == len;
#endif
}

size_t haus_tuya_lan_encode_frame(haus_tuya_ver_t ver, uint32_t seqno, uint32_t cmd,
                                  const uint8_t *payload, size_t payload_len,
                                  const uint8_t key16[16], uint8_t *out, size_t out_cap) {
    if (!payload || !key16 || !out || payload_len > 768U) return 0U;
    uint8_t plain[816];
    size_t plen = 0U;
    bool v33_hdr = (ver == HAUS_TUYA_V33) &&
                   (cmd == HAUS_TUYA_CMD_CONTROL || cmd == HAUS_TUYA_CMD_CONTROL_NEW);
    if (ver == HAUS_TUYA_V34) {
        memset(plain, 0, 15U);
        memcpy(plain, "3.4", 3U);
        plen = 15U;
    }
    memcpy(plain + plen, payload, payload_len);
    plen += payload_len;
    uint8_t pad = (uint8_t)(16U - (plen % 16U));
    if (plen + pad > sizeof(plain)) return 0U;
    memset(plain + plen, pad, pad);
    plen += pad;

    size_t hdr_prefix = v33_hdr ? 15U : 0U;
    size_t check_len = (ver == HAUS_TUYA_V34) ? 32U : 4U;
    size_t body_len = hdr_prefix + plen;
    size_t total = 16U + body_len + check_len + 4U;
    if (total > out_cap) return 0U;

    put_be32(out + 0U, 0x000055aaU);
    put_be32(out + 4U, seqno);
    put_be32(out + 8U, cmd);
    put_be32(out + 12U, (uint32_t)(body_len + check_len + 4U));

    size_t pos = 16U;
    if (v33_hdr) {
        memset(out + pos, 0, 15U);
        memcpy(out + pos, "3.3", 3U);
        pos += 15U;
    }
    if (!aes128_ecb_crypt(true, key16, plain, plen, out + pos)) return 0U;
    pos += plen;

    if (ver == HAUS_TUYA_V34) {
        haus_hmac_sha256(key16, 16U, out, pos, out + pos);
        pos += 32U;
    } else {
        put_be32(out + pos, haus_tuya_crc32(out, pos));
        pos += 4U;
    }
    put_be32(out + pos, 0x0000aa55U);
    return pos + 4U;
}

bool haus_tuya_lan_decode_frame(haus_tuya_ver_t ver, const uint8_t *frame, size_t frame_len,
                                const uint8_t key16[16], uint32_t *out_retcode, uint8_t *out_plain,
                                size_t plain_cap, size_t *out_plain_len) {
    if (!frame || !key16 || !out_plain || !out_plain_len) return false;
    size_t check_len = (ver == HAUS_TUYA_V34) ? 32U : 4U;
    if (frame_len < 20U + check_len + 4U || frame_len > 1024U) return false;
    if (get_be32(frame) != 0x000055aaU || get_be32(frame + frame_len - 4U) != 0x0000aa55U)
        return false;
    uint32_t declared = get_be32(frame + 12U);
    if (16U + (size_t)declared != frame_len) return false;

    size_t check_off = frame_len - 4U - check_len;
    if (ver == HAUS_TUYA_V34) {
        uint8_t mac[HAUS_SHA256_BYTES];
        haus_hmac_sha256(key16, 16U, frame, check_off, mac);
        if (!haus_ct_eq(mac, frame + check_off, 32U)) return false;
    } else {
        if (haus_tuya_crc32(frame, check_off) != get_be32(frame + check_off)) return false;
    }

    size_t body_len = check_off - 16U;
    if (body_len < 4U) return false;
    if (out_retcode) *out_retcode = get_be32(frame + 16U);

    const uint8_t *enc = frame + 20U;
    size_t enc_len = body_len - 4U;
    if (ver == HAUS_TUYA_V33 && enc_len >= 15U && memcmp(enc, "3.3", 3U) == 0) {
        enc += 15U;
        enc_len -= 15U;
    }
    if (enc_len == 0U) {
        *out_plain_len = 0U;
        return true;
    }
    if ((enc_len % 16U) != 0U || enc_len > 816U) return false;
    uint8_t dec[816];
    if (!aes128_ecb_crypt(false, key16, enc, enc_len, dec)) return false;
    uint8_t pad = dec[enc_len - 1U];
    if (pad == 0U || pad > 16U || pad > enc_len) return false;
    for (size_t i = 0U; i < pad; ++i) {
        if (dec[enc_len - 1U - i] != pad) return false;
    }
    size_t raw_len = enc_len - pad;
    const uint8_t *start = dec;
    if (raw_len >= 15U && (memcmp(start, "3.3", 3U) == 0 || memcmp(start, "3.4", 3U) == 0)) {
        start += 15U;
        raw_len -= 15U;
    }
    if (raw_len + 1U > plain_cap) return false;
    memcpy(out_plain, start, raw_len);
    out_plain[raw_len] = '\0';
    *out_plain_len = raw_len;
    return true;
}

static bool tuya_tcp_roundtrip(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                               const uint8_t key16[16], haus_tuya_ver_t ver, uint32_t cmd,
                               const char *payload_json, uint32_t timeout_ms, char *out_json,
                               size_t out_cap) {
    uint8_t tx[1024], rx[1024];
    size_t tx_len = haus_tuya_lan_encode_frame(ver, 1U, cmd, (const uint8_t *)payload_json,
                                               strlen(payload_json), key16, tx, sizeof(tx));
    if (tx_len == 0U) return false;
    int fd = haus_net_tcp_connect(policy, addr, HAUS_NET_CAP_HTTP, timeout_ms);
    if (fd < 0) return false;
    bool ok = false;
    if (haus_net_send_all(fd, NULL, tx, tx_len)) {
        size_t got = 0U, expected = 0U;
        while (got < sizeof(rx)) {
            int n = haus_net_recv_some(fd, NULL, rx + got, sizeof(rx) - got);
            if (n <= 0) break;
            got += (size_t)n;
            if (expected == 0U && got >= 16U) expected = 16U + (size_t)get_be32(rx + 12U);
            if (expected > 0U && got >= expected) break;
        }
        uint32_t rc = 1U;
        uint8_t plain[816];
        size_t plen = 0U;
        if (expected > 0U && got >= expected &&
            haus_tuya_lan_decode_frame(ver, rx, expected, key16, &rc, plain, sizeof(plain), &plen) &&
            rc == 0U) {
            if (out_json && out_cap > 0U) {
                size_t cp = plen < out_cap - 1U ? plen : out_cap - 1U;
                memcpy(out_json, plain, cp);
                out_json[cp] = '\0';
            }
            ok = true;
        }
    }
    close(fd);
    return ok;
}

bool haus_tuya_lan_send_dps(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                            const char *dev_id, const uint8_t key16[16], haus_tuya_ver_t ver,
                            const char *dps_json, uint32_t timeout_ms) {
    if (!dev_id || !dps_json) return false;
    char body[512];
    int n = (ver == HAUS_TUYA_V34)
                ? snprintf(body, sizeof(body), "{\"protocol\":5,\"t\":1,\"data\":{\"dps\":%s}}",
                           dps_json)
                : snprintf(body, sizeof(body),
                           "{\"devId\":\"%s\",\"uid\":\"%s\",\"t\":\"1\",\"dps\":%s}", dev_id,
                           dev_id, dps_json);
    if (n <= 0 || (size_t)n >= sizeof(body)) return false;
    uint32_t cmd = (ver == HAUS_TUYA_V34) ? HAUS_TUYA_CMD_CONTROL_NEW : HAUS_TUYA_CMD_CONTROL;
    return tuya_tcp_roundtrip(policy, addr, key16, ver, cmd, body, timeout_ms, NULL, 0U);
}

bool haus_tuya_lan_query_dps(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                             const char *dev_id, const uint8_t key16[16], haus_tuya_ver_t ver,
                             uint32_t timeout_ms, char *out_json, size_t out_cap) {
    if (!dev_id || !out_json || out_cap == 0U) return false;
    char body[256];
    int n = snprintf(body, sizeof(body),
                     "{\"gwId\":\"%s\",\"devId\":\"%s\",\"uid\":\"%s\",\"t\":\"1\"}", dev_id,
                     dev_id, dev_id);
    if (n <= 0 || (size_t)n >= sizeof(body)) return false;
    uint32_t cmd = (ver == HAUS_TUYA_V34) ? HAUS_TUYA_CMD_DP_QUERY_NEW : HAUS_TUYA_CMD_DP_QUERY;
    return tuya_tcp_roundtrip(policy, addr, key16, ver, cmd, body, timeout_ms, out_json, out_cap);
}

#endif
