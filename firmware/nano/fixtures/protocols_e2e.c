/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include <assert.h>
#include <netinet/in.h>
#include <openssl/evp.h>
#include <openssl/ssl.h>
#include <openssl/x509.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#include "net/http.h"
#include "net/mdns.h"
#include "net/mqtt.h"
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
    SSL_CTX *ctx;
    SSL *ssl;
} ossl_client_t;

static int ossl_connect(void *ctx, int fd, const char *sni) {
    ossl_client_t *c = (ossl_client_t *)ctx;
    c->ssl = SSL_new(c->ctx);
    if (!c->ssl) return -1;
    SSL_set_fd(c->ssl, fd);
    if (sni && sni[0]) (void)SSL_set_tlsext_host_name(c->ssl, sni);
    return SSL_connect(c->ssl) == 1 ? 0 : -1;
}

static int ossl_send(void *ctx, const uint8_t *buf, size_t len) {
    return SSL_write(((ossl_client_t *)ctx)->ssl, buf, (int)len);
}

static int ossl_recv(void *ctx, uint8_t *buf, size_t len) {
    return SSL_read(((ossl_client_t *)ctx)->ssl, buf, (int)len);
}

static void ossl_close(void *ctx) {
    ossl_client_t *c = (ossl_client_t *)ctx;
    if (c->ssl) {
        SSL_shutdown(c->ssl);
        SSL_free(c->ssl);
        c->ssl = NULL;
    }
}

static void make_ephemeral_tls(SSL_CTX **srv_out, SSL_CTX **cli_out) {
    EVP_PKEY *pkey = EVP_EC_gen("P-256");
    assert(pkey != NULL);
    X509 *cert = X509_new();
    assert(cert != NULL);
    ASN1_INTEGER_set(X509_get_serialNumber(cert), 1);
    X509_gmtime_adj(X509_getm_notBefore(cert), -60);
    X509_gmtime_adj(X509_getm_notAfter(cert), 3600);
    X509_set_pubkey(cert, pkey);
    /* OpenSSL 4 returns a const subject name; build one instead so 3.0 through 4.x compile. */
    X509_NAME *name = X509_NAME_new();
    assert(name != NULL);
    assert(X509_NAME_add_entry_by_txt(name, "CN", MBSTRING_ASC, (const unsigned char *)"haus.local", -1, -1, 0) == 1);
    assert(X509_set_subject_name(cert, name) == 1);
    assert(X509_set_issuer_name(cert, name) == 1);
    X509_NAME_free(name);
    assert(X509_sign(cert, pkey, EVP_sha256()) > 0);

    SSL_CTX *sctx = SSL_CTX_new(TLS_server_method());
    SSL_CTX *cctx = SSL_CTX_new(TLS_client_method());
    assert(sctx && cctx);
    assert(SSL_CTX_use_certificate(sctx, cert) == 1);
    assert(SSL_CTX_use_PrivateKey(sctx, pkey) == 1);
    assert(X509_STORE_add_cert(SSL_CTX_get_cert_store(cctx), cert) == 1);
    SSL_CTX_set_verify(cctx, SSL_VERIFY_PEER, NULL);
    X509_free(cert);
    EVP_PKEY_free(pkey);
    *srv_out = sctx;
    *cli_out = cctx;
}

