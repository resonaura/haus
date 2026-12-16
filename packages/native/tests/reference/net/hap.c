/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Retired C11 HAP controller: the differential oracle for haus/net/hap (tests/hap.cpp). */

#include "hap.h"
#include "haus/crypto/sha256.h"
#include "haus/net/http.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

size_t haus_hap_tlv_append(uint8_t *buf, size_t cap, size_t pos, uint8_t type, const uint8_t *val,
                           size_t len) {
    if (!buf) return 0U;
    if (len == 0U) {
        if (pos + 2U > cap) return 0U;
        buf[pos++] = type;
        buf[pos++] = 0U;
        return pos;
    }
    size_t off = 0U;
    while (off < len) {
        size_t chunk = len - off;
        if (chunk > 255U) chunk = 255U;
        if (pos + 2U + chunk > cap) return 0U;
        buf[pos++] = type;
        buf[pos++] = (uint8_t)chunk;
        memcpy(buf + pos, val + off, chunk);
        pos += chunk;
        off += chunk;
    }
    return pos;
}

bool haus_hap_tlv_read(const uint8_t *buf, size_t len, uint8_t type, uint8_t *out, size_t out_cap,
                       size_t *out_len) {
    if (!buf || !out_len) return false;
    size_t pos = 0U, copied = 0U;
    bool found = false;
    while (pos < len) {
        if (pos + 2U > len) return false;
        uint8_t t = buf[pos], l = buf[pos + 1U];
        pos += 2U;
        if (pos + l > len) return false;
        if (t == type) {
            found = true;
            if (copied + l > out_cap) return false;
            if (out && l > 0U) memcpy(out + copied, buf + pos, l);
            copied += l;
        }
        pos += l;
    }
    *out_len = copied;
    return found;
}

static void hap_nonce_str(const char label[8], uint8_t out[12]) {
    memset(out, 0, 4U);
    memcpy(out + 4U, label, 8U);
}

static void hap_nonce_u64(uint64_t ctr, uint8_t out[12]) {
    memset(out, 0, 4U);
    for (unsigned i = 0; i < 8U; ++i) out[4U + i] = (uint8_t)((ctr >> (i * 8U)) & 0xffU);
}

static bool hap_http_post_tlv(int fd, const char *path, const uint8_t *req_tlv, size_t req_len,
                              uint8_t *resp_tlv, size_t resp_cap, size_t *resp_len) {
    char hdr[256];
    int hlen = snprintf(hdr, sizeof(hdr),
                        "POST %s HTTP/1.1\r\nHost: hap.local\r\n"
                        "Content-Type: application/pairing+tlv8\r\nContent-Length: %zu\r\n\r\n",
                        path, req_len);
    if (hlen <= 0 || (size_t)hlen >= sizeof(hdr)) return false;
    if (!haus_net_send_all(fd, NULL, (const uint8_t *)hdr, (size_t)hlen)) return false;
    if (req_len > 0U && !haus_net_send_all(fd, NULL, req_tlv, req_len)) return false;

    uint8_t *raw = (uint8_t *)malloc(2048U);
    if (!raw) return false;
    size_t got = 0U;
    const uint8_t *body = NULL;
    size_t content_len = 0U;
    bool ok = false;
    while (got < 2048U) {
        int n = haus_net_recv_some(fd, NULL, raw + got, 2048U - got);
        if (n <= 0) goto out;
        got += (size_t)n;
        if (!body) {
            for (size_t i = 0; i + 3U < got; ++i) {
                if (raw[i] == '\r' && raw[i + 1] == '\n' && raw[i + 2] == '\r' &&
                    raw[i + 3] == '\n') {
                    body = raw + i + 4U;
                    // Parse Content-Length
                    char hdr_copy[512];
                    size_t hl = i < sizeof(hdr_copy) - 1U ? i : sizeof(hdr_copy) - 1U;
                    memcpy(hdr_copy, raw, hl);
                    hdr_copy[hl] = '\0';
                    const char *cl = strstr(hdr_copy, "Content-Length:");
                    if (!cl) cl = strstr(hdr_copy, "content-length:");
                    if (!cl) goto out;
                    content_len = (size_t)strtoul(cl + 15U, NULL, 10);
                    break;
                }
            }
        }
        if (body && got >= (size_t)(body - raw) + content_len) break;
    }
    if (!body || content_len > resp_cap) goto out;
    memcpy(resp_tlv, body, content_len);
    *resp_len = content_len;
    ok = true;
out:
    haus_zeroize(raw, 2048U);
    free(raw);
    return ok;
}

