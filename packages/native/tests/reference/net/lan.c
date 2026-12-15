/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "haus/net/lan.h"
#include "haus/net/http.h"

#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

#if defined(HAUS_DRV_WIZ) || defined(HAUS_DRV_LIFX) || defined(HAUS_DRV_BROADLINK) || \
    defined(HAUS_DRV_ECHONET) || defined(HAUS_DRV_XIAOMI) || defined(HAUS_DRV_ALL)
static bool udp_roundtrip(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                          const uint8_t *tx, size_t tx_len, uint32_t timeout_ms, uint8_t *rx,
                          size_t rx_cap, size_t *rx_len) {
    if (!policy || !addr || !tx || tx_len == 0U || addr->family != HAUS_ADDR_IPV4 || addr->port == 0U)
        return false;
    if (!haus_net_policy_check(policy, addr, HAUS_NET_CAP_HTTP)) return false;
    struct sockaddr_in dst;
    memset(&dst, 0, sizeof(dst));
    dst.sin_family = AF_INET;
    dst.sin_port = htons(addr->port);
    memcpy(&dst.sin_addr, addr->bytes, 4U);
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) return false;
    if (timeout_ms > 0U) {
        struct timeval tv;
        tv.tv_sec = (time_t)(timeout_ms / 1000U);
        tv.tv_usec = (suseconds_t)((timeout_ms % 1000U) * 1000U);
        (void)setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    }
    bool ok = sendto(fd, tx, tx_len, 0, (const struct sockaddr *)&dst, sizeof(dst)) ==
              (ssize_t)tx_len;
    if (ok && rx && rx_cap > 0U && rx_len) {
        ssize_t n = recvfrom(fd, rx, rx_cap, 0, NULL, NULL);
        if (n > 0) {
            *rx_len = (size_t)n;
        } else {
            ok = false;
        }
    }
    close(fd);
    return ok;
}
#endif

#if defined(HAUS_DRV_TPLINK) || defined(HAUS_DRV_ALL)
void haus_kasa_xor_encode(const uint8_t *in, uint8_t *out, size_t len) {
    uint8_t key = 171U;
    for (size_t i = 0U; i < len; ++i) {
        uint8_t c = (uint8_t)(key ^ in[i]);
        key = c;
        out[i] = c;
    }
}

void haus_kasa_xor_decode(const uint8_t *in, uint8_t *out, size_t len) {
    uint8_t key = 171U;
    for (size_t i = 0U; i < len; ++i) {
        uint8_t c = in[i];
        out[i] = (uint8_t)(key ^ c);
        key = c;
    }
}

bool haus_tplink_kasa_cmd(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                          const char *json_cmd, uint32_t timeout_ms, char *out_json,
                          size_t out_cap) {
    if (!json_cmd || !out_json || out_cap == 0U) return false;
    size_t len = strlen(json_cmd);
    if (len == 0U || len > 500U) return false;
    uint8_t tx[512];
    tx[0] = (uint8_t)(len >> 24);
    tx[1] = (uint8_t)(len >> 16);
    tx[2] = (uint8_t)(len >> 8);
    tx[3] = (uint8_t)(len & 0xffU);
    haus_kasa_xor_encode((const uint8_t *)json_cmd, tx + 4U, len);
    int fd = haus_net_tcp_connect(policy, addr, HAUS_NET_CAP_HTTP, timeout_ms);
    if (fd < 0) return false;
    bool ok = false;
    if (haus_net_send_all(fd, NULL, tx, len + 4U)) {
        uint8_t rx[516];
        size_t got = 0U, expected = 0U;
        while (got < sizeof(rx)) {
            int n = haus_net_recv_some(fd, NULL, rx + got, sizeof(rx) - got);
            if (n <= 0) break;
            got += (size_t)n;
            if (expected == 0U && got >= 4U) {
                expected = 4U + (((size_t)rx[0] << 24) | ((size_t)rx[1] << 16) |
                                 ((size_t)rx[2] << 8) | (size_t)rx[3]);
            }
            if (expected > 0U && got >= expected) break;
        }
        if (expected >= 5U && got >= expected && expected - 4U < out_cap) {
            haus_kasa_xor_decode(rx + 4U, (uint8_t *)out_json, expected - 4U);
            out_json[expected - 4U] = '\0';
            ok = true;
        }
    }
    close(fd);
    return ok;
}
#endif

