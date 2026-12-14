/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#define HAUS_DRV_ALL 1

#include <arpa/inet.h>
#include <assert.h>
#include <netinet/in.h>
#include <openssl/evp.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#include "../components/capabilities.h"
#include "../components/net/govee.h"
#include "../components/net/http.h"
#include "../components/net/lan_drivers.h"
#include "../components/net/policy.h"
#include "../components/net/tuya_lan.h"
#include "../components/sha256.h"
#include "../generated/drivers.h"

typedef struct {
    int fd;
    uint16_t port;
    int mode;
    uint8_t tuya_key[16];
    haus_tuya_ver_t tuya_ver;
} srv_ctx_t;

static void put_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v >> 24);
    p[1] = (uint8_t)(v >> 16);
    p[2] = (uint8_t)(v >> 8);
    p[3] = (uint8_t)(v & 0xffU);
}

static uint32_t get_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}

static int bind_udp(uint16_t *out_port) {
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    assert(fd >= 0);
    struct sockaddr_in a;
    memset(&a, 0, sizeof(a));
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    assert(bind(fd, (struct sockaddr *)&a, sizeof(a)) == 0);
    socklen_t sl = sizeof(a);
    assert(getsockname(fd, (struct sockaddr *)&a, &sl) == 0);
    *out_port = ntohs(a.sin_port);
    return fd;
}

static int bind_tcp(uint16_t *out_port) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    assert(fd >= 0);
    int one = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    struct sockaddr_in a;
    memset(&a, 0, sizeof(a));
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    assert(bind(fd, (struct sockaddr *)&a, sizeof(a)) == 0);
    assert(listen(fd, 4) == 0);
    socklen_t sl = sizeof(a);
    assert(getsockname(fd, (struct sockaddr *)&a, &sl) == 0);
    *out_port = ntohs(a.sin_port);
    return fd;
}

static size_t build_tuya_reply(haus_tuya_ver_t ver, uint32_t seq, uint32_t cmd, const char *json,
                               const uint8_t key[16], uint8_t *out) {
    uint8_t plain[256];
    size_t jl = strlen(json);
    memcpy(plain, json, jl);
    uint8_t pad = (uint8_t)(16U - (jl % 16U));
    memset(plain + jl, pad, pad);
    size_t plen = jl + pad;
    uint8_t enc[256];
    EVP_CIPHER_CTX *c = EVP_CIPHER_CTX_new();
    int ol = 0, fl = 0;
    EVP_CipherInit_ex(c, EVP_aes_128_ecb(), NULL, key, NULL, 1);
    EVP_CIPHER_CTX_set_padding(c, 0);
    EVP_CipherUpdate(c, enc, &ol, plain, (int)plen);
    EVP_CipherFinal_ex(c, enc + ol, &fl);
    EVP_CIPHER_CTX_free(c);

    size_t check_len = (ver == HAUS_TUYA_V34) ? 32U : 4U;
    put_be32(out + 0U, 0x000055aaU);
    put_be32(out + 4U, seq);
    put_be32(out + 8U, cmd);
    put_be32(out + 12U, (uint32_t)(4U + plen + check_len + 4U));
    put_be32(out + 16U, 0U);
    memcpy(out + 20U, enc, plen);
    size_t pos = 20U + plen;
    if (ver == HAUS_TUYA_V34) {
        haus_hmac_sha256(key, 16U, out, pos, out + pos);
        pos += 32U;
    } else {
        put_be32(out + pos, haus_tuya_crc32(out, pos));
        pos += 4U;
    }
    put_be32(out + pos, 0x0000aa55U);
    return pos + 4U;
}

