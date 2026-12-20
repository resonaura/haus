/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

/*
 * Disposable in-emulator ESP32-WROOM-32 hybrid PQ pairing + concurrent WSS + automation
 * responsiveness probe (Phase 78 Wave 2F.2). Never compiled into shipping firmware.
 */

#include "esp_tls.h"
#include "haus/crypto/pairing.h"
#include "haus/crypto/pq.h"
#include "haus/crypto/sha256.h"
#include "mbedtls/base64.h"

static atomic_uint pq_probe_alloc_fails;
static atomic_bool pq_probe_auto_stop;
static atomic_uint pq_probe_auto_ticks;
static atomic_uint pq_probe_max_lock_ms;

static void pq_probe_alloc_failed(size_t bytes, uint32_t caps, const char *where) {
    (void)bytes;
    (void)caps;
    (void)where;
    atomic_fetch_add(&pq_probe_alloc_fails, 1U);
}

static void pq_auto_responsiveness_task(void *arg) {
    (void)arg;
    while (!atomic_load(&pq_probe_auto_stop)) {
        const int64_t t0 = esp_timer_get_time();
        xSemaphoreTake(g_hub_lock, portMAX_DELAY);
        const uint32_t wait_ms = (uint32_t)((esp_timer_get_time() - t0) / 1000LL);
        (void)haus_auto_tick(&g_hub->automations);
        xSemaphoreGive(g_hub_lock);
        uint32_t prev = atomic_load(&pq_probe_max_lock_ms);
        while (wait_ms > prev && !atomic_compare_exchange_weak(&pq_probe_max_lock_ms, &prev, wait_ms)) {}
        atomic_fetch_add(&pq_probe_auto_ticks, 1U);
        vTaskDelay(pdMS_TO_TICKS(50));
    }
    vTaskDelete(NULL);
}

static void pq_report(const char *step, int status, int64_t t0) {
    const uint32_t caps = MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT;
    haus_pq_mem_stats_t pqm;
    haus_pq_mem_stats_get(&pqm);
    xSemaphoreTake(g_http.ws_lock, portMAX_DELAY);
    const uint32_t wstack = g_http.requests[0].stack_free;
    xSemaphoreGive(g_http.ws_lock);
    printf("pqprobe step=%s status=%d elapsed_ms=%u free=%u min=%u largest=%u worker_stack=%u "
           "pq_active=%u pq_peak=%u auto_ticks=%u max_lock_ms=%u alloc_failed=%u\n",
           step, status, (unsigned)((esp_timer_get_time() - t0) / 1000LL),
           (unsigned)heap_caps_get_free_size(caps), (unsigned)heap_caps_get_minimum_free_size(caps),
           (unsigned)heap_caps_get_largest_free_block(caps), (unsigned)wstack,
           (unsigned)pqm.active_bytes, (unsigned)pqm.peak_bytes,
           (unsigned)atomic_load(&pq_probe_auto_ticks), (unsigned)atomic_load(&pq_probe_max_lock_ms),
           (unsigned)atomic_load(&pq_probe_alloc_fails));
}

static bool pq_json_str(const char *json, const char *key, char *out, size_t cap) {
    char pat[48];
    snprintf(pat, sizeof pat, "\"%s\":\"", key);
    const char *p = strstr(json, pat);
    if (!p) return false;
    p += strlen(pat);
    size_t n = 0U;
    while (*p && *p != '"') {
        if (*p == '\\' && p[1] == 'n') {
            if (n + 1U >= cap) return false;
            out[n++] = '\n';
            p += 2;
        } else if (*p == '\\' && p[1] == 'u' && p[2] == '0' && p[3] == '0' && p[4] == '0' &&
                   (p[5] == 'a' || p[5] == 'A')) {
            if (n + 1U >= cap) return false;
            out[n++] = '\n';
            p += 6;
        } else if (*p == '\\' && p[1]) {
            if (n + 1U >= cap) return false;
            out[n++] = p[1];
            p += 2;
        } else {
            if (n + 1U >= cap) return false;
            out[n++] = *p++;
        }
    }
    out[n] = '\0';
    return *p == '"';
}

