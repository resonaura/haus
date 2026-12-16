/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include <assert.h>
#include <netinet/in.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#include "hap_srv.h"
#include "haus/platform/crypto.h"
#include "net/hap.h"
#include "net/matter.h"
#include "net/policy.h"

static int listen_tcp_v4(uint16_t *out_port) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    assert(fd >= 0);
    int yes = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
    struct sockaddr_in sin;
    memset(&sin, 0, sizeof(sin));
    sin.sin_family = AF_INET;
    sin.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    assert(bind(fd, (struct sockaddr *)&sin, sizeof(sin)) == 0);
    socklen_t slen = sizeof(sin);
    assert(getsockname(fd, (struct sockaddr *)&sin, &slen) == 0);
    assert(listen(fd, 8) == 0);
    *out_port = ntohs(sin.sin_port);
    return fd;
}

typedef struct {
    int lfd;
    const char *pin;
} hap_srv_cfg_t;

static void hap_srv_reply_tlv(int fd, const uint8_t *tlv, size_t len) {
    char hdr[192];
    int hlen = snprintf(hdr, sizeof(hdr),
                        "HTTP/1.1 200 OK\r\nContent-Type: application/pairing+tlv8\r\n"
                        "Content-Length: %zu\r\n\r\n",
                        len);
    (void)send(fd, hdr, (size_t)hlen, 0);
    (void)send(fd, tlv, len, 0);
}

static size_t hap_srv_read_tlv(int fd, uint8_t *out, size_t cap) {
    uint8_t raw[2048];
    size_t got = 0U, clen = 0U;
    const uint8_t *body = NULL;
    while (got < sizeof(raw)) {
        ssize_t n = recv(fd, raw + got, sizeof(raw) - got, 0);
        if (n <= 0) return 0U;
        got += (size_t)n;
        if (!body) {
            for (size_t i = 0; i + 3U < got; ++i) {
                if (raw[i] == '\r' && raw[i + 1] == '\n' && raw[i + 2] == '\r' &&
                    raw[i + 3] == '\n') {
                    body = raw + i + 4U;
                    char tmp[512];
                    size_t hl = i < sizeof(tmp) - 1U ? i : sizeof(tmp) - 1U;
                    memcpy(tmp, raw, hl);
                    tmp[hl] = '\0';
                    const char *cl = strstr(tmp, "Content-Length:");
                    if (!cl) return 0U;
                    clen = (size_t)strtoul(cl + 15U, NULL, 10);
                    break;
                }
            }
        }
        if (body && got >= (size_t)(body - raw) + clen) break;
    }
    if (!body || clen > cap) return 0U;
    memcpy(out, body, clen);
    return clen;
}