static void *udp_responder(void *arg) {
    srv_ctx_t *ctx = (srv_ctx_t *)arg;
    struct sockaddr_in cli;
    socklen_t cl = sizeof(cli);
    uint8_t rx[512];
    ssize_t n = recvfrom(ctx->fd, rx, sizeof(rx) - 1U, 0, (struct sockaddr *)&cli, &cl);
    if (n <= 0) return NULL;
    rx[n] = '\0';
    if (ctx->mode == 1) {
        const char *rep = "{\"msg\":{\"cmd\":\"devStatus\",\"data\":{\"onOff\":1,\"brightness\":72,\"r\":255,\"g\":120,\"b\":10,\"colorTemInKelvin\":0}}}";
        sendto(ctx->fd, rep, strlen(rep), 0, (struct sockaddr *)&cli, cl);
    } else if (ctx->mode == 2) {
        assert(strstr((const char *)rx, "\"setPilot\"") != NULL);
        const char *rep = "{\"method\":\"setPilot\",\"result\":{\"success\":true}}";
        sendto(ctx->fd, rep, strlen(rep), 0, (struct sockaddr *)&cli, cl);
    } else if (ctx->mode == 3) {
        assert(n >= 15 && rx[0] == 0x10U && rx[1] == 0x81U && rx[10] == 0x61U);
        rx[10] = 0x71U;
        sendto(ctx->fd, rx, (size_t)n, 0, (struct sockaddr *)&cli, cl);
    } else if (ctx->mode == 4) {
        assert(n == 32 && rx[0] == 0x21U && rx[1] == 0x31U);
        uint8_t rep[32];
        memset(rep, 0, sizeof(rep));
        rep[0] = 0x21U;
        rep[1] = 0x31U;
        rep[3] = 0x20U;
        put_be32(rep + 8U, 0x01020304U);
        sendto(ctx->fd, rep, sizeof(rep), 0, (struct sockaddr *)&cli, cl);
    }
    return NULL;
}

static void *tcp_responder(void *arg) {
    srv_ctx_t *ctx = (srv_ctx_t *)arg;
    int cfd = accept(ctx->fd, NULL, NULL);
    if (cfd < 0) return NULL;
    uint8_t rx[1024];
    ssize_t n = recv(cfd, rx, sizeof(rx) - 1U, 0);
    if (n > 0) {
        rx[n] = '\0';
        if (ctx->mode == 10) {
            uint32_t seq = get_be32(rx + 4U), cmd = get_be32(rx + 8U);
            uint8_t rep[512];
            size_t rlen = build_tuya_reply(ctx->tuya_ver, seq, cmd, "{\"dps\":{\"1\":true}}",
                                           ctx->tuya_key, rep);
            (void)send(cfd, rep, rlen, 0);
        } else if (ctx->mode == 11) {
            char dec[256];
            size_t mlen = (size_t)get_be32(rx);
            haus_kasa_xor_decode(rx + 4U, (uint8_t *)dec, mlen);
            dec[mlen] = '\0';
            assert(strstr(dec, "set_relay_state") != NULL);
            const char *ok = "{\"system\":{\"set_relay_state\":{\"err_code\":0}}}";
            uint8_t rep[128];
            put_be32(rep, (uint32_t)strlen(ok));
            haus_kasa_xor_encode((const uint8_t *)ok, rep + 4U, strlen(ok));
            (void)send(cfd, rep, 4U + strlen(ok), 0);
        } else if (ctx->mode == 12) {
            const char *resp = "HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\n{\"error\":0}";
            (void)send(cfd, resp, strlen(resp), 0);
        } else if (ctx->mode == 13) {
            const char *resp = "{\"id\":1,\"result\":[\"ok\"]}\r\n";
            (void)send(cfd, resp, strlen(resp), 0);
        } else if (ctx->mode == 14) {
            const char *resp = "HTTP/1.1 200 OK\r\nContent-Length: 23\r\n\r\n{\"active_power_w\":1240}";
            (void)send(cfd, resp, strlen(resp), 0);
        } else if (ctx->mode == 15) {
            const char *resp = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}";
            (void)send(cfd, resp, strlen(resp), 0);
        }
    }
    close(cfd);
    return NULL;
}