static void *http_device_server(void *arg) {
    int lfd = *(int *)arg;
    for (int req_i = 0; req_i < 5; ++req_i) {
        int cfd = accept(lfd, NULL, NULL);
        if (cfd < 0) break;
        char buf[1024];
        size_t got = 0U;
        while (got + 1U < sizeof(buf)) {
            ssize_t n = recv(cfd, buf + got, sizeof(buf) - 1U - got, 0);
            if (n <= 0) break;
            got += (size_t)n;
            buf[got] = '\0';
            char *sep = strstr(buf, "\r\n\r\n");
            if (sep) {
                char *cl = strstr(buf, "Content-Length:");
                size_t need = cl ? (size_t)strtoul(cl + 15U, NULL, 10) : 0U;
                if (got >= (size_t)(sep + 4 - buf) + need) break;
            }
        }
        if (got > 0U) {
            const char *body = "{}";
            if (strstr(buf, "GET /json/info ")) {
                body = "{\"ver\":\"0.14.4\",\"name\":\"DeskStrip\",\"mac\":\"aabbccddeeff\"}";
            } else if (strstr(buf, "POST /json/state ")) {
                assert(strstr(buf, "\"on\":true") != NULL && strstr(buf, "\"bri\":180") != NULL);
                body = "{\"success\":true}";
            } else if (strstr(buf, "GET /relay/0?turn=on ")) {
                body = "{\"ison\":true,\"has_timer\":false}";
            } else if (strstr(buf, "GET /rpc/Shelly.GetDeviceInfo ")) {
                body = "{\"id\":\"shellyplus1-112233\",\"mac\":\"112233445566\"}";
            } else if (strstr(buf, "POST /rpc/Switch.Set ")) {
                assert(strstr(buf, "\"on\":true") != NULL);
                body = "{\"was_on\":false}";
            }
            char resp[512];
            int rlen = snprintf(resp, sizeof(resp),
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                                "Content-Length: %zu\r\nConnection: close\r\n\r\n%s",
                                strlen(body), body);
            (void)send(cfd, resp, (size_t)rlen, 0);
        }
        close(cfd);
    }
    close(lfd);
    return NULL;
}

typedef struct {
    int lfd;
    SSL_CTX *ctx;
} tls_srv_cfg_t;

static void *https_device_server(void *arg) {
    tls_srv_cfg_t *cfg = (tls_srv_cfg_t *)arg;
    int cfd = accept(cfg->lfd, NULL, NULL);
    assert(cfd >= 0);
    SSL *ssl = SSL_new(cfg->ctx);
    SSL_set_fd(ssl, cfd);
    assert(SSL_accept(ssl) == 1);
    char req[512];
    int n = SSL_read(ssl, req, (int)sizeof(req) - 1);
    assert(n > 0);
    req[n] = '\0';
    assert(strstr(req, "GET /health ") != NULL);
    const char *resp = "HTTP/1.1 200 OK\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"tls\":123}";
    assert(SSL_write(ssl, resp, (int)strlen(resp)) == (int)strlen(resp));
    SSL_shutdown(ssl);
    SSL_free(ssl);
    close(cfd);
    close(cfg->lfd);
    return NULL;
}

static void run_mqtt_session(int cfd, SSL *ssl) {
    uint8_t buf[512];
    ssize_t n = ssl ? SSL_read(ssl, buf, (int)sizeof(buf)) : recv(cfd, buf, sizeof(buf), 0);
    assert(n > 10 && buf[0] == 0x10U);
    uint8_t connack[4] = {0x20U, 0x02U, 0x00U, 0x00U};
    assert((ssl ? SSL_write(ssl, connack, 4) : send(cfd, connack, 4, 0)) == 4);

    n = ssl ? SSL_read(ssl, buf, (int)sizeof(buf)) : recv(cfd, buf, sizeof(buf), 0);
    assert(n > 5 && buf[0] == 0x82U);
    uint8_t suback[5] = {0x90U, 0x03U, buf[2], buf[3], 0x01U};
    assert((ssl ? SSL_write(ssl, suback, 5) : send(cfd, suback, 5, 0)) == 5);

    n = ssl ? SSL_read(ssl, buf, (int)sizeof(buf)) : recv(cfd, buf, sizeof(buf), 0);
    assert(n > 6 && (buf[0] & 0xf0U) == 0x30U);
    uint16_t tlen = (uint16_t)(((uint16_t)buf[2] << 8) | buf[3]);
    uint8_t puback[4] = {0x40U, 0x02U, buf[4 + tlen], buf[5 + tlen]};
    assert((ssl ? SSL_write(ssl, puback, 4) : send(cfd, puback, 4, 0)) == 4);

    uint8_t down[16] = {0x32U, 14U, 0x00U, 0x08U, 'h', 'a', 'u', 's',
                        '/',   'c', 'm',   'd',   0x00U, 0x09U, 'o', 'k'};
    assert((ssl ? SSL_write(ssl, down, 16) : send(cfd, down, 16, 0)) == 16);
    n = ssl ? SSL_read(ssl, buf, (int)sizeof(buf)) : recv(cfd, buf, sizeof(buf), 0);
    assert(n == 4 && buf[0] == 0x40U && buf[3] == 0x09U);

    n = ssl ? SSL_read(ssl, buf, (int)sizeof(buf)) : recv(cfd, buf, sizeof(buf), 0);
    assert(n == 2 && buf[0] == 0xc0U);
    uint8_t pingresp[2] = {0xd0U, 0x00U};
    assert((ssl ? SSL_write(ssl, pingresp, 2) : send(cfd, pingresp, 2, 0)) == 2);
    (void)(ssl ? SSL_read(ssl, buf, (int)sizeof(buf)) : recv(cfd, buf, sizeof(buf), 0));
}