bool haus_hap_pair_setup(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                         const char *controller_id, const char *pin, haus_hap_pairing_t *out_pair) {
    if (!policy || !addr || !controller_id || !pin || !out_pair) return false;
    memset(out_pair, 0, sizeof(*out_pair));
    snprintf(out_pair->controller_id, sizeof(out_pair->controller_id), "%s", controller_id);
    if (!haus_hap_ed25519_keygen(out_pair->controller_ltsk, out_pair->controller_ltpk)) return false;

    int fd = haus_net_tcp_connect(policy, addr, HAUS_NET_CAP_HAP, 5000U);
    if (fd < 0) return false;

    uint8_t req[1024], resp[1024];
    size_t pos = 0U, rlen = 0U;
    bool ok = false;

    // M1: Method=0x00, State=0x01
    uint8_t m = 0x00U, st = 0x01U;
    pos = haus_hap_tlv_append(req, sizeof(req), 0U, HAUS_HAP_TLV_METHOD, &m, 1U);
    pos = haus_hap_tlv_append(req, sizeof(req), pos, HAUS_HAP_TLV_STATE, &st, 1U);
    if (!pos || !hap_http_post_tlv(fd, "/pair-setup", req, pos, resp, sizeof(resp), &rlen))
        goto cleanup;

    // M2: State=0x02, Salt(16), PublicKey(384)
    uint8_t salt[16], srv_pub[HAUS_HAP_SRP_BYTES], rstate = 0U, err_code = 0U;
    size_t slen = 0U, plen = 0U, elen = 0U;
    if (haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_ERROR, &err_code, 1U, &elen)) goto cleanup;
    if (!haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_STATE, &rstate, 1U, &elen) || rstate != 0x02U)
        goto cleanup;
    if (!haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_SALT, salt, sizeof(salt), &slen) || slen != 16U)
        goto cleanup;
    if (!haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_PUBLIC_KEY, srv_pub, sizeof(srv_pub), &plen) ||
        plen != HAUS_HAP_SRP_BYTES)
        goto cleanup;

    haus_hap_srp_client_t srp;
    if (!haus_hap_srp_client_step(pin, salt, srv_pub, &srp)) goto cleanup;

    // M3: State=0x03, PublicKey=A, Proof=M1
    st = 0x03U;
    pos = haus_hap_tlv_append(req, sizeof(req), 0U, HAUS_HAP_TLV_STATE, &st, 1U);
    pos = haus_hap_tlv_append(req, sizeof(req), pos, HAUS_HAP_TLV_PUBLIC_KEY, srp.client_pub,
                              sizeof(srp.client_pub));
    pos = haus_hap_tlv_append(req, sizeof(req), pos, HAUS_HAP_TLV_PROOF, srp.client_proof,
                              sizeof(srp.client_proof));
    if (!pos || !hap_http_post_tlv(fd, "/pair-setup", req, pos, resp, sizeof(resp), &rlen))
        goto cleanup;

    // M4: State=0x04, Proof=M2 (verify constant-time!)
    uint8_t srv_m2[HAUS_HAP_SHA512_BYTES];
    if (haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_ERROR, &err_code, 1U, &elen)) goto cleanup;
    if (!haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_STATE, &rstate, 1U, &elen) || rstate != 0x04U)
        goto cleanup;
    if (!haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_PROOF, srv_m2, sizeof(srv_m2), &plen) ||
        plen != HAUS_HAP_SHA512_BYTES ||
        !haus_ct_eq(srv_m2, srp.expected_server_proof, HAUS_HAP_SHA512_BYTES))
        goto cleanup;

    // M5: Derive iOSDeviceX + EncryptKey, sign iOSDeviceInfo, encrypt sub-TLV with "PS-Msg05"
    uint8_t dev_x[32], enc_key[32], dev_info[32 + HAUS_HAP_MAX_ID + 32], sig[64];
    if (!haus_hap_hkdf_sha512((const uint8_t *)"Pair-Setup-Controller-Sign-Salt", 31U,
                              srp.session_key, sizeof(srp.session_key),
                              (const uint8_t *)"Pair-Setup-Controller-Sign-Info", 31U, dev_x,
                              sizeof(dev_x)))
        goto cleanup;
    if (!haus_hap_hkdf_sha512((const uint8_t *)"Pair-Setup-Encrypt-Salt", 23U, srp.session_key,
                              sizeof(srp.session_key),
                              (const uint8_t *)"Pair-Setup-Encrypt-Info", 23U, enc_key,
                              sizeof(enc_key)))
        goto cleanup;
    size_t cid_len = strlen(out_pair->controller_id);
    memcpy(dev_info, dev_x, 32U);
    memcpy(dev_info + 32U, out_pair->controller_id, cid_len);
    memcpy(dev_info + 32U + cid_len, out_pair->controller_ltpk, 32U);
    if (!haus_hap_ed25519_sign(out_pair->controller_ltsk, dev_info, 64U + cid_len, sig))
        goto cleanup;

    uint8_t sub_pt[256], sub_ct[256 + 16], nonce[12];
    size_t sub_len = haus_hap_tlv_append(sub_pt, sizeof(sub_pt), 0U, HAUS_HAP_TLV_IDENTIFIER,
                                         (const uint8_t *)out_pair->controller_id, cid_len);
    sub_len = haus_hap_tlv_append(sub_pt, sizeof(sub_pt), sub_len, HAUS_HAP_TLV_PUBLIC_KEY,
                                  out_pair->controller_ltpk, 32U);
    sub_len = haus_hap_tlv_append(sub_pt, sizeof(sub_pt), sub_len, HAUS_HAP_TLV_SIGNATURE, sig, 64U);
    hap_nonce_str("PS-Msg05", nonce);
    if (!sub_len || !haus_hap_aead_encrypt(enc_key, nonce, NULL, 0U, sub_pt, sub_len, sub_ct,
                                           sub_ct + sub_len))
        goto cleanup;

    st = 0x05U;
    pos = haus_hap_tlv_append(req, sizeof(req), 0U, HAUS_HAP_TLV_STATE, &st, 1U);
    pos = haus_hap_tlv_append(req, sizeof(req), pos, HAUS_HAP_TLV_ENCRYPTED_DATA, sub_ct,
                              sub_len + 16U);
    if (!pos || !hap_http_post_tlv(fd, "/pair-setup", req, pos, resp, sizeof(resp), &rlen))
        goto cleanup;

    // M6: Decrypt accessory sub-TLV with "PS-Msg06", verify accessory Ed25519 signature!
    uint8_t m6_enc[512], m6_pt[512], acc_x[32], acc_sig[64], acc_info[32 + HAUS_HAP_MAX_ID + 32];
    size_t m6_len = 0U, aid_len = 0U, asig_len = 0U;
    if (haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_ERROR, &err_code, 1U, &elen)) goto cleanup;
    if (!haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_STATE, &rstate, 1U, &elen) || rstate != 0x06U)
        goto cleanup;
    if (!haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_ENCRYPTED_DATA, m6_enc, sizeof(m6_enc),
                           &m6_len) ||
        m6_len < 16U)
        goto cleanup;
    hap_nonce_str("PS-Msg06", nonce);
    if (!haus_hap_aead_decrypt(enc_key, nonce, NULL, 0U, m6_enc, m6_len - 16U,
                               m6_enc + m6_len - 16U, m6_pt))
        goto cleanup;
    if (!haus_hap_tlv_read(m6_pt, m6_len - 16U, HAUS_HAP_TLV_IDENTIFIER,
                           (uint8_t *)out_pair->accessory_id, sizeof(out_pair->accessory_id) - 1U,
                           &aid_len) ||
        aid_len == 0U)
        goto cleanup;
    out_pair->accessory_id[aid_len] = '\0';
    if (!haus_hap_tlv_read(m6_pt, m6_len - 16U, HAUS_HAP_TLV_PUBLIC_KEY, out_pair->accessory_ltpk,
                           32U, &plen) ||
        plen != 32U)
        goto cleanup;
    if (!haus_hap_tlv_read(m6_pt, m6_len - 16U, HAUS_HAP_TLV_SIGNATURE, acc_sig, 64U, &asig_len) ||
        asig_len != 64U)
        goto cleanup;
    if (!haus_hap_hkdf_sha512((const uint8_t *)"Pair-Setup-Accessory-Sign-Salt", 30U,
                              srp.session_key, sizeof(srp.session_key),
                              (const uint8_t *)"Pair-Setup-Accessory-Sign-Info", 30U, acc_x, 32U))
        goto cleanup;
    memcpy(acc_info, acc_x, 32U);
    memcpy(acc_info + 32U, out_pair->accessory_id, aid_len);
    memcpy(acc_info + 32U + aid_len, out_pair->accessory_ltpk, 32U);
    if (!haus_hap_ed25519_verify(out_pair->accessory_ltpk, acc_info, 64U + aid_len, acc_sig))
        goto cleanup;

    out_pair->paired = true;
    ok = true;