static void *hap_accessory_server(void *arg) {
    hap_srv_cfg_t *cfg = (hap_srv_cfg_t *)arg;
    uint8_t acc_ltsk[32], acc_ltpk[32], ctrl_ltpk[32];
    char ctrl_id[48] = {0};
    const char *acc_id = "11:22:33:44:55:66";
    assert(haus_hap_ed25519_keygen(acc_ltsk, acc_ltpk));

    // Attempt 0: Wrong-PIN Pair Setup fails at M3/M4. Attempt 1: Full Pair Setup M1..M6.
    for (int attempt = 0; attempt < 2; ++attempt) {
        int cfd = accept(cfg->lfd, NULL, NULL);
        assert(cfd >= 0);
        uint8_t req[1024], resp[1024];
        haus_hap_srp_server_t srp;
        assert(haus_hap_srp_server_start(cfg->pin, &srp));

        size_t rlen = hap_srv_read_tlv(cfd, req, sizeof(req));
        assert(rlen > 0U);
        uint8_t st = 0x02U;
        size_t pos = srv_tlv_append(resp, sizeof(resp), 0U, SRV_TLV_STATE, &st, 1U);
        pos = srv_tlv_append(resp, sizeof(resp), pos, SRV_TLV_SALT, srp.salt, 16U);
        pos = srv_tlv_append(resp, sizeof(resp), pos, SRV_TLV_PUBLIC_KEY, srp.server_pub,
                             sizeof(srp.server_pub));
        hap_srv_reply_tlv(cfd, resp, pos);

        rlen = hap_srv_read_tlv(cfd, req, sizeof(req));
        uint8_t cpub[HAUS_HAP_SRP_BYTES], cproof[HAUS_HAP_SHA512_BYTES];
        size_t plen = 0U, mlen = 0U;
        assert(srv_tlv_read(req, rlen, SRV_TLV_PUBLIC_KEY, cpub, sizeof(cpub), &plen));
        assert(srv_tlv_read(req, rlen, SRV_TLV_PROOF, cproof, sizeof(cproof), &mlen));
        if (!haus_hap_srp_server_verify(&srp, cpub, cproof)) {
            uint8_t err = 0x02U;
            st = 0x04U;
            pos = srv_tlv_append(resp, sizeof(resp), 0U, SRV_TLV_STATE, &st, 1U);
            pos = srv_tlv_append(resp, sizeof(resp), pos, SRV_TLV_ERROR, &err, 1U);
            hap_srv_reply_tlv(cfd, resp, pos);
            close(cfd);
            continue;
        }
        st = 0x04U;
        pos = srv_tlv_append(resp, sizeof(resp), 0U, SRV_TLV_STATE, &st, 1U);
        pos = srv_tlv_append(resp, sizeof(resp), pos, SRV_TLV_PROOF, srp.server_proof,
                             sizeof(srp.server_proof));
        hap_srv_reply_tlv(cfd, resp, pos);

        rlen = hap_srv_read_tlv(cfd, req, sizeof(req));
        uint8_t enc[512], pt[512], enc_key[32], nonce[12] = {0};
        size_t elen = 0U, cid_len = 0U;
        assert(srv_tlv_read(req, rlen, SRV_TLV_ENCRYPTED, enc, sizeof(enc), &elen));
        assert(haus_hap_hkdf_sha512((const uint8_t *)"Pair-Setup-Encrypt-Salt", 23U, srp.session_key,
                                    sizeof(srp.session_key),
                                    (const uint8_t *)"Pair-Setup-Encrypt-Info", 23U, enc_key, 32U));
        memcpy(nonce + 4, "PS-Msg05", 8U);
        assert(haus_hap_aead_decrypt(enc_key, nonce, NULL, 0U, enc, elen - 16U, enc + elen - 16U, pt));
        assert(srv_tlv_read(pt, elen - 16U, SRV_TLV_IDENTIFIER, (uint8_t *)ctrl_id,
                            sizeof(ctrl_id) - 1U, &cid_len));
        ctrl_id[cid_len] = '\0';
        assert(srv_tlv_read(pt, elen - 16U, SRV_TLV_PUBLIC_KEY, ctrl_ltpk, 32U, &plen));

        uint8_t acc_x[32], acc_info[128], acc_sig[64], sub_pt[256], sub_ct[272];
        assert(haus_hap_hkdf_sha512((const uint8_t *)"Pair-Setup-Accessory-Sign-Salt", 30U,
                                    srp.session_key, sizeof(srp.session_key),
                                    (const uint8_t *)"Pair-Setup-Accessory-Sign-Info", 30U, acc_x,
                                    32U));
        size_t aid_len = strlen(acc_id);
        memcpy(acc_info, acc_x, 32U);
        memcpy(acc_info + 32U, acc_id, aid_len);
        memcpy(acc_info + 32U + aid_len, acc_ltpk, 32U);
        assert(haus_hap_ed25519_sign(acc_ltsk, acc_info, 64U + aid_len, acc_sig));
        size_t slen = srv_tlv_append(sub_pt, sizeof(sub_pt), 0U, SRV_TLV_IDENTIFIER,
                                     (const uint8_t *)acc_id, aid_len);
        slen = srv_tlv_append(sub_pt, sizeof(sub_pt), slen, SRV_TLV_PUBLIC_KEY, acc_ltpk, 32U);
        slen = srv_tlv_append(sub_pt, sizeof(sub_pt), slen, SRV_TLV_SIGNATURE, acc_sig, 64U);
        memcpy(nonce + 4, "PS-Msg06", 8U);
        assert(haus_hap_aead_encrypt(enc_key, nonce, NULL, 0U, sub_pt, slen, sub_ct, sub_ct + slen));
        st = 0x06U;
        pos = srv_tlv_append(resp, sizeof(resp), 0U, SRV_TLV_STATE, &st, 1U);
        pos = srv_tlv_append(resp, sizeof(resp), pos, SRV_TLV_ENCRYPTED, sub_ct, slen + 16U);
        hap_srv_reply_tlv(cfd, resp, pos);
        close(cfd);
    }

    // Connections 3 & 4: Pair Verify + Session + Reconnect Pair Verify after session drop
    int val = 0;
    for (int conn = 0; conn < 2; ++conn) {
        int cfd = accept(cfg->lfd, NULL, NULL);
        assert(cfd >= 0);
        uint8_t req[512], resp[512], c_eph[32], s_sk[32], s_pk[32], shared[32], skey[32], nonce[12] = {0};
        size_t rlen = hap_srv_read_tlv(cfd, req, sizeof(req)), plen = 0U;
        assert(srv_tlv_read(req, rlen, SRV_TLV_PUBLIC_KEY, c_eph, 32U, &plen));
        assert(haus_hap_x25519_keygen(s_sk, s_pk) && haus_hap_x25519_shared(s_sk, c_eph, shared));
        assert(haus_hap_hkdf_sha512((const uint8_t *)"Pair-Verify-Encrypt-Salt", 24U, shared, 32U,
                                    (const uint8_t *)"Pair-Verify-Encrypt-Info", 24U, skey, 32U));
        size_t aid_len = strlen(acc_id);
        uint8_t info[128], sig[64], sub_pt[256], sub_ct[272];
        memcpy(info, s_pk, 32U);
        memcpy(info + 32U, acc_id, aid_len);
        memcpy(info + 32U + aid_len, c_eph, 32U);
        assert(haus_hap_ed25519_sign(acc_ltsk, info, 64U + aid_len, sig));
        size_t slen = srv_tlv_append(sub_pt, sizeof(sub_pt), 0U, SRV_TLV_IDENTIFIER,
                                     (const uint8_t *)acc_id, aid_len);
        slen = srv_tlv_append(sub_pt, sizeof(sub_pt), slen, SRV_TLV_SIGNATURE, sig, 64U);
        memcpy(nonce + 4, "PV-Msg02", 8U);
        assert(haus_hap_aead_encrypt(skey, nonce, NULL, 0U, sub_pt, slen, sub_ct, sub_ct + slen));
        uint8_t st = 0x02U;
        size_t pos = srv_tlv_append(resp, sizeof(resp), 0U, SRV_TLV_STATE, &st, 1U);
        pos = srv_tlv_append(resp, sizeof(resp), pos, SRV_TLV_PUBLIC_KEY, s_pk, 32U);
        pos = srv_tlv_append(resp, sizeof(resp), pos, SRV_TLV_ENCRYPTED, sub_ct, slen + 16U);
        hap_srv_reply_tlv(cfd, resp, pos);

        rlen = hap_srv_read_tlv(cfd, req, sizeof(req));
        uint8_t m3_enc[256], m3_pt[256], csig[64];
        size_t m3_len = 0U, csig_len = 0U;
        assert(srv_tlv_read(req, rlen, SRV_TLV_ENCRYPTED, m3_enc, sizeof(m3_enc), &m3_len));
        memcpy(nonce + 4, "PV-Msg03", 8U);
        assert(haus_hap_aead_decrypt(skey, nonce, NULL, 0U, m3_enc, m3_len - 16U,
                                     m3_enc + m3_len - 16U, m3_pt));
        assert(srv_tlv_read(m3_pt, m3_len - 16U, SRV_TLV_SIGNATURE, csig, 64U, &csig_len));
        size_t cid_len = strlen(ctrl_id);
        memcpy(info, c_eph, 32U);
        memcpy(info + 32U, ctrl_id, cid_len);
        memcpy(info + 32U + cid_len, s_pk, 32U);
        assert(haus_hap_ed25519_verify(ctrl_ltpk, info, 64U + cid_len, csig));
        st = 0x04U;
        pos = srv_tlv_append(resp, sizeof(resp), 0U, SRV_TLV_STATE, &st, 1U);
        hap_srv_reply_tlv(cfd, resp, pos);

        srv_sess_t srv_sess;
        memset(&srv_sess, 0, sizeof(srv_sess));
        srv_sess.fd = cfd;
        assert(haus_hap_hkdf_sha512((const uint8_t *)"Control-Salt", 12U, shared, 32U,
                                    (const uint8_t *)"Control-Read-Encryption-Key", 27U,
                                    srv_sess.tx_key, 32U));
        assert(haus_hap_hkdf_sha512((const uint8_t *)"Control-Salt", 12U, shared, 32U,
                                    (const uint8_t *)"Control-Write-Encryption-Key", 28U,
                                    srv_sess.rx_key, 32U));

        uint8_t hbuf[1024];
        int ops = conn == 0 ? 3 : 1;
        for (int op = 0; op < ops; ++op) {
            int n = srv_recv_http(&srv_sess, hbuf, sizeof(hbuf));
            assert(n > 0);
            char reply[256], body[128];
            if (strstr((char *)hbuf, "GET /characteristics")) {
                int blen = snprintf(body, sizeof(body),
                                    "{\"characteristics\":[{\"aid\":1,\"iid\":10,\"value\":%d}]}",
                                    val);
                snprintf(reply, sizeof(reply),
                         "HTTP/1.1 200 OK\r\nContent-Type: application/hap+json\r\n"
                         "Content-Length: %d\r\n\r\n%s",
                         blen, body);
            } else if (strstr((char *)hbuf, "\"value\":true")) {
                val = 1;
                snprintf(reply, sizeof(reply), "HTTP/1.1 204 No Content\r\n\r\n");
            } else {
                assert(strstr((char *)hbuf, "\"ev\":true") != NULL);
                snprintf(reply, sizeof(reply), "HTTP/1.1 204 No Content\r\n\r\n");
            }
            assert(srv_send(&srv_sess, (const uint8_t *)reply, strlen(reply)));
        }
        if (conn == 0) {
            const char *ebody = "{\"characteristics\":[{\"aid\":1,\"iid\":10,\"value\":0}]}";
            char evt[256];
            snprintf(evt, sizeof(evt),
                     "EVENT/1.0 200 OK\r\nContent-Type: application/hap+json\r\n"
                     "Content-Length: %zu\r\n\r\n%s",
                     strlen(ebody), ebody);
            assert(srv_send(&srv_sess, (const uint8_t *)evt, strlen(evt)));
        }
        shutdown(cfd, SHUT_WR);
        uint8_t drain[16];
        while (recv(cfd, drain, sizeof(drain), 0) > 0) {}
        close(cfd);
    }
    close(cfg->lfd);
    return NULL;
}