static bool pq_pem_decode_tail(const char *pem, uint8_t *out, size_t raw_len, size_t prefix_len) {
    const char *s = strstr(pem, "-----BEGIN PUBLIC KEY-----");
    if (!s) return false;
    s = strchr(s, '\n');
    if (!s) return false;
    ++s;
    const char *e = strstr(s, "-----END PUBLIC KEY-----");
    if (!e) return false;
    const size_t bcap = (size_t)(e - s) + 1U;
    uint8_t *clean = (uint8_t *)malloc(bcap);
    uint8_t *der = (uint8_t *)malloc(prefix_len + raw_len + 16U);
    if (!clean || !der) {
        free(clean);
        free(der);
        return false;
    }
    size_t clen = 0U;
    for (const char *p = s; p < e; ++p)
        if (*p != '\n' && *p != '\r' && *p != ' ') clean[clen++] = (uint8_t)*p;
    size_t dlen = 0U;
    bool ok = mbedtls_base64_decode(der, prefix_len + raw_len + 16U, &dlen, clean, clen) == 0 &&
              dlen == prefix_len + raw_len;
    if (ok) memcpy(out, der + prefix_len, raw_len);
    free(clean);
    free(der);
    return ok;
}

static bool pq_pem_encode_json(const uint8_t *prefix, size_t plen, const uint8_t *raw, size_t rlen,
                               char *out, size_t cap) {
    uint8_t *der = (uint8_t *)malloc(plen + rlen);
    size_t b64cap = ((plen + rlen + 2U) / 3U) * 4U + 8U;
    uint8_t *b64 = (uint8_t *)malloc(b64cap);
    if (!der || !b64) {
        free(der);
        free(b64);
        return false;
    }
    memcpy(der, prefix, plen);
    memcpy(der + plen, raw, rlen);
    size_t blen = 0U;
    bool ok = mbedtls_base64_encode(b64, b64cap, &blen, der, plen + rlen) == 0;
    if (ok) {
        size_t pos = 0U;
        pos += (size_t)snprintf(out + pos, cap - pos, "-----BEGIN PUBLIC KEY-----\\n");
        for (size_t i = 0U; i < blen && pos + 80U < cap; i += 64U) {
            size_t chunk = blen - i > 64U ? 64U : blen - i;
            memcpy(out + pos, b64 + i, chunk);
            pos += chunk;
            out[pos++] = '\\';
            out[pos++] = 'n';
        }
        pos += (size_t)snprintf(out + pos, cap - pos, "-----END PUBLIC KEY-----");
        ok = pos + 1U < cap;
    }
    free(der);
    free(b64);
    return ok;
}

static void pq_sha_lp(haus_sha256_ctx_t *ctx, const uint8_t *data, size_t len) {
    uint8_t be[4] = {(uint8_t)(len >> 24), (uint8_t)(len >> 16), (uint8_t)(len >> 8), (uint8_t)len};
    haus_sha256_update(ctx, be, 4U);
    if (len > 0U) haus_sha256_update(ctx, data, len);
}

