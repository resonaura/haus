/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "haus/net/mqtt.h"

#include <string.h>
#include <unistd.h>

static size_t mqtt_encode_rem_len(size_t len, uint8_t out[4]) {
    size_t n = 0U;
    do {
        uint8_t byte = (uint8_t)(len % 128U);
        len /= 128U;
        if (len > 0U) byte |= 0x80U;
        out[n++] = byte;
    } while (len > 0U && n < 4U);
    return n;
}

static bool mqtt_read_exact(haus_mqtt_client_t *c, uint8_t *dst, size_t len) {
    size_t got = 0U;
    while (got < len) {
        int n = haus_net_recv_some(c->fd, c->tls, dst + got, len - got);
        if (n <= 0) return false;
        got += (size_t)n;
    }
    return true;
}

static bool mqtt_read_packet(haus_mqtt_client_t *c, uint8_t *out_hdr, size_t *out_len) {
    uint8_t hdr = 0U;
    if (!mqtt_read_exact(c, &hdr, 1U)) return false;
    size_t rem_len = 0U, mult = 1U;
    for (unsigned i = 0; i < 4U; ++i) {
        uint8_t b = 0U;
        if (!mqtt_read_exact(c, &b, 1U)) return false;
        rem_len += (size_t)(b & 0x7fU) * mult;
        if ((b & 0x80U) == 0U) break;
        if (i == 3U) return false;
        mult *= 128U;
    }
    if (rem_len > sizeof(c->rx_buf)) return false;
    if (rem_len > 0U && !mqtt_read_exact(c, c->rx_buf, rem_len)) return false;
    *out_hdr = hdr;
    *out_len = rem_len;
    return true;
}

static size_t mqtt_put_str(uint8_t *dst, size_t cap, size_t pos, const char *s) {
    size_t n = strlen(s);
    if (n > 0xffffU || pos + 2U + n > cap) return 0U;
    dst[pos] = (uint8_t)(n >> 8);
    dst[pos + 1U] = (uint8_t)(n & 0xffU);
    memcpy(dst + pos + 2U, s, n);
    return pos + 2U + n;
}

void haus_mqtt_init(haus_mqtt_client_t *c, uint16_t keepalive_s) {
    if (!c) return;
    memset(c, 0, sizeof(*c));
    c->fd = -1;
    c->next_pkt_id = 1U;
    c->keepalive_s = keepalive_s ? keepalive_s : 30U;
    haus_backoff_init(&c->backoff, 1000U, 60000U);
}

bool haus_mqtt_connect(haus_mqtt_client_t *c, const haus_net_policy_t *policy,
                       const haus_net_addr_t *addr, const char *client_id, const char *username,
                       const char *password, const haus_tls_ops_t *tls, uint32_t timeout_ms) {
    if (!c || !policy || !addr || !client_id || client_id[0] == '\0') return false;
    haus_mqtt_disconnect(c);
    uint32_t cap = tls ? HAUS_NET_CAP_MQTTS : HAUS_NET_CAP_MQTT;
    int fd = haus_net_tcp_connect(policy, addr, cap, timeout_ms);
    if (fd < 0) return false;

    char host[64];
    if (haus_net_addr_format(addr, host, sizeof(host)) <= 0) {
        close(fd);
        return false;
    }
    if (tls && tls->connect_tls(tls->tls_ctx, fd, host) != 0) {
        close(fd);
        return false;
    }
    c->fd = fd;
    c->tls = tls;

    uint8_t body[512];
    size_t pos = 0U;
    body[pos++] = 0x00U;
    body[pos++] = 0x04U;
    memcpy(body + pos, "MQTT", 4U);
    pos += 4U;
    body[pos++] = 0x04U; // Protocol level 4 (MQTT 3.1.1)
    uint8_t flags = 0x02U; // Clean Session
    if (username && username[0] != '\0') flags |= 0x80U;
    if (password && password[0] != '\0') flags |= 0x40U;
    body[pos++] = flags;
    body[pos++] = (uint8_t)(c->keepalive_s >> 8);
    body[pos++] = (uint8_t)(c->keepalive_s & 0xffU);
    pos = mqtt_put_str(body, sizeof(body), pos, client_id);
    if (pos == 0U) goto fail;
    if (flags & 0x80U) {
        pos = mqtt_put_str(body, sizeof(body), pos, username);
        if (pos == 0U) goto fail;
    }
    if (flags & 0x40U) {
        pos = mqtt_put_str(body, sizeof(body), pos, password);
        if (pos == 0U) goto fail;
    }

    uint8_t rem[4];
    size_t rlen = mqtt_encode_rem_len(pos, rem);
    c->tx_buf[0] = 0x10U; // CONNECT
    memcpy(c->tx_buf + 1U, rem, rlen);
    memcpy(c->tx_buf + 1U + rlen, body, pos);
    if (!haus_net_send_all(c->fd, c->tls, c->tx_buf, 1U + rlen + pos)) goto fail;

    uint8_t hdr = 0U;
    size_t rx_len = 0U;
    if (!mqtt_read_packet(c, &hdr, &rx_len) || hdr != 0x20U || rx_len != 2U || c->rx_buf[1] != 0U)
        goto fail;

    c->connected = true;
    haus_backoff_reset(&c->backoff);
    return true;

fail:
    haus_mqtt_disconnect(c);
    return false;
}