typedef struct {
    int ufd;
    haus_matter_fabric_t fabric;
} matter_srv_cfg_t;

static void *matter_ipv6_device(void *arg) {
    matter_srv_cfg_t *cfg = (matter_srv_cfg_t *)arg;
    uint8_t rx[512], tx[512], skey[32];
    uint32_t on_off = 0U, tx_ctr = 0U;
    uint16_t sid = 0U;
    for (int step = 0; step < 6; ++step) {
        struct sockaddr_in6 peer;
        socklen_t plen = sizeof(peer);
        ssize_t n = recvfrom(cfg->ufd, rx, sizeof(rx), 0, (struct sockaddr *)&peer, &plen);
        assert(n >= 10);
        uint8_t op = rx[2];
        uint16_t tlen = (uint16_t)rx[8] | ((uint16_t)rx[9] << 8);
        uint8_t resp_tlv[64];
        size_t rlen = 0U;
        if (op == 0x20U) {
            uint32_t passcode = 0U, node_id = 0U;
            assert(haus_matter_tlv_find_u32(rx + 10, tlen, 0U, &passcode) && passcode == 20202021U);
            assert(haus_matter_tlv_find_u32(rx + 10, tlen, 1U, &node_id) && node_id == 42U);
            rlen = haus_matter_tlv_put_u32(resp_tlv, sizeof(resp_tlv), 0U, 0U, 0U);
            memset(tx, 0, 10U);
            tx[2] = 0x21U;
            tx[8] = (uint8_t)rlen;
            memcpy(tx + 10, resp_tlv, rlen);
            assert(sendto(cfg->ufd, tx, 10U + rlen, 0, (struct sockaddr *)&peer, plen) ==
                   (ssize_t)(10U + rlen));
            continue;
        }
        sid = (uint16_t)rx[0] | ((uint16_t)rx[1] << 8);
        if (op == 0x30U) {
            uint8_t salt[18];
            uint64_t nid = 42ULL;
            for (unsigned i = 0; i < 8U; ++i) {
                salt[i] = (uint8_t)((cfg->fabric.fabric_id >> (i * 8U)) & 0xffU);
                salt[8U + i] = (uint8_t)((nid >> (i * 8U)) & 0xffU);
            }
            salt[16] = (uint8_t)(sid & 0xffU);
            salt[17] = (uint8_t)(sid >> 8);
            haus_hkdf_sha256(salt, sizeof(salt), cfg->fabric.fabric_secret, 32U,
                             (const uint8_t *)"haus.matter.case.v1", 19U, skey, 32U);
            rlen = haus_matter_tlv_put_u32(resp_tlv, sizeof(resp_tlv), 0U, 0U, 0U);
        } else if (op == HAUS_MATTER_IM_WRITE_REQ) {
            assert(haus_matter_tlv_find_u32(rx + 10, tlen, 3U, &on_off));
            rlen = haus_matter_tlv_put_u32(resp_tlv, sizeof(resp_tlv), 0U, 0U, 0U);
        } else if (op == HAUS_MATTER_IM_READ_REQ) {
            rlen = haus_matter_tlv_put_u32(resp_tlv, sizeof(resp_tlv), 0U, 3U, on_off);
        } else if (op == HAUS_MATTER_IM_INVOKE_REQ) {
            on_off = on_off ? 0U : 1U;
            rlen = haus_matter_tlv_put_u32(resp_tlv, sizeof(resp_tlv), 0U, 0U, 0U);
        } else if (op == HAUS_MATTER_IM_SUBSCRIBE_REQ) {
            rlen = haus_matter_tlv_put_u32(resp_tlv, sizeof(resp_tlv), 0U, 1U, 777U);
            rlen = haus_matter_tlv_put_u32(resp_tlv, sizeof(resp_tlv), rlen, 3U, on_off);
        }
        tx_ctr++;
        tx[0] = (uint8_t)(sid & 0xffU);
        tx[1] = (uint8_t)(sid >> 8);
        tx[2] = HAUS_MATTER_IM_STATUS_RESP;
        tx[3] = 0x01U;
        for (unsigned i = 0; i < 4U; ++i) tx[4U + i] = (uint8_t)((tx_ctr >> (i * 8U)) & 0xffU);
        tx[8] = (uint8_t)(rlen & 0xffU);
        tx[9] = (uint8_t)(rlen >> 8);
        memcpy(tx + 10, resp_tlv, rlen);
        uint8_t mac[32];
        haus_hmac_sha256(skey, 32U, tx, 10U + rlen, mac);
        memcpy(tx + 10U + rlen, mac, 16U);
        assert(sendto(cfg->ufd, tx, 26U + rlen, 0, (struct sockaddr *)&peer, plen) ==
               (ssize_t)(26U + rlen));
    }
    close(cfg->ufd);
    return NULL;
}