static int pq_http_post(esp_tls_cfg_t *cfg, const char *path, const char *body, size_t body_len,
                        char *resp_out, size_t resp_cap) {
    esp_tls_t *peer = esp_tls_init();
    if (!peer) return -1;
    if (esp_tls_conn_new_sync("127.0.0.1", 9, HAUS_NANO_HTTPS_PORT, cfg, peer) != 1) {
        esp_tls_conn_destroy(peer);
        return -2;
    }
    char hdr[256];
    int hlen = snprintf(hdr, sizeof hdr,
                        "POST %s HTTP/1.1\r\nHost: %s\r\nContent-Type: application/json\r\n"
                        "Content-Length: %u\r\nConnection: close\r\n\r\n",
                        path, g_hub->auth.identity.hub_id, (unsigned)body_len);
    bool ok = hlen > 0 && esp_tls_conn_write(peer, hdr, (size_t)hlen) == hlen;
    size_t sent = 0U;
    while (ok && sent < body_len) {
        int w = esp_tls_conn_write(peer, body + sent, body_len - sent);
        if (w <= 0) {
            ok = false;
            break;
        }
        sent += (size_t)w;
    }
    int status = -3;
    if (ok) {
        size_t got = 0U, expected_total = 0U;
        while (got + 1U < resp_cap) {
            int r = esp_tls_conn_read(peer, resp_out + got, resp_cap - 1U - got);
            if (r <= 0) break;
            got += (size_t)r;
            resp_out[got] = '\0';
            if (expected_total == 0U) {
                const char *hdr_end = strstr(resp_out, "\r\n\r\n");
                if (hdr_end) {
                    const char *cl = strstr(resp_out, "Content-Length:");
                    if (cl && cl < hdr_end) {
                        expected_total = (size_t)(hdr_end - resp_out) + 4U + (size_t)atoi(cl + 15);
                    }
                }
            }
            if (expected_total > 0U && got >= expected_total) break;
        }
        resp_out[got] = '\0';
        if (strncmp(resp_out, "HTTP/1.1 ", 9U) == 0) status = atoi(resp_out + 9);
    }
    esp_tls_conn_destroy(peer);
    return status;
}

typedef struct {
    const char *body;
    size_t body_len;
    haus_api_response_t *res;
    SemaphoreHandle_t done;
    uint32_t stack_free;
} pq_complete_job_t;

static void pq_complete_worker_task(void *arg) {
    pq_complete_job_t *job = (pq_complete_job_t *)arg;
    haus_api_request_t req;
    memset(&req, 0, sizeof(req));
    req.method = "POST";
    req.path = "/api/auth/pq/complete";
    req.body = job->body;
    req.body_len = job->body_len;
    xSemaphoreTake(g_hub_lock, portMAX_DELAY);
    haus_api_handle(g_hub, &req, job->res, (uint64_t)(esp_timer_get_time() / 1000LL));
    xSemaphoreGive(g_hub_lock);
    job->stack_free = uxTaskGetStackHighWaterMark(NULL);
    xSemaphoreGive(job->done);
    vTaskDelete(NULL);
}