cleanup:
    haus_zeroize(&srp, sizeof(srp));
    haus_zeroize(enc_key, sizeof(enc_key));
    haus_zeroize(dev_x, sizeof(dev_x));
    close(fd);
    return ok;
}

bool haus_hap_pair_verify(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                          const haus_hap_pairing_t *pair, haus_hap_session_t *out_sess) {
    if (!policy || !addr || !pair || !pair->paired || !out_sess) return false;
    memset(out_sess, 0, sizeof(*out_sess));
    out_sess->fd = -1;

    uint8_t eph_sk[32], eph_pk[32], acc_pk[32], shared[32], sess_key[32];
    if (!haus_hap_x25519_keygen(eph_sk, eph_pk)) return false;
    int fd = haus_net_tcp_connect(policy, addr, HAUS_NET_CAP_HAP, 5000U);
    if (fd < 0) {
        haus_zeroize(eph_sk, sizeof(eph_sk));
        return false;
    }

    uint8_t req[512], resp[512], enc[256], pt[256], nonce[12];
    size_t pos = 0U, rlen = 0U, plen = 0U, elen = 0U;
    uint8_t st = 0x01U, rstate = 0U, err_code = 0U;
    bool ok = false;

    // M1: State=0x01, PublicKey=eph_pk
    pos = haus_hap_tlv_append(req, sizeof(req), 0U, HAUS_HAP_TLV_STATE, &st, 1U);
    pos = haus_hap_tlv_append(req, sizeof(req), pos, HAUS_HAP_TLV_PUBLIC_KEY, eph_pk, 32U);
    if (!pos || !hap_http_post_tlv(fd, "/pair-verify", req, pos, resp, sizeof(resp), &rlen))
        goto done;

    // M2: State=0x02, PublicKey=acc_pk, EncryptedData (acc_id + Ed25519 sig over acc_pk||id||eph_pk)
    if (haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_ERROR, &err_code, 1U, &elen)) goto done;
    if (!haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_STATE, &rstate, 1U, &elen) || rstate != 0x02U)
        goto done;
    if (!haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_PUBLIC_KEY, acc_pk, 32U, &plen) || plen != 32U)
        goto done;
    if (!haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_ENCRYPTED_DATA, enc, sizeof(enc), &elen) ||
        elen < 16U)
        goto done;
    if (!haus_hap_x25519_shared(eph_sk, acc_pk, shared)) goto done;
    if (!haus_hap_hkdf_sha512((const uint8_t *)"Pair-Verify-Encrypt-Salt", 24U, shared, 32U,
                              (const uint8_t *)"Pair-Verify-Encrypt-Info", 24U, sess_key, 32U))
        goto done;
    hap_nonce_str("PV-Msg02", nonce);
    if (!haus_hap_aead_decrypt(sess_key, nonce, NULL, 0U, enc, elen - 16U, enc + elen - 16U, pt))
        goto done;

    char got_aid[HAUS_HAP_MAX_ID];
    uint8_t acc_sig[64], acc_info[32 + HAUS_HAP_MAX_ID + 32];
    size_t aid_len = 0U, sig_len = 0U;
    if (!haus_hap_tlv_read(pt, elen - 16U, HAUS_HAP_TLV_IDENTIFIER, (uint8_t *)got_aid,
                           sizeof(got_aid) - 1U, &aid_len))
        goto done;
    got_aid[aid_len] = '\0';
    if (strcmp(got_aid, pair->accessory_id) != 0) goto done;
    if (!haus_hap_tlv_read(pt, elen - 16U, HAUS_HAP_TLV_SIGNATURE, acc_sig, 64U, &sig_len) ||
        sig_len != 64U)
        goto done;
    memcpy(acc_info, acc_pk, 32U);
    memcpy(acc_info + 32U, got_aid, aid_len);
    memcpy(acc_info + 32U + aid_len, eph_pk, 32U);
    if (!haus_hap_ed25519_verify(pair->accessory_ltpk, acc_info, 64U + aid_len, acc_sig)) goto done;

    // M3: Sign eph_pk||controller_id||acc_pk, encrypt with "PV-Msg03"
    size_t cid_len = strlen(pair->controller_id);
    uint8_t dev_info[32 + HAUS_HAP_MAX_ID + 32], dev_sig[64], sub_pt[256], sub_ct[256 + 16];
    memcpy(dev_info, eph_pk, 32U);
    memcpy(dev_info + 32U, pair->controller_id, cid_len);
    memcpy(dev_info + 32U + cid_len, acc_pk, 32U);
    if (!haus_hap_ed25519_sign(pair->controller_ltsk, dev_info, 64U + cid_len, dev_sig)) goto done;
    size_t sub_len = haus_hap_tlv_append(sub_pt, sizeof(sub_pt), 0U, HAUS_HAP_TLV_IDENTIFIER,
                                         (const uint8_t *)pair->controller_id, cid_len);
    sub_len = haus_hap_tlv_append(sub_pt, sizeof(sub_pt), sub_len, HAUS_HAP_TLV_SIGNATURE, dev_sig,
                                  64U);
    hap_nonce_str("PV-Msg03", nonce);
    if (!sub_len || !haus_hap_aead_encrypt(sess_key, nonce, NULL, 0U, sub_pt, sub_len, sub_ct,
                                           sub_ct + sub_len))
        goto done;

    st = 0x03U;
    pos = haus_hap_tlv_append(req, sizeof(req), 0U, HAUS_HAP_TLV_STATE, &st, 1U);
    pos = haus_hap_tlv_append(req, sizeof(req), pos, HAUS_HAP_TLV_ENCRYPTED_DATA, sub_ct,
                              sub_len + 16U);
    if (!pos || !hap_http_post_tlv(fd, "/pair-verify", req, pos, resp, sizeof(resp), &rlen))
        goto done;

    // M4: State=0x04, no error -> derive bidirectional HAP session encryption keys!
    if (haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_ERROR, &err_code, 1U, &elen)) goto done;
    if (!haus_hap_tlv_read(resp, rlen, HAUS_HAP_TLV_STATE, &rstate, 1U, &elen) || rstate != 0x04U)
        goto done;
    if (!haus_hap_hkdf_sha512((const uint8_t *)"Control-Salt", 12U, shared, 32U,
                              (const uint8_t *)"Control-Write-Encryption-Key", 28U,
                              out_sess->c2a_key, 32U) ||
        !haus_hap_hkdf_sha512((const uint8_t *)"Control-Salt", 12U, shared, 32U,
                              (const uint8_t *)"Control-Read-Encryption-Key", 27U,
                              out_sess->a2c_key, 32U))
        goto done;

    out_sess->fd = fd;
    out_sess->verified = true;
    out_sess->tx_counter = 0ULL;
    out_sess->rx_counter = 0ULL;
    ok = true;