#if defined(HAUS_DRV_SONOFF) || defined(HAUS_DRV_ALL)
bool haus_sonoff_lan_switch(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                            const char *device_id, bool on, uint32_t timeout_ms) {
    if (!device_id) return false;
    char body[160];
    int n = snprintf(body, sizeof(body), "{\"deviceid\":\"%s\",\"data\":{\"switch\":\"%s\"}}",
                     device_id, on ? "on" : "off");
    if (n <= 0 || (size_t)n >= sizeof(body)) return false;
    haus_http_response_t resp;
    return haus_http_request(policy, addr, "POST", "/zeroconf/switch", "application/json", body,
                             (size_t)n, NULL, timeout_ms, &resp) &&
           resp.status_code == 200 && strstr(resp.body, "\"error\":0") != NULL;
}
#endif

#if defined(HAUS_DRV_WIZ) || defined(HAUS_DRV_ALL)
bool haus_wiz_set_pilot(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                        uint8_t dimming, uint32_t timeout_ms) {
    char tx[128];
    if (dimming < 10U) dimming = 10U;
    if (dimming > 100U) dimming = 100U;
    int n = snprintf(tx, sizeof(tx),
                     "{\"method\":\"setPilot\",\"params\":{\"state\":%s,\"dimming\":%u}}",
                     on ? "true" : "false", (unsigned)dimming);
    if (n <= 0 || (size_t)n >= sizeof(tx)) return false;
    uint8_t rx[256];
    size_t rlen = 0U;
    if (!udp_roundtrip(policy, addr, (const uint8_t *)tx, (size_t)n, timeout_ms, rx,
                       sizeof(rx) - 1U, &rlen))
        return false;
    rx[rlen] = '\0';
    return strstr((const char *)rx, "\"success\":true") != NULL;
}
#endif

#if defined(HAUS_DRV_YEELIGHT) || defined(HAUS_DRV_ALL)
bool haus_yeelight_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                             uint32_t timeout_ms) {
    char tx[128];
    int n = snprintf(tx, sizeof(tx),
                     "{\"id\":1,\"method\":\"set_power\",\"params\":[\"%s\",\"smooth\",300]}\r\n",
                     on ? "on" : "off");
    if (n <= 0 || (size_t)n >= sizeof(tx)) return false;
    int fd = haus_net_tcp_connect(policy, addr, HAUS_NET_CAP_HTTP, timeout_ms);
    if (fd < 0) return false;
    bool ok = false;
    if (haus_net_send_all(fd, NULL, (const uint8_t *)tx, (size_t)n)) {
        uint8_t rx[256];
        int got = haus_net_recv_some(fd, NULL, rx, sizeof(rx) - 1U);
        if (got > 0) {
            rx[got] = '\0';
            ok = strstr((const char *)rx, "\"ok\"") != NULL;
        }
    }
    close(fd);
    return ok;
}
#endif

#if defined(HAUS_DRV_LIFX) || defined(HAUS_DRV_ALL)
size_t haus_lifx_build_set_power(uint8_t out[42], uint32_t source_id, bool on, uint32_t duration_ms) {
    memset(out, 0, 42U);
    out[0] = 42U;
    out[1] = 0U;
    out[2] = 0x00U;
    out[3] = 0x14U; /* protocol 1024, addressable=1 */
    out[4] = (uint8_t)(source_id & 0xffU);
    out[5] = (uint8_t)((source_id >> 8) & 0xffU);
    out[6] = (uint8_t)((source_id >> 16) & 0xffU);
    out[7] = (uint8_t)((source_id >> 24) & 0xffU);
    out[32] = 117U; /* Light::SetPower */
    out[33] = 0U;
    uint16_t level = on ? 65535U : 0U;
    out[36] = (uint8_t)(level & 0xffU);
    out[37] = (uint8_t)(level >> 8);
    out[38] = (uint8_t)(duration_ms & 0xffU);
    out[39] = (uint8_t)((duration_ms >> 8) & 0xffU);
    out[40] = (uint8_t)((duration_ms >> 16) & 0xffU);
    out[41] = (uint8_t)((duration_ms >> 24) & 0xffU);
    return 42U;
}

bool haus_lifx_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on) {
    uint8_t pkt[42];
    size_t len = haus_lifx_build_set_power(pkt, 0x48415553U, on, 250U);
    return udp_roundtrip(policy, addr, pkt, len, 0U, NULL, 0U, NULL);
}
#endif

#if defined(HAUS_DRV_BROADLINK) || defined(HAUS_DRV_ALL)
size_t haus_broadlink_build_hello(uint8_t out[48], const uint8_t local_ip[4], uint16_t local_port) {
    memset(out, 0, 48U);
    out[0x18] = local_ip[0];
    out[0x19] = local_ip[1];
    out[0x1a] = local_ip[2];
    out[0x1b] = local_ip[3];
    out[0x1c] = (uint8_t)(local_port & 0xffU);
    out[0x1d] = (uint8_t)(local_port >> 8);
    out[0x26] = 6U; /* hello command */
    uint32_t sum = 0xbeafU;
    for (size_t i = 0U; i < 48U; ++i) sum += out[i];
    out[0x20] = (uint8_t)(sum & 0xffU);
    out[0x21] = (uint8_t)((sum >> 8) & 0xffU);
    return 48U;
}