bool haus_mqtt_publish(haus_mqtt_client_t *c, const char *topic, const uint8_t *payload,
                       size_t payload_len, uint8_t qos, bool retain) {
    if (!c || !c->connected || !topic || qos > 1U || payload_len > HAUS_MQTT_MAX_PAYLOAD)
        return false;
    uint8_t body[HAUS_MQTT_BUF_SIZE - 8U];
    size_t pos = mqtt_put_str(body, sizeof(body), 0U, topic);
    if (pos == 0U) return false;
    uint16_t pid = 0U;
    if (qos == 1U) {
        pid = c->next_pkt_id++;
        if (c->next_pkt_id == 0U) c->next_pkt_id = 1U;
        if (pos + 2U > sizeof(body)) return false;
        body[pos++] = (uint8_t)(pid >> 8);
        body[pos++] = (uint8_t)(pid & 0xffU);
    }
    if (pos + payload_len > sizeof(body)) return false;
    if (payload_len > 0U && payload) memcpy(body + pos, payload, payload_len);
    pos += payload_len;

    uint8_t rem[4];
    size_t rlen = mqtt_encode_rem_len(pos, rem);
    c->tx_buf[0] = (uint8_t)(0x30U | ((qos & 0x03U) << 1) | (retain ? 0x01U : 0x00U));
    memcpy(c->tx_buf + 1U, rem, rlen);
    memcpy(c->tx_buf + 1U + rlen, body, pos);
    if (!haus_net_send_all(c->fd, c->tls, c->tx_buf, 1U + rlen + pos)) return false;

    if (qos == 1U) {
        uint8_t hdr = 0U;
        size_t rx_len = 0U;
        if (!mqtt_read_packet(c, &hdr, &rx_len) || hdr != 0x40U || rx_len != 2U) return false;
        uint16_t ack_id = (uint16_t)(((uint16_t)c->rx_buf[0] << 8) | c->rx_buf[1]);
        if (ack_id != pid) return false;
    }
    return true;
}