done:
    haus_zeroize(eph_sk, sizeof(eph_sk));
    haus_zeroize(shared, sizeof(shared));
    haus_zeroize(sess_key, sizeof(sess_key));
    if (!ok) close(fd);
    return ok;
}

bool haus_hap_session_send(haus_hap_session_t *s, const uint8_t *plain, size_t len) {
    if (!s || !s->verified || s->fd < 0 || !plain) return false;
    size_t off = 0U;
    while (off < len) {
        size_t chunk = len - off;
        if (chunk > HAUS_HAP_FRAME_MAX) chunk = HAUS_HAP_FRAME_MAX;
        uint8_t frame[2U + HAUS_HAP_FRAME_MAX + 16U], nonce[12];
        frame[0] = (uint8_t)(chunk & 0xffU);
        frame[1] = (uint8_t)((chunk >> 8) & 0xffU);
        hap_nonce_u64(s->tx_counter++, nonce);
        if (!haus_hap_aead_encrypt(s->c2a_key, nonce, frame, 2U, plain + off, chunk, frame + 2U,
                                   frame + 2U + chunk))
            return false;
        if (!haus_net_send_all(s->fd, NULL, frame, 2U + chunk + 16U)) return false;
        off += chunk;
    }
    return true;
}

static bool hap_recv_exact(int fd, uint8_t *dst, size_t len) {
    size_t got = 0U;
    while (got < len) {
        int n = haus_net_recv_some(fd, NULL, dst + got, len - got);
        if (n <= 0) return false;
        got += (size_t)n;
    }
    return true;
}