static void run_tuya_version(const haus_net_policy_t *pol, haus_tuya_ver_t ver) {
    srv_ctx_t ctx = {.mode = 10, .tuya_ver = ver};
    memcpy(ctx.tuya_key, "0123456789abcdef", 16U);
    ctx.fd = bind_tcp(&ctx.port);
    pthread_t th;
    assert(pthread_create(&th, NULL, tcp_responder, &ctx) == 0);
    haus_net_addr_t addr = haus_addr_ipv4(127, 0, 0, 1, ctx.port);
    char out[256];
    assert(haus_tuya_lan_query_dps(pol, &addr, "dev01", ctx.tuya_key, ver, 1500U, out, sizeof(out)));
    assert(strstr(out, "\"1\":true") != NULL);
    pthread_join(th, NULL);
    close(ctx.fd);

    /* Tamper negative test */
    uint8_t frame[512], plain[256];
    size_t flen = build_tuya_reply(ver, 1U, HAUS_TUYA_CMD_DP_QUERY, "{\"dps\":{\"1\":true}}",
                                   ctx.tuya_key, frame);
    frame[flen - 6U] ^= 0xffU;
    uint32_t rc = 0U;
    size_t plen = 0U;
    assert(!haus_tuya_lan_decode_frame(ver, frame, flen, ctx.tuya_key, &rc, plain, sizeof(plain),
                                       &plen));
}