static void probe_pq_session(void *arg) {
    (void)arg;
    ESP_ERROR_CHECK(heap_caps_register_failed_alloc_callback(pq_probe_alloc_failed));
    const int64_t t_boot = esp_timer_get_time();
    pq_report("idle", 0, t_boot);

    // Start background automation responsiveness monitor while PQ pairing runs.
    atomic_store(&pq_probe_auto_stop, false);
    atomic_store(&pq_probe_auto_ticks, 0U);
    atomic_store(&pq_probe_max_lock_ms, 0U);
    xTaskCreate(pq_auto_responsiveness_task, "pq-auto", 3072, NULL, 4, NULL);

    esp_tls_cfg_t cfg = {
        .cacert_buf = g_http.tls.cert_der,
        .cacert_bytes = g_http.tls.cert_len,
        .common_name = g_hub->auth.identity.hub_id,
        .timeout_ms = 12000,
    };

    // 1. Live POST /api/auth/pq/offer over TLS!
    char *resp = (char *)calloc(1U, 7168U);
    const int64_t t_offer = esp_timer_get_time();
    int st_offer = resp ? pq_http_post(&cfg, "/api/auth/pq/offer", "{}", 2U, resp, 7168U) : -9;
    pq_report("pq_offer", st_offer, t_offer);

    int st_complete = -9;
    if (st_offer == 200) {
        const char *jbody = strstr(resp, "\r\n\r\n");
        jbody = jbody ? jbody + 4 : resp;
        char hub_nonce_hex[68] = {0}, hub_id[64] = {0}, home_id[64] = {0};
        char *hub_x_pem = (char *)calloc(1U, 180U);
        char *hub_kem_pem = (char *)calloc(1U, 2048U);
        uint8_t *hub_kem_pk = (uint8_t *)malloc(HAUS_PQ_MLKEM768_PK_BYTES);
        bool parsed = hub_x_pem && hub_kem_pem && hub_kem_pk &&
                      pq_json_str(jbody, "hubNonceHex", hub_nonce_hex, sizeof hub_nonce_hex) &&
                      pq_json_str(jbody, "hubId", hub_id, sizeof hub_id) &&
                      pq_json_str(jbody, "homeId", home_id, sizeof home_id) &&
                      pq_json_str(jbody, "x25519PublicPem", hub_x_pem, 180U) &&
                      pq_json_str(jbody, "mlkemPublicPem", hub_kem_pem, 2048U) &&
                      pq_pem_decode_tail(hub_kem_pem, hub_kem_pk, HAUS_PQ_MLKEM768_PK_BYTES, 22U);
        free(resp);
        resp = NULL;

        if (parsed) {
            uint8_t cli_x_sk[32], cli_x_pub[32], cli_ed_sk[32], cli_ed_pub[32], cli_dsa_seed[32], kem_ss[32];
            uint8_t cli_nonce[32];
            char cli_nonce_hex[65] = {0};
            uint8_t *kem_ct = (uint8_t *)malloc(HAUS_PQ_MLKEM768_CT_BYTES);
            uint8_t *cli_dsa_pk = (uint8_t *)malloc(HAUS_PQ_MLDSA65_PK_BYTES);
            uint8_t *cli_dsa_sk = (uint8_t *)malloc(HAUS_PQ_MLDSA65_SK_BYTES);
            uint8_t *dsa_sig = (uint8_t *)malloc(HAUS_PQ_MLDSA65_SIG_BYTES);
            uint8_t ed_sig[64];
            esp_fill_random(cli_dsa_seed, sizeof cli_dsa_seed);
            esp_fill_random(cli_nonce, sizeof cli_nonce);
            static const char hex[] = "0123456789abcdef";
            for (size_t i = 0U; i < 32U; ++i) {
                cli_nonce_hex[i * 2U] = hex[cli_nonce[i] >> 4];
                cli_nonce_hex[i * 2U + 1U] = hex[cli_nonce[i] & 15U];
            }
            bool crypto_ok = kem_ct && cli_dsa_pk && cli_dsa_sk && dsa_sig &&
                             haus_hap_x25519_keygen(cli_x_sk, cli_x_pub) &&
                             haus_hap_ed25519_keygen(cli_ed_sk, cli_ed_pub) &&
                             haus_pq_mlkem768_encaps(kem_ct, kem_ss, hub_kem_pk) &&
                             haus_pq_mldsa65_keypair_derand(cli_dsa_pk, cli_dsa_sk, cli_dsa_seed);
            free(hub_kem_pk);
            hub_kem_pk = NULL;

            if (crypto_ok) {
                static const uint8_t kXPref[12] = {0x30,0x2a,0x30,0x05,0x06,0x03,0x2b,0x65,0x6e,0x03,0x21,0x00};
                static const uint8_t kEdPref[12] = {0x30,0x2a,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x03,0x21,0x00};
                static const uint8_t kDsaPref[22] = {0x30,0x82,0x07,0xb2,0x30,0x0b,0x06,0x09,0x60,0x86,0x48,
                                                     0x01,0x65,0x03,0x04,0x03,0x12,0x03,0x82,0x07,0xa1,0x00};
                uint8_t *ct_b64 = (uint8_t *)malloc(1600U);
                char *cli_x_pem = (char *)malloc(180U);
                char *cli_x_raw = (char *)malloc(180U);
                size_t ct_b64_n = 0U;
                bool enc1 = ct_b64 && cli_x_pem && cli_x_raw &&
                            mbedtls_base64_encode(ct_b64, 1600U, &ct_b64_n, kem_ct, HAUS_PQ_MLKEM768_CT_BYTES) == 0 &&
                            pq_pem_encode_json(kXPref, 12U, cli_x_pub, 32U, cli_x_pem, 180U);
                free(kem_ct); kem_ct = NULL;
                if (enc1) {
                    ct_b64[ct_b64_n] = 0;
                    // Build unescaped PEM for transcript (replace "\\n" with '\n').
                    size_t rn = 0U;
                    for (const char *p = cli_x_pem; *p && rn + 1U < 180U; ) {
                        if (p[0] == '\\' && p[1] == 'n') { cli_x_raw[rn++] = '\n'; p += 2; }
                        else cli_x_raw[rn++] = *p++;
                    }
                    cli_x_raw[rn] = '\0';
                    // Canonical haus-pq-v1 transcript matching apps/hub/src/auth/pq-pairing.ts!
                    haus_sha256_ctx_t tr;
                    haus_sha256_init(&tr);
                    const char *tag = "HAUS-PQ-PAIRING-TRANSCRIPT-V1";
                    const char *suite = "haus-pq-v1:x25519+mlkem768:ed25519+mldsa65";
                    const char *cid = "emu-pq-client";
                    pq_sha_lp(&tr, (const uint8_t *)tag, strlen(tag));
                    pq_sha_lp(&tr, (const uint8_t *)suite, strlen(suite));
                    pq_sha_lp(&tr, (const uint8_t *)hub_id, strlen(hub_id));
                    pq_sha_lp(&tr, (const uint8_t *)home_id, strlen(home_id));
                    pq_sha_lp(&tr, (const uint8_t *)cid, strlen(cid));
                    pq_sha_lp(&tr, (const uint8_t *)hub_nonce_hex, strlen(hub_nonce_hex));
                    pq_sha_lp(&tr, (const uint8_t *)cli_nonce_hex, strlen(cli_nonce_hex));
                    pq_sha_lp(&tr, (const uint8_t *)hub_x_pem, strlen(hub_x_pem));
                    pq_sha_lp(&tr, (const uint8_t *)cli_x_raw, strlen(cli_x_raw));
                    pq_sha_lp(&tr, (const uint8_t *)hub_kem_pem, strlen(hub_kem_pem));
                    pq_sha_lp(&tr, ct_b64, ct_b64_n);
                    uint8_t tr_hash[32];
                    haus_sha256_final(&tr, tr_hash);
                    free(cli_x_raw); cli_x_raw = NULL;
                    free(hub_x_pem); hub_x_pem = NULL;
                    free(hub_kem_pem); hub_kem_pem = NULL;

                    crypto_ok = haus_hap_ed25519_sign(cli_ed_sk, tr_hash, sizeof tr_hash, ed_sig) &&
                                haus_pq_mldsa65_sign(dsa_sig, tr_hash, sizeof tr_hash, cli_dsa_sk);
                    free(cli_dsa_sk); cli_dsa_sk = NULL;

                    uint8_t *ed_b64 = (uint8_t *)malloc(128U);
                    uint8_t *dsa_b64 = (uint8_t *)malloc(4600U);
                    char *cli_ed_pem = (char *)malloc(180U);
                    char *cli_dsa_pem = (char *)malloc(2900U);
                    char *req_body = (char *)malloc(11800U);
                    size_t ed_b64_n = 0U, dsa_b64_n = 0U;
                    bool enc2 = crypto_ok && ed_b64 && dsa_b64 && cli_ed_pem && cli_dsa_pem && req_body &&
                                mbedtls_base64_encode(ed_b64, 128U, &ed_b64_n, ed_sig, 64U) == 0 &&
                                mbedtls_base64_encode(dsa_b64, 4600U, &dsa_b64_n, dsa_sig, HAUS_PQ_MLDSA65_SIG_BYTES) == 0 &&
                                pq_pem_encode_json(kEdPref, 12U, cli_ed_pub, 32U, cli_ed_pem, 180U) &&
                                pq_pem_encode_json(kDsaPref, 22U, cli_dsa_pk, HAUS_PQ_MLDSA65_PK_BYTES, cli_dsa_pem, 2900U);
                    free(cli_dsa_pk); cli_dsa_pk = NULL;
                    free(dsa_sig); dsa_sig = NULL;

                    if (enc2) {
                        ed_b64[ed_b64_n] = 0; dsa_b64[dsa_b64_n] = 0;
                        int blen = snprintf(req_body, 11800U,
                            "{\"suite\":\"%s\",\"clientId\":\"%s\",\"clientName\":\"%s\",\"clientNonceHex\":\"%s\","
                            "\"setupPop\":\"%s\",\"x25519PublicPem\":\"%s\",\"mlkemCiphertextB64\":\"%s\","
                            "\"clientEd25519PublicPem\":\"%s\",\"clientMldsaPublicPem\":\"%s\","
                            "\"ed25519SignatureB64\":\"%s\",\"mldsaSignatureB64\":\"%s\"}",
                            suite, cid, cid, cli_nonce_hex, g_hub->auth.identity.setup_pop,
                            cli_x_pem, (const char *)ct_b64, cli_ed_pem, cli_dsa_pem,
                            (const char *)ed_b64, (const char *)dsa_b64);
                        free(ct_b64); free(ed_b64); free(dsa_b64);
                        free(cli_x_pem); free(cli_ed_pem); free(cli_dsa_pem);
                        ct_b64 = ed_b64 = dsa_b64 = NULL;
                        cli_x_pem = cli_ed_pem = cli_dsa_pem = NULL;

                        // Run server-side POST /api/auth/pq/complete on an identical 8192 B worker task
                        // (without a second in-process loopback TLS client double-counting WROOM RAM).
                        haus_api_response_t *cres = (haus_api_response_t *)calloc(1U, sizeof(*cres));
                        SemaphoreHandle_t done = xSemaphoreCreateBinary();
                        pq_complete_job_t job = {.body = req_body, .body_len = (size_t)blen, .res = cres, .done = done};
                        const int64_t t_comp = esp_timer_get_time();
                        if (blen > 0 && cres && done &&
                            xTaskCreate(pq_complete_worker_task, "pq-comp", 10240U, &job, 4, NULL) == pdPASS) {
                            xSemaphoreTake(done, portMAX_DELAY);
                            st_complete = cres->status;
                        }
                        if (done) vSemaphoreDelete(done);
                        pq_report("pq_complete", st_complete, t_comp);
                        printf("pqprobe complete_worker_stack=%u complete_has_proof=%d complete_has_session=%d\n",
                               (unsigned)job.stack_free,
                               (cres && strstr(cres->body, "sessionKeyProofHex") != NULL) ? 1 : 0,
                               (cres && strstr(cres->body, "sessionToken") != NULL) ? 1 : 0);
                        free(cres);
                        free(req_body); req_body = NULL;
                    } else {
                        free(ed_b64); free(dsa_b64); free(cli_ed_pem); free(cli_dsa_pem); free(req_body);
                    }
                }
                free(ct_b64); free(cli_x_pem); free(cli_x_raw);
            }
            free(kem_ct); free(cli_dsa_pk); free(cli_dsa_sk); free(dsa_sig);
        }
        free(hub_x_pem); free(hub_kem_pem); free(hub_kem_pk);
    }
    free(resp);
    atomic_store(&pq_probe_auto_stop, true);
    vTaskDelay(pdMS_TO_TICKS(200));
    pq_report("done", st_offer == 200 && st_complete == 200 ? 0 : 1, t_boot);
    vTaskDelete(NULL);
}