int haus_hap_session_recv(haus_hap_session_t *s, uint8_t *out, size_t out_cap) {
    if (!s || !s->verified || s->fd < 0 || !out || out_cap == 0U) return -1;
    uint8_t aad[2];
    if (!hap_recv_exact(s->fd, aad, 2U)) return -1;
    uint16_t clen = (uint16_t)((uint16_t)aad[0] | ((uint16_t)aad[1] << 8));
    if (clen == 0U || clen > HAUS_HAP_FRAME_MAX || clen > out_cap) return -1;
    uint8_t ct_tag[HAUS_HAP_FRAME_MAX + 16U], nonce[12];
    if (!hap_recv_exact(s->fd, ct_tag, (size_t)clen + 16U)) return -1;
    hap_nonce_u64(s->rx_counter++, nonce);
    if (!haus_hap_aead_decrypt(s->a2c_key, nonce, aad, 2U, ct_tag, clen, ct_tag + clen, out))
        return -1;
    return (int)clen;
}

void haus_hap_session_close(haus_hap_session_t *s) {
    if (!s) return;
    if (s->fd >= 0) close(s->fd);
    haus_zeroize(s->c2a_key, sizeof(s->c2a_key));
    haus_zeroize(s->a2c_key, sizeof(s->a2c_key));
    s->fd = -1;
    s->verified = false;
}