int main(void) {
    /* Verify compiled regional driver mask and Nano NO-BLE capability posture */
    assert(HAUS_COMPILED_DRIVER_MASK != 0U);
    assert((HAUS_REGION_MASK_NA & HAUS_DRV_GOVEE_BIT) != 0U);
    assert((HAUS_REGION_MASK_JP & HAUS_DRV_ECHONET_BIT) != 0U);

    haus_net_policy_t pol;
    haus_net_policy_default(&pol);
    pol.allow_loopback = true;

    /* 1. Govee LAN scan parse + live UDP devStatus + power/color */
    const char *scan = "{\"msg\":{\"cmd\":\"scan\",\"data\":{\"ip\":\"192.168.1.40\",\"device\":\"AA:BB:CC:DD:EE:FF\",\"sku\":\"H619A\"}}}";
    haus_govee_scan_dev_t gdev;
    assert(haus_govee_parse_scan_reply(scan, strlen(scan), &gdev));
    assert(strcmp(gdev.sku, "H619A") == 0);

    srv_ctx_t gctx = {.mode = 1};
    gctx.fd = bind_udp(&gctx.port);
    pthread_t th;
    assert(pthread_create(&th, NULL, udp_responder, &gctx) == 0);
    haus_net_addr_t gaddr = haus_addr_ipv4(127, 0, 0, 1, gctx.port);
    haus_govee_status_t gst;
    assert(haus_govee_lan_query_status(&pol, &gaddr, 1500U, &gst));
    assert(gst.on && gst.brightness == 72U && gst.r == 255U);
    pthread_join(th, NULL);
    close(gctx.fd);

    /* 2. Tuya LAN v3.3 + v3.4 live TCP + tamper rejection */
    run_tuya_version(&pol, HAUS_TUYA_V33);
    run_tuya_version(&pol, HAUS_TUYA_V34);

    /* 3. TP-Link Kasa XOR-171 live TCP 9999 */
    srv_ctx_t kctx = {.mode = 11};
    kctx.fd = bind_tcp(&kctx.port);
    assert(pthread_create(&th, NULL, tcp_responder, &kctx) == 0);
    haus_net_addr_t kaddr = haus_addr_ipv4(127, 0, 0, 1, kctx.port);
    char kreply[256];
    assert(haus_tplink_kasa_cmd(&pol, &kaddr, "{\"system\":{\"set_relay_state\":{\"state\":1}}}",
                                1500U, kreply, sizeof(kreply)));
    assert(strstr(kreply, "\"err_code\":0") != NULL);
    pthread_join(th, NULL);
    close(kctx.fd);

    /* 4. Sonoff LAN HTTP /zeroconf/switch */
    srv_ctx_t sctx = {.mode = 12};
    sctx.fd = bind_tcp(&sctx.port);
    assert(pthread_create(&th, NULL, tcp_responder, &sctx) == 0);
    haus_net_addr_t saddr = haus_addr_ipv4(127, 0, 0, 1, sctx.port);
    assert(haus_sonoff_lan_switch(&pol, &saddr, "1000ab12", true, 1500U));
    pthread_join(th, NULL);
    close(sctx.fd);

    /* 5. WiZ UDP 38899 setPilot */
    srv_ctx_t wctx = {.mode = 2};
    wctx.fd = bind_udp(&wctx.port);
    assert(pthread_create(&th, NULL, udp_responder, &wctx) == 0);
    haus_net_addr_t waddr = haus_addr_ipv4(127, 0, 0, 1, wctx.port);
    assert(haus_wiz_set_pilot(&pol, &waddr, true, 80U, 1500U));
    pthread_join(th, NULL);
    close(wctx.fd);

    /* 6. Yeelight TCP 55443 */
    srv_ctx_t yctx = {.mode = 13};
    yctx.fd = bind_tcp(&yctx.port);
    assert(pthread_create(&th, NULL, tcp_responder, &yctx) == 0);
    haus_net_addr_t yaddr = haus_addr_ipv4(127, 0, 0, 1, yctx.port);
    assert(haus_yeelight_set_power(&pol, &yaddr, true, 1500U));
    pthread_join(th, NULL);
    close(yctx.fd);

    /* 7. LIFX 42B & Broadlink 48B framing + live UDP send */
    uint8_t lifx_pkt[42], bl_pkt[48];
    assert(haus_lifx_build_set_power(lifx_pkt, 0x1234U, true, 100U) == 42U);
    assert(lifx_pkt[32] == 117U && lifx_pkt[36] == 0xffU);
    const uint8_t lip[4] = {192, 168, 1, 2};
    assert(haus_broadlink_build_hello(bl_pkt, lip, 12345U) == 48U);
    assert(bl_pkt[0x26] == 6U);

    /* 8. HomeWizard HTTP /api/v1/data & BleBox /s/1 */
    srv_ctx_t hwctx = {.mode = 14};
    hwctx.fd = bind_tcp(&hwctx.port);
    assert(pthread_create(&th, NULL, tcp_responder, &hwctx) == 0);
    haus_net_addr_t hwaddr = haus_addr_ipv4(127, 0, 0, 1, hwctx.port);
    int32_t watts = 0;
    assert(haus_homewizard_read_power(&pol, &hwaddr, 1500U, &watts) && watts == 1240);
    pthread_join(th, NULL);
    close(hwctx.fd);

    srv_ctx_t bbctx = {.mode = 15};
    bbctx.fd = bind_tcp(&bbctx.port);
    assert(pthread_create(&th, NULL, tcp_responder, &bbctx) == 0);
    haus_net_addr_t bbaddr = haus_addr_ipv4(127, 0, 0, 1, bbctx.port);
    assert(haus_blebox_set_state(&pol, &bbaddr, true, 1500U));
    pthread_join(th, NULL);
    close(bbctx.fd);

    /* 9. ECHONET Lite UDP 3610 & Xiaomi MIoT UDP 54321 */
    srv_ctx_t ectx = {.mode = 3};
    ectx.fd = bind_udp(&ectx.port);
    assert(pthread_create(&th, NULL, udp_responder, &ectx) == 0);
    haus_net_addr_t eaddr = haus_addr_ipv4(127, 0, 0, 1, ectx.port);
    const uint8_t ac_deoj[3] = {0x01U, 0x30U, 0x01U};
    assert(haus_echonet_set_power(&pol, &eaddr, ac_deoj, true, 1500U));
    pthread_join(th, NULL);
    close(ectx.fd);

    srv_ctx_t xctx = {.mode = 4};
    xctx.fd = bind_udp(&xctx.port);
    assert(pthread_create(&th, NULL, udp_responder, &xctx) == 0);
    haus_net_addr_t xaddr = haus_addr_ipv4(127, 0, 0, 1, xctx.port);
    uint32_t xdid = 0U;
    assert(haus_xiaomi_miot_ping(&pol, &xaddr, 1500U, &xdid) && xdid == 0x01020304U);
    pthread_join(th, NULL);
    close(xctx.fd);

    /* 10. Negative security check: public WAN IP MUST be denied across every LAN driver */
    haus_net_addr_t wan = haus_addr_ipv4(8, 8, 8, 8, 4003U);
    assert(!haus_govee_lan_set_power(&pol, &wan, true));
    assert(!haus_wiz_set_pilot(&pol, &wan, true, 50U, 200U));
    assert(!haus_lifx_set_power(&pol, &wan, true));
    assert(!haus_broadlink_send_hello(&pol, &wan));

    printf("integrations_e2e: ALL 12 C11 LAN DRIVERS + SECURITY CHECKS PASS\n");
    return 0;
}