static void *mqtt_broker_server(void *arg) {
    int lfd = *(int *)arg;
    int cfd = accept(lfd, NULL, NULL);
    assert(cfd >= 0);
    run_mqtt_session(cfd, NULL);
    close(cfd);
    close(lfd);
    return NULL;
}

static void *mqtts_broker_server(void *arg) {
    tls_srv_cfg_t *cfg = (tls_srv_cfg_t *)arg;
    int cfd = accept(cfg->lfd, NULL, NULL);
    assert(cfd >= 0);
    SSL *ssl = SSL_new(cfg->ctx);
    SSL_set_fd(ssl, cfd);
    assert(SSL_accept(ssl) == 1);
    run_mqtt_session(cfd, ssl);
    SSL_shutdown(ssl);
    SSL_free(ssl);
    close(cfd);
    close(cfg->lfd);
    return NULL;
}

int main(void) {
    // 1. IPv4 + IPv6 link-local scope_id + ULA + external Thread BR policy
    haus_net_policy_t prod_pol;
    haus_net_policy_default(&prod_pol);
    haus_net_addr_t pub4 = haus_addr_ipv4(8, 8, 8, 8, 80);
    haus_net_addr_t lan4 = haus_addr_ipv4(192, 168, 1, 50, 80);
    uint8_t fe80[16] = {0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x42};
    uint8_t ula[16] = {0xfd, 0x11, 0x22, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1};
    uint8_t omr[16] = {0x20, 0x01, 0x0d, 0xb8, 0x12, 0x34, 0, 0, 0, 0, 0, 0, 0, 0, 0, 9};
    uint8_t v4map[16] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 8, 8, 8, 8};
    haus_net_addr_t ll_noscope = haus_addr_ipv6(fe80, 0U, 5540);
    haus_net_addr_t ll_scoped = haus_addr_ipv6(fe80, 3U, 5540);
    haus_net_addr_t ula_a = haus_addr_ipv6(ula, 0U, 5540);
    haus_net_addr_t omr_a = haus_addr_ipv6(omr, 0U, 5540);
    haus_net_addr_t map_pub = haus_addr_ipv6(v4map, 0U, 80);
    assert(!haus_net_policy_check(&prod_pol, &pub4, HAUS_NET_CAP_HTTP));
    assert(haus_net_policy_check(&prod_pol, &lan4, HAUS_NET_CAP_HTTP));
    assert(!haus_net_policy_check(&prod_pol, &ll_noscope, HAUS_NET_CAP_MATTER));
    assert(haus_net_policy_check(&prod_pol, &ll_scoped, HAUS_NET_CAP_MATTER));
    assert(haus_net_policy_check(&prod_pol, &ula_a, HAUS_NET_CAP_MATTER));
    assert(!haus_net_policy_check(&prod_pol, &omr_a, HAUS_NET_CAP_MATTER));
    assert(haus_net_policy_add_v6_prefix(&prod_pol, omr, 64U));
    assert(haus_net_policy_check(&prod_pol, &omr_a, HAUS_NET_CAP_MATTER));
    assert(!haus_net_policy_check(&prod_pol, &map_pub, HAUS_NET_CAP_HTTP));

    // 2. mDNS query + compressed response parser + pointer-loop defense
    uint8_t q[128];
    assert(haus_mdns_build_query("_hap._tcp.local", HAUS_DNS_TYPE_PTR, q, sizeof(q)) > 20U);
    uint8_t mdns_pkt[] = {
        0, 0, 0x84, 0, 0, 0, 0, 4, 0, 0, 0, 0,
        4, '_', 'h', 'a', 'p', 4, '_', 't', 'c', 'p', 5, 'l', 'o', 'c', 'a', 'l', 0,
        0, 12, 0, 1, 0, 0, 0, 120, 0, 7, 4, 'L', 'a', 'm', 'p', 0xc0, 0x0c,
        0xc0, 0x27, 0, 33, 0, 1, 0, 0, 0, 120, 0, 13, 0, 0, 0, 0, 0x15, 0xa4,
        4, 'l', 'a', 'm', 'p', 0xc0, 0x16,
        0xc0, 0x27, 0, 16, 0, 1, 0, 0, 0, 120, 0, 9, 4, 's', 'f', '=', '1', 3, 'c', '#', '2',
        0xc0, 0x40, 0, 28, 0, 1, 0, 0, 0, 120, 0, 16,
        0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x42,
    };
    haus_mdns_service_t svc;
    assert(haus_mdns_parse_packet(mdns_pkt, sizeof(mdns_pkt), 7U, &svc));
    assert(svc.port == 5540U && strcmp(haus_mdns_txt_find(&svc, "sf"), "1") == 0);
    assert(svc.addr_count == 1U && svc.addrs[0].family == HAUS_ADDR_IPV6 && svc.addrs[0].scope_id == 7U);
    uint8_t evil_loop[16] = {0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0xc0, 0x0c, 0, 0};
    assert(!haus_mdns_parse_packet(evil_loop, sizeof(evil_loop), 1U, &svc));

    haus_net_policy_t lo_pol;
    haus_net_policy_default(&lo_pol);
    lo_pol.allow_loopback = true;

    // 3. Live HTTP + WLED + Shelly Gen1 + Shelly Gen2 E2E
    uint16_t hport = 0U;
    int hlfd = listen_tcp_v4(&hport);
    pthread_t hthr;
    assert(pthread_create(&hthr, NULL, http_device_server, &hlfd) == 0);
    haus_net_addr_t haddr = haus_addr_ipv4(127, 0, 0, 1, hport);
    char mac[32] = {0}, name[32] = {0}, sid[32] = {0};
    assert(haus_wled_get_info(&lo_pol, &haddr, mac, sizeof(mac), name, sizeof(name)));
    assert(strcmp(mac, "aabbccddeeff") == 0 && strcmp(name, "DeskStrip") == 0);
    uint8_t rgb[3] = {255, 120, 40};
    assert(haus_wled_set_state(&lo_pol, &haddr, true, 180U, rgb));
    bool ison = false, was_on = true;
    assert(haus_shelly_gen1_set_relay(&lo_pol, &haddr, 0U, true, &ison) && ison);
    assert(haus_shelly_gen2_get_info(&lo_pol, &haddr, sid, sizeof(sid), mac, sizeof(mac)));
    assert(strcmp(sid, "shellyplus1-112233") == 0);
    assert(haus_shelly_gen2_set_switch(&lo_pol, &haddr, 0U, true, &was_on) && !was_on);
    pthread_join(hthr, NULL);

    // 4. Live HTTPS (TLS 1.3 verified cert) E2E
    SSL_CTX *tls_srv = NULL, *tls_cli = NULL;
    make_ephemeral_tls(&tls_srv, &tls_cli);
    uint16_t sport = 0U;
    tls_srv_cfg_t scfg = {.lfd = listen_tcp_v4(&sport), .ctx = tls_srv};
    pthread_t sthr;
    assert(pthread_create(&sthr, NULL, https_device_server, &scfg) == 0);
    ossl_client_t ocli = {.ctx = tls_cli, .ssl = NULL};
    haus_tls_ops_t tls_ops = {
        .tls_ctx = &ocli,
        .connect_tls = ossl_connect,
        .send_tls = ossl_send,
        .recv_tls = ossl_recv,
        .close_tls = ossl_close,
    };
    haus_net_addr_t saddr = haus_addr_ipv4(127, 0, 0, 1, sport);
    haus_http_response_t sresp;
    assert(haus_http_request(&lo_pol, &saddr, "GET", "/health", NULL, NULL, 0U, &tls_ops, 3000U,
                             &sresp));
    assert(sresp.status_code == 200 && strstr(sresp.body, "\"tls\":123") != NULL);
    pthread_join(sthr, NULL);

    // 5. Live MQTT 3.1.1 (cleartext) + MQTTS (TLS 1.3) E2E
    uint16_t mport = 0U;
    int mlfd = listen_tcp_v4(&mport);
    pthread_t mthr;
    assert(pthread_create(&mthr, NULL, mqtt_broker_server, &mlfd) == 0);
    haus_mqtt_client_t mq;
    haus_mqtt_init(&mq, 30U);
    haus_net_addr_t maddr = haus_addr_ipv4(127, 0, 0, 1, mport);
    assert(haus_mqtt_connect(&mq, &lo_pol, &maddr, "haus-nano-1", "u", "p", NULL, 3000U));
    assert(haus_mqtt_subscribe(&mq, "haus/#", 1U));
    assert(haus_mqtt_publish(&mq, "haus/state", (const uint8_t *)"on", 2U, 1U, false));
    haus_mqtt_message_t rxm;
    assert(haus_mqtt_poll(&mq, &rxm) && strcmp(rxm.topic, "haus/cmd") == 0 && rxm.payload_len == 2U);
    assert(haus_mqtt_ping(&mq));
    haus_mqtt_disconnect(&mq);
    pthread_join(mthr, NULL);

    uint16_t mqts_port = 0U;
    tls_srv_cfg_t mscfg = {.lfd = listen_tcp_v4(&mqts_port), .ctx = tls_srv};
    pthread_t msthr;
    assert(pthread_create(&msthr, NULL, mqtts_broker_server, &mscfg) == 0);
    haus_mqtt_init(&mq, 30U);
    haus_net_addr_t msaddr = haus_addr_ipv4(127, 0, 0, 1, mqts_port);
    assert(haus_mqtt_connect(&mq, &lo_pol, &msaddr, "haus-nano-tls", "u", "p", &tls_ops, 3000U));
    assert(haus_mqtt_subscribe(&mq, "haus/#", 1U));
    assert(haus_mqtt_publish(&mq, "haus/state", (const uint8_t *)"on", 2U, 1U, false));
    assert(haus_mqtt_poll(&mq, &rxm) && strcmp(rxm.topic, "haus/cmd") == 0 && rxm.payload_len == 2U);
    assert(haus_mqtt_ping(&mq));
    haus_mqtt_disconnect(&mq);
    pthread_join(msthr, NULL);

    SSL_CTX_free(tls_cli);
    SSL_CTX_free(tls_srv);
    printf("E2E protocols passed: IPv4/IPv6 policy, mDNS, HTTP/HTTPS(TLS), WLED, Shelly Gen1/Gen2, MQTT/MQTTS(TLS)\n");
    return 0;
}