static bool hap_encrypted_http(haus_hap_session_t *s, const char *req, char *out_body,
                               size_t body_cap, int *out_status) {
    if (!haus_hap_session_send(s, (const uint8_t *)req, strlen(req))) return false;
    uint8_t buf[HAUS_HAP_FRAME_MAX + 1U];
    int n = haus_hap_session_recv(s, buf, sizeof(buf) - 1U);
    if (n <= 0) return false;
    buf[n] = '\0';
    const char *sep = strstr((const char *)buf, "\r\n\r\n");
    if (!sep) return false;
    const char *sp = strchr((const char *)buf, ' ');
    int status = sp ? atoi(sp + 1) : 0;
    if (out_status) *out_status = status;
    if (out_body && body_cap > 0U) {
        snprintf(out_body, body_cap, "%s", sep + 4U);
    }
    return status >= 200 && status < 300;
}

bool haus_hap_read_characteristic(haus_hap_session_t *s, uint32_t aid, uint32_t iid,
                                  char *out_body, size_t body_cap) {
    char req[256];
    snprintf(req, sizeof(req), "GET /characteristics?id=%lu.%lu HTTP/1.1\r\nHost: hap.local\r\n\r\n",
             (unsigned long)aid, (unsigned long)iid);
    return hap_encrypted_http(s, req, out_body, body_cap, NULL);
}