bool haus_mqtt_subscribe(haus_mqtt_client_t *c, const char *topic_filter, uint8_t qos) {
    if (!c || !c->connected || !topic_filter || qos > 1U) return false;
    uint16_t pid = c->next_pkt_id++;
    if (c->next_pkt_id == 0U) c->next_pkt_id = 1U;
    uint8_t body[256];
    body[0] = (uint8_t)(pid >> 8);
    body[1] = (uint8_t)(pid & 0xffU);
    size_t pos = mqtt_put_str(body, sizeof(body) - 1U, 2U, topic_filter);
    if (pos == 0U) return false;
    body[pos++] = qos;

    uint8_t rem[4];
    size_t rlen = mqtt_encode_rem_len(pos, rem);
    c->tx_buf[0] = 0x82U; // SUBSCRIBE (QoS 1 fixed bits)
    memcpy(c->tx_buf + 1U, rem, rlen);
    memcpy(c->tx_buf + 1U + rlen, body, pos);
    if (!haus_net_send_all(c->fd, c->tls, c->tx_buf, 1U + rlen + pos)) return false;

    uint8_t hdr = 0U;
    size_t rx_len = 0U;
    if (!mqtt_read_packet(c, &hdr, &rx_len) || hdr != 0x90U || rx_len < 3U) return false;
    uint16_t ack_id = (uint16_t)(((uint16_t)c->rx_buf[0] << 8) | c->rx_buf[1]);
    return ack_id == pid && c->rx_buf[2] != 0x80U;
}

bool haus_mqtt_ping(haus_mqtt_client_t *c) {
    if (!c || !c->connected) return false;
    static const uint8_t pingreq[2] = {0xc0U, 0x00U};
    if (!haus_net_send_all(c->fd, c->tls, pingreq, sizeof(pingreq))) return false;
    uint8_t hdr = 0U;
    size_t rx_len = 0U;
    return mqtt_read_packet(c, &hdr, &rx_len) && hdr == 0xd0U && rx_len == 0U;
}

bool haus_mqtt_poll(haus_mqtt_client_t *c, haus_mqtt_message_t *out_msg) {
    if (!c || !c->connected || !out_msg) return false;
    uint8_t hdr = 0U;
    size_t rx_len = 0U;
    if (!mqtt_read_packet(c, &hdr, &rx_len)) return false;
    if ((hdr & 0xf0U) != 0x30U || rx_len < 2U) return false;

    memset(out_msg, 0, sizeof(*out_msg));
    out_msg->qos = (uint8_t)((hdr >> 1) & 0x03U);
    out_msg->retain = (hdr & 0x01U) != 0U;
    uint16_t tlen = (uint16_t)(((uint16_t)c->rx_buf[0] << 8) | c->rx_buf[1]);
    if (2U + tlen > rx_len || tlen >= sizeof(out_msg->topic)) return false;
    memcpy(out_msg->topic, c->rx_buf + 2U, tlen);
    out_msg->topic[tlen] = '\0';

    size_t pos = 2U + tlen;
    if (out_msg->qos == 1U) {
        if (pos + 2U > rx_len) return false;
        out_msg->packet_id = (uint16_t)(((uint16_t)c->rx_buf[pos] << 8) | c->rx_buf[pos + 1U]);
        pos += 2U;
        uint8_t puback[4] = {0x40U, 0x02U, (uint8_t)(out_msg->packet_id >> 8),
                             (uint8_t)(out_msg->packet_id & 0xffU)};
        if (!haus_net_send_all(c->fd, c->tls, puback, sizeof(puback))) return false;
    }
    size_t plen = rx_len - pos;
    if (plen > HAUS_MQTT_MAX_PAYLOAD) plen = HAUS_MQTT_MAX_PAYLOAD;
    if (plen > 0U) memcpy(out_msg->payload, c->rx_buf + pos, plen);
    out_msg->payload_len = plen;
    return true;
}

void haus_mqtt_disconnect(haus_mqtt_client_t *c) {
    if (!c) return;
    if (c->connected && c->fd >= 0) {
        static const uint8_t disc[2] = {0xe0U, 0x00U};
        (void)haus_net_send_all(c->fd, c->tls, disc, sizeof(disc));
    }
    if (c->tls && c->fd >= 0) c->tls->close_tls(c->tls->tls_ctx);
    if (c->fd >= 0) close(c->fd);
    c->fd = -1;
    c->tls = NULL;
    c->connected = false;
}