bool haus_broadlink_send_hello(const haus_net_policy_t *policy, const haus_net_addr_t *addr) {
    uint8_t pkt[48];
    const uint8_t local_ip[4] = {127, 0, 0, 1};
    size_t len = haus_broadlink_build_hello(pkt, local_ip, 0U);
    return udp_roundtrip(policy, addr, pkt, len, 0U, NULL, 0U, NULL);
}
#endif

#if defined(HAUS_DRV_HOMEWIZARD) || defined(HAUS_DRV_ALL)
bool haus_homewizard_read_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                uint32_t timeout_ms, int32_t *out_watts) {
    if (!out_watts) return false;
    haus_http_response_t resp;
    if (!haus_http_request(policy, addr, "GET", "/api/v1/data", NULL, NULL, 0U, NULL, timeout_ms,
                           &resp) ||
        resp.status_code != 200)
        return false;
    const char *p = strstr(resp.body, "\"active_power_w\":");
    if (!p) return false;
    *out_watts = (int32_t)strtol(p + 17U, NULL, 10);
    return true;
}
#endif

#if defined(HAUS_DRV_BLEBOX) || defined(HAUS_DRV_ALL)
bool haus_blebox_set_state(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                           uint32_t timeout_ms) {
    haus_http_response_t resp;
    return haus_http_request(policy, addr, "GET", on ? "/s/1" : "/s/0", NULL, NULL, 0U, NULL,
                             timeout_ms, &resp) &&
           resp.status_code == 200;
}
#endif

#if defined(HAUS_DRV_ECHONET) || defined(HAUS_DRV_ALL)
size_t haus_echonet_build_frame(uint8_t *out, size_t cap, uint16_t tid, const uint8_t deoj[3],
                                uint8_t esv, uint8_t epc, const uint8_t *edt, uint8_t pdc) {
    if (!out || !deoj || 14U + pdc > cap) return 0U;
    out[0] = 0x10U;
    out[1] = 0x81U;
    out[2] = (uint8_t)(tid >> 8);
    out[3] = (uint8_t)(tid & 0xffU);
    out[4] = 0x05U;
    out[5] = 0xffU;
    out[6] = 0x01U; /* Controller SEOJ */
    out[7] = deoj[0];
    out[8] = deoj[1];
    out[9] = deoj[2];
    out[10] = esv;
    out[11] = 1U; /* OPC = 1 */
    out[12] = epc;
    out[13] = pdc;
    if (pdc > 0U && edt) memcpy(out + 14U, edt, pdc);
    return 14U + pdc;
}

bool haus_echonet_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                            const uint8_t deoj[3], bool on, uint32_t timeout_ms) {
    uint8_t tx[20], rx[64];
    uint8_t edt = on ? 0x30U : 0x31U;
    size_t tlen = haus_echonet_build_frame(tx, sizeof(tx), 1U, deoj, 0x61U, 0x80U, &edt, 1U);
    size_t rlen = 0U;
    if (tlen == 0U ||
        !udp_roundtrip(policy, addr, tx, tlen, timeout_ms, rx, sizeof(rx), &rlen))
        return false;
    return rlen >= 12U && rx[0] == 0x10U && rx[1] == 0x81U && rx[10] == 0x71U;
}
#endif

#if defined(HAUS_DRV_XIAOMI) || defined(HAUS_DRV_ALL)
size_t haus_xiaomi_build_hello(uint8_t out[32]) {
    memset(out, 0xff, 32U);
    out[0] = 0x21U;
    out[1] = 0x31U;
    out[2] = 0x00U;
    out[3] = 0x20U;
    return 32U;
}

bool haus_xiaomi_miot_ping(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                           uint32_t timeout_ms, uint32_t *out_did) {
    uint8_t tx[32], rx[64];
    size_t rlen = 0U;
    (void)haus_xiaomi_build_hello(tx);
    if (!udp_roundtrip(policy, addr, tx, sizeof(tx), timeout_ms, rx, sizeof(rx), &rlen))
        return false;
    if (rlen < 32U || rx[0] != 0x21U || rx[1] != 0x31U) return false;
    if (out_did) {
        *out_did = ((uint32_t)rx[8] << 24) | ((uint32_t)rx[9] << 16) | ((uint32_t)rx[10] << 8) |
                   (uint32_t)rx[11];
    }
    return true;
}
#endif