bool haus_hap_write_characteristic(haus_hap_session_t *s, uint32_t aid, uint32_t iid,
                                   const char *json_value) {
    char body[192], req[384];
    int blen = snprintf(body, sizeof(body), "{\"characteristics\":[{\"aid\":%lu,\"iid\":%lu,\"value\":%s}]}",
                        (unsigned long)aid, (unsigned long)iid, json_value);
    if (blen <= 0 || (size_t)blen >= sizeof(body)) return false;
    snprintf(req, sizeof(req),
             "PUT /characteristics HTTP/1.1\r\nHost: hap.local\r\n"
             "Content-Type: application/hap+json\r\nContent-Length: %d\r\n\r\n%s",
             blen, body);
    return hap_encrypted_http(s, req, NULL, 0U, NULL);
}

bool haus_hap_subscribe_events(haus_hap_session_t *s, uint32_t aid, uint32_t iid, bool enable) {
    char body[192], req[384];
    int blen = snprintf(body, sizeof(body), "{\"characteristics\":[{\"aid\":%lu,\"iid\":%lu,\"ev\":%s}]}",
                        (unsigned long)aid, (unsigned long)iid, enable ? "true" : "false");
    if (blen <= 0 || (size_t)blen >= sizeof(body)) return false;
    snprintf(req, sizeof(req),
             "PUT /characteristics HTTP/1.1\r\nHost: hap.local\r\n"
             "Content-Type: application/hap+json\r\nContent-Length: %d\r\n\r\n%s",
             blen, body);
    return hap_encrypted_http(s, req, NULL, 0U, NULL);
}

bool haus_hap_recv_event(haus_hap_session_t *s, char *out_body, size_t body_cap) {
    uint8_t buf[HAUS_HAP_FRAME_MAX + 1U];
    int n = haus_hap_session_recv(s, buf, sizeof(buf) - 1U);
    if (n <= 0) return false;
    buf[n] = '\0';
    if (strncmp((const char *)buf, "EVENT/1.0 200 OK", 16U) != 0) return false;
    const char *sep = strstr((const char *)buf, "\r\n\r\n");
    if (!sep) return false;
    if (out_body && body_cap > 0U) snprintf(out_body, body_cap, "%s", sep + 4U);
    return true;
}

size_t haus_hap_pairing_serialize(const haus_hap_pairing_t *p, uint8_t *out, size_t cap) {
    if (!p || !p->paired || !out || cap < sizeof(*p)) return 0U;
    memcpy(out, p, sizeof(*p));
    return sizeof(*p);
}

bool haus_hap_pairing_deserialize(const uint8_t *in, size_t len, haus_hap_pairing_t *out) {
    if (!in || !out || len != sizeof(*out)) return false;
    memcpy(out, in, sizeof(*out));
    out->controller_id[HAUS_HAP_MAX_ID - 1U] = '\0';
    out->accessory_id[HAUS_HAP_MAX_ID - 1U] = '\0';
    return out->paired && out->controller_id[0] != '\0' && out->accessory_id[0] != '\0';
}