typedef struct {
    bool seen;
    int64_t val;
} hap_item_capture_t;

static void hap_capture_item(void *ctx, const haus_hap_item_t *item) {
    hap_item_capture_t *cap = (hap_item_capture_t *)ctx;
    if (item->aid == 1U && item->iid == 10U && item->has_value &&
        item->value.kind == HAUS_HAP_VALUE_INT) {
        cap->seen = true;
        cap->val = item->value.integer;
    }
}

int main(void) {
    haus_net_policy_t lo_pol;
    haus_net_policy_default(&lo_pol);
    lo_pol.allow_loopback = true;

    // 1. Live HomeKit HAP IP Controller E2E (Wrong PIN -> Pair Setup -> Persist -> Pair Verify -> R/W/EVENT -> Reconnect)
    uint16_t hap_port = 0U;
    hap_srv_cfg_t hcfg = {.lfd = listen_tcp_v4(&hap_port), .pin = "031-45-154"};
    pthread_t hap_thr;
    assert(pthread_create(&hap_thr, NULL, hap_accessory_server, &hcfg) == 0);
    haus_net_addr_t hap_addr = haus_addr_ipv4(127, 0, 0, 1, hap_port);
    haus_hap_identity_t me, me_reloaded;
    haus_hap_peer_t bad_peer, peer, peer_reloaded;
    haus_hap_error_t herr;
    uint8_t work[HAUS_HAP_WORK_BYTES];
    assert(haus_hap_identity_create("haus-ctrl-1", &me));
    assert(!haus_hap_pair_setup(&lo_pol, &hap_addr, &me, "999-99-999", NULL, work, sizeof(work),
                                &bad_peer, &herr) &&
           herr.fault == HAUS_HAP_ACCESSORY);
    assert(haus_hap_pair_setup(&lo_pol, &hap_addr, &me, "031-45-154", NULL, work, sizeof(work),
                               &peer, &herr));
    assert(strcmp(peer.id, "11:22:33:44:55:66") == 0);
    uint8_t iblob[HAUS_HAP_RECORD_MAX], pblob[HAUS_HAP_RECORD_MAX];
    size_t iblen = haus_hap_identity_encode(&me, iblob, sizeof(iblob));
    size_t pblen = haus_hap_peer_encode(&peer, pblob, sizeof(pblob));
    assert(iblen > 0U && haus_hap_identity_decode(iblob, iblen, &me_reloaded));
    assert(pblen > 0U && haus_hap_peer_decode(pblob, pblen, &peer_reloaded));

    haus_hap_session_t hsess;
    hap_item_capture_t ev_cap = {0}, rd_cap = {0};
    assert(haus_hap_pair_verify(&lo_pol, &hap_addr, &me_reloaded, &peer_reloaded, work,
                                sizeof(work), hap_capture_item, &ev_cap, &hsess, &herr));
    const uint64_t ids[1][2] = {{1U, 10U}};
    assert(haus_hap_read(&hsess, ids, 1U, hap_capture_item, &rd_cap, &herr) && rd_cap.seen &&
           rd_cap.val == 0);
    haus_hap_value_t yes = {.kind = HAUS_HAP_VALUE_BOOL, .flag = true};
    assert(haus_hap_write(&hsess, 1U, 10U, &yes, &herr));
    assert(haus_hap_subscribe(&hsess, 1U, 10U, true, &herr));
    assert(haus_hap_poll_event(&hsess, 2000U, &herr) && ev_cap.seen && ev_cap.val == 0);
    haus_hap_session_close(&hsess);

    // Reconnect recovery after disconnect using persisted credentials!
    rd_cap.seen = false;
    assert(haus_hap_pair_verify(&lo_pol, &hap_addr, &me_reloaded, &peer_reloaded, work,
                                sizeof(work), hap_capture_item, &ev_cap, &hsess, &herr));
    assert(haus_hap_read(&hsess, ids, 1U, hap_capture_item, &rd_cap, &herr) && rd_cap.seen &&
           rd_cap.val == 1);
    haus_hap_session_close(&hsess);
    pthread_join(hap_thr, NULL);

    // 2. Live IPv6 Matter Controller E2E (Fabric persistence + On-Network Comm + CASE + R/W/Invoke/Subscribe)
    int ufd = socket(AF_INET6, SOCK_DGRAM, 0);
    assert(ufd >= 0);
    struct sockaddr_in6 sin6;
    memset(&sin6, 0, sizeof(sin6));
    sin6.sin6_family = AF_INET6;
    sin6.sin6_addr = in6addr_loopback;
    assert(bind(ufd, (struct sockaddr *)&sin6, sizeof(sin6)) == 0);
    socklen_t s6len = sizeof(sin6);
    assert(getsockname(ufd, (struct sockaddr *)&sin6, &s6len) == 0);
    uint16_t mat_port = ntohs(sin6.sin6_port);

    uint8_t fseed[32];
    memset(fseed, 0x5a, sizeof(fseed));
    haus_matter_fabric_t fabric, f_reloaded;
    assert(haus_matter_fabric_create(&fabric, 0x11223344ULL, 1ULL, fseed));
    uint8_t fblob[128];
    size_t fblen = haus_matter_fabric_serialize(&fabric, fblob, sizeof(fblob));
    assert(fblen > 0U && haus_matter_fabric_deserialize(fblob, fblen, &f_reloaded));

    matter_srv_cfg_t mcfg = {.ufd = ufd, .fabric = f_reloaded};
    pthread_t mat_thr;
    assert(pthread_create(&mat_thr, NULL, matter_ipv6_device, &mcfg) == 0);

    uint8_t lo6[16] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1};
    haus_net_addr_t mat_addr = haus_addr_ipv6(lo6, 0U, mat_port);
    haus_comm_pool_t cpool;
    haus_comm_pool_init(&cpool);
    haus_matter_session_t msess;
    assert(haus_matter_commission_on_network(&lo_pol, &mat_addr, &f_reloaded, 20202021U, 42ULL,
                                             &cpool, &msess));
    for (size_t i = 0; i < HAUS_COMM_POOL_SLOTS; ++i) assert(cpool.in_use[i] == 0U);
    assert(haus_matter_write_attr(&lo_pol, &msess, 1U, 0x0006U, 0x0000U, 1U));
    uint32_t mval = 0U, mstat = 99U;
    assert(haus_matter_read_attr(&lo_pol, &msess, 1U, 0x0006U, 0x0000U, &mval) && mval == 1U);
    assert(haus_matter_invoke_cmd(&lo_pol, &msess, 1U, 0x0006U, 0x0002U, 0U, &mstat) && mstat == 0U);
    assert(haus_matter_subscribe_attr(&lo_pol, &msess, 1U, 0x0006U, 0x0000U, 1U, 60U, &mval) &&
           msess.subscribed && msess.subscription_id == 777U && mval == 0U);
    pthread_join(mat_thr, NULL);

    // RFC 7748 and RFC 8032 vectors through the pairing ABI and its platform (OpenSSL here; the
    // ESP adapters, mbedTLS and libsodium, meet the same vectors in packages/native's crypto test).
    {
        // RFC 7748 §6.1 X25519 test vector:
        const uint8_t alice_sk[32] = {0x77, 0x07, 0x6d, 0x0a, 0x73, 0x18, 0xa5, 0x7d,
                                      0x3c, 0x16, 0xc1, 0x72, 0x51, 0xb2, 0x66, 0x45,
                                      0xdf, 0x4c, 0x2f, 0x87, 0xeb, 0xc0, 0x99, 0x2a,
                                      0xb1, 0x77, 0xfb, 0xa5, 0x1d, 0xb9, 0x2c, 0x2a};
        const uint8_t exp_alice_pk[32] = {0x85, 0x20, 0xf0, 0x09, 0x89, 0x30, 0xa7, 0x54,
                                          0x74, 0x8b, 0x7d, 0xdc, 0xb4, 0x3e, 0xf7, 0x5a,
                                          0x0d, 0xbf, 0x3a, 0x0d, 0x26, 0x38, 0x1a, 0xf4,
                                          0xeb, 0xa4, 0xa9, 0x8e, 0xaa, 0x9b, 0x4e, 0x6a};
        uint8_t got_pk[32];
        assert(haus_platform_x25519_public(got_pk, alice_sk));
        assert(memcmp(got_pk, exp_alice_pk, 32U) == 0);

        uint8_t peer_sk[32], peer_pk[32], s_a[32], s_b[32];
        assert(haus_hap_x25519_keygen(peer_sk, peer_pk));
        assert(haus_hap_x25519_shared(alice_sk, peer_pk, s_a));
        assert(haus_hap_x25519_shared(peer_sk, got_pk, s_b));
        assert(memcmp(s_a, s_b, 32U) == 0);

        // RFC 8032 §7.1 TEST 1 (empty message):
        const uint8_t rfc_seed[32] = {0x9d, 0x61, 0xb1, 0x9d, 0xef, 0xfd, 0x5a, 0x60,
                                      0xba, 0x84, 0x4a, 0xf4, 0x92, 0xec, 0x2c, 0xc4,
                                      0x44, 0x49, 0xc5, 0x69, 0x7b, 0x32, 0x69, 0x19,
                                      0x70, 0x3b, 0xac, 0x03, 0x1c, 0xae, 0x7f, 0x60};
        const uint8_t rfc_pk[32] = {0xd7, 0x5a, 0x98, 0x01, 0x82, 0xb1, 0x0a, 0xb7,
                                    0xd5, 0x4b, 0xfe, 0xd3, 0xc9, 0x64, 0x07, 0x3a,
                                    0x0e, 0xe1, 0x72, 0xf3, 0xda, 0xa6, 0x23, 0x25,
                                    0xaf, 0x02, 0x1a, 0x68, 0xf7, 0x07, 0x51, 0x1a};
        const uint8_t rfc_sig[64] = {
            0xe5, 0x56, 0x43, 0x00, 0xc3, 0x60, 0xac, 0x72, 0x90, 0x86, 0xe2, 0xcc, 0x80,
            0x6e, 0x82, 0x8a, 0x84, 0x87, 0x7f, 0x1e, 0xb8, 0xe5, 0xd9, 0x74, 0xd8, 0x73,
            0xe0, 0x65, 0x22, 0x49, 0x01, 0x55, 0x5f, 0xb8, 0x82, 0x15, 0x90, 0xa3, 0x3b,
            0xac, 0xc6, 0x1e, 0x39, 0x70, 0x1c, 0xf9, 0xb4, 0x6b, 0xd2, 0x5b, 0xf5, 0xf0,
            0x59, 0x5b, 0xbe, 0x24, 0x65, 0x51, 0x41, 0x43, 0x8e, 0x7a, 0x10, 0x0b};
        uint8_t ed_pk[32], ed_sig[64];
        assert(haus_platform_ed25519_public(ed_pk, rfc_seed));
        assert(memcmp(ed_pk, rfc_pk, 32U) == 0);
        assert(haus_hap_ed25519_sign(rfc_seed, (const uint8_t *)"", 0U, ed_sig));
        assert(memcmp(ed_sig, rfc_sig, 64U) == 0);
        assert(haus_hap_ed25519_verify(ed_pk, (const uint8_t *)"", 0U, ed_sig));

        // A HAP-sized message, then a tampered signature.
        const char *msg = "Pair-Verify-Cross-Interop-Haus-ESP32";
        uint8_t k_seed[32], k_pk[32], sig[64];
        assert(haus_hap_ed25519_keygen(k_seed, k_pk));
        assert(haus_hap_ed25519_sign(k_seed, (const uint8_t *)msg, strlen(msg), sig));
        assert(haus_hap_ed25519_verify(k_pk, (const uint8_t *)msg, strlen(msg), sig));
        sig[0] ^= 0x01U;
        assert(!haus_hap_ed25519_verify(k_pk, (const uint8_t *)msg, strlen(msg), sig));
    }

    printf("E2E HAP+Matter passed: HAP IP (SRP-6a + PV + R/W/EVENT + Reconnect), RFC7748/8032 X25519+Ed25519, Matter IPv6\n");
    return 0;
}
