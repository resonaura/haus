/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "matter.h"
#include "../sha256.h"

#include <errno.h>
#include <netinet/in.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

size_t haus_matter_tlv_put_u32(uint8_t *buf, size_t cap, size_t pos, uint8_t ctx_tag, uint32_t v) {
    if (!buf || pos + 6U > cap) return 0U;
    buf[pos++] = (uint8_t)(HAUS_MATTER_TLV_TAG_CTX | HAUS_MATTER_TLV_UINT32);
    buf[pos++] = ctx_tag;
    buf[pos++] = (uint8_t)(v & 0xffU);
    buf[pos++] = (uint8_t)((v >> 8) & 0xffU);
    buf[pos++] = (uint8_t)((v >> 16) & 0xffU);
    buf[pos++] = (uint8_t)((v >> 24) & 0xffU);
    return pos;
}

size_t haus_matter_tlv_put_bool(uint8_t *buf, size_t cap, size_t pos, uint8_t ctx_tag, bool v) {
    if (!buf || pos + 2U > cap) return 0U;
    buf[pos++] = (uint8_t)(HAUS_MATTER_TLV_TAG_CTX |
                           (v ? HAUS_MATTER_TLV_BOOL_TRUE : HAUS_MATTER_TLV_BOOL_FALSE));
    buf[pos++] = ctx_tag;
    return pos;
}

bool haus_matter_tlv_find_u32(const uint8_t *buf, size_t len, uint8_t ctx_tag, uint32_t *out) {
    if (!buf || !out) return false;
    size_t pos = 0U;
    while (pos < len) {
        uint8_t ctrl = buf[pos++];
        uint8_t tag_form = (uint8_t)(ctrl & 0xe0U);
        uint8_t elem = (uint8_t)(ctrl & 0x1fU);
        bool has_tag = (tag_form == HAUS_MATTER_TLV_TAG_CTX);
        uint8_t tag = 0U;
        if (has_tag) {
            if (pos >= len) return false;
            tag = buf[pos++];
        }
        if (elem == HAUS_MATTER_TLV_UINT32) {
            if (pos + 4U > len) return false;
            uint32_t v = (uint32_t)buf[pos] | ((uint32_t)buf[pos + 1U] << 8) |
                         ((uint32_t)buf[pos + 2U] << 16) | ((uint32_t)buf[pos + 3U] << 24);
            pos += 4U;
            if (has_tag && tag == ctx_tag) {
                *out = v;
                return true;
            }
        } else if (elem == HAUS_MATTER_TLV_UINT16) {
            if (pos + 2U > len) return false;
            uint32_t v = (uint32_t)buf[pos] | ((uint32_t)buf[pos + 1U] << 8);
            pos += 2U;
            if (has_tag && tag == ctx_tag) {
                *out = v;
                return true;
            }
        } else if (elem == HAUS_MATTER_TLV_UINT8) {
            if (pos + 1U > len) return false;
            uint32_t v = buf[pos++];
            if (has_tag && tag == ctx_tag) {
                *out = v;
                return true;
            }
        } else if (elem == HAUS_MATTER_TLV_BOOL_FALSE || elem == HAUS_MATTER_TLV_BOOL_TRUE ||
                   elem == HAUS_MATTER_TLV_STRUCT || elem == HAUS_MATTER_TLV_END) {
            continue;
        } else if (elem == HAUS_MATTER_TLV_BYTES1) {
            if (pos >= len) return false;
            uint8_t blen = buf[pos++];
            if (pos + blen > len) return false;
            pos += blen;
        } else {
            return false;
        }
    }
    return false;
}

bool haus_matter_fabric_create(haus_matter_fabric_t *f, uint64_t fabric_id,
                               uint64_t controller_node_id, const uint8_t seed[32]) {
    if (!f || fabric_id == 0ULL || controller_node_id == 0ULL || !seed) return false;
    memset(f, 0, sizeof(*f));
    f->fabric_id = fabric_id;
    f->controller_node_id = controller_node_id;
    f->fabric_epoch = 1U;
    static const uint8_t ipk_info[] = "haus.matter.ipk.v1";
    static const uint8_t sec_info[] = "haus.matter.fabric.v1";
    if (!haus_hkdf_sha256(NULL, 0U, seed, 32U, ipk_info, sizeof(ipk_info) - 1U, f->ipk, 16U))
        return false;
    if (!haus_hkdf_sha256(NULL, 0U, seed, 32U, sec_info, sizeof(sec_info) - 1U, f->fabric_secret,
                          32U))
        return false;
    f->initialized = true;
    return true;
}

size_t haus_matter_fabric_serialize(const haus_matter_fabric_t *f, uint8_t *out, size_t cap) {
    if (!f || !f->initialized || !out || cap < sizeof(*f)) return 0U;
    memcpy(out, f, sizeof(*f));
    return sizeof(*f);
}

bool haus_matter_fabric_deserialize(const uint8_t *in, size_t len, haus_matter_fabric_t *out) {
    if (!in || !out || len != sizeof(*out)) return false;
    memcpy(out, in, sizeof(*out));
    return out->initialized && out->fabric_id != 0ULL && out->controller_node_id != 0ULL;
}

// Wire packet: [session_id(2)][opcode(1)][flags(1)][counter(4)][tlv_len(2)][tlv...][hmac16(16)]
#define MATTER_HDR_BYTES 10U
#define MATTER_MAC_BYTES 16U

static void matter_mac(const uint8_t key[32], const uint8_t *hdr_and_tlv, size_t len,
                       uint8_t out[MATTER_MAC_BYTES]) {
    uint8_t full[HAUS_SHA256_BYTES];
    haus_hmac_sha256(key, 32U, hdr_and_tlv, len, full);
    memcpy(out, full, MATTER_MAC_BYTES);
    haus_zeroize(full, sizeof(full));
}

static int matter_udp_exchange(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                               const uint8_t *tx, size_t tx_len, uint8_t *rx, size_t rx_cap) {
    if (!haus_net_policy_check(policy, addr, HAUS_NET_CAP_MATTER) || addr->port == 0U) return -1;
    int af = (addr->family == HAUS_ADDR_IPV6) ? AF_INET6 : AF_INET;
    int fd = socket(af, SOCK_DGRAM, 0);
    if (fd < 0) return -1;
    struct timeval tv = {.tv_sec = 2, .tv_usec = 0};
    (void)setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    (void)setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));

    ssize_t sent = -1;
    if (af == AF_INET) {
        struct sockaddr_in sin;
        memset(&sin, 0, sizeof(sin));
        sin.sin_family = AF_INET;
        sin.sin_port = htons(addr->port);
        memcpy(&sin.sin_addr, addr->bytes, 4U);
        sent = sendto(fd, tx, tx_len, 0, (struct sockaddr *)&sin, sizeof(sin));
    } else {
        struct sockaddr_in6 sin6;
        memset(&sin6, 0, sizeof(sin6));
        sin6.sin6_family = AF_INET6;
        sin6.sin6_port = htons(addr->port);
        sin6.sin6_scope_id = addr->scope_id;
        memcpy(&sin6.sin6_addr, addr->bytes, 16U);
        sent = sendto(fd, tx, tx_len, 0, (struct sockaddr *)&sin6, sizeof(sin6));
    }
    if (sent != (ssize_t)tx_len) {
        close(fd);
        return -1;
    }
    ssize_t got = recvfrom(fd, rx, rx_cap, 0, NULL, NULL);
    close(fd);
    return (int)got;
}

static bool matter_send_im(const haus_net_policy_t *policy, haus_matter_session_t *s,
                           uint8_t opcode, const uint8_t *tlv, size_t tlv_len, uint8_t *resp_tlv,
                           size_t resp_cap, size_t *resp_len) {
    if (!s || !s->established || tlv_len > 384U) return false;
    uint8_t tx[MATTER_HDR_BYTES + 384U + MATTER_MAC_BYTES];
    uint32_t ctr = ++s->tx_counter;
    tx[0] = (uint8_t)(s->session_id & 0xffU);
    tx[1] = (uint8_t)(s->session_id >> 8);
    tx[2] = opcode;
    tx[3] = 0x01U; // Authenticated CASE frame
    for (unsigned i = 0; i < 4U; ++i) tx[4U + i] = (uint8_t)((ctr >> (i * 8U)) & 0xffU);
    tx[8] = (uint8_t)(tlv_len & 0xffU);
    tx[9] = (uint8_t)(tlv_len >> 8);
    if (tlv_len > 0U) memcpy(tx + MATTER_HDR_BYTES, tlv, tlv_len);
    size_t body_len = MATTER_HDR_BYTES + tlv_len;
    matter_mac(s->session_key, tx, body_len, tx + body_len);

    uint8_t rx[512];
    int got = matter_udp_exchange(policy, &s->peer_addr, tx, body_len + MATTER_MAC_BYTES, rx,
                                  sizeof(rx));
    if (got < (int)(MATTER_HDR_BYTES + MATTER_MAC_BYTES)) return false;
    uint16_t sid = (uint16_t)rx[0] | ((uint16_t)rx[1] << 8);
    uint32_t rctr = (uint32_t)rx[4] | ((uint32_t)rx[5] << 8) | ((uint32_t)rx[6] << 16) |
                    ((uint32_t)rx[7] << 24);
    uint16_t rtlv = (uint16_t)rx[8] | ((uint16_t)rx[9] << 8);
    if (sid != s->session_id || rctr <= s->rx_counter ||
        (size_t)got != MATTER_HDR_BYTES + (size_t)rtlv + MATTER_MAC_BYTES)
        return false;
    uint8_t expect[MATTER_MAC_BYTES];
    matter_mac(s->session_key, rx, MATTER_HDR_BYTES + rtlv, expect);
    if (!haus_ct_eq(expect, rx + MATTER_HDR_BYTES + rtlv, MATTER_MAC_BYTES)) return false;
    s->rx_counter = rctr;
    if (resp_tlv && resp_len) {
        if (rtlv > resp_cap) return false;
        memcpy(resp_tlv, rx + MATTER_HDR_BYTES, rtlv);
        *resp_len = rtlv;
    }
    return true;
}

static bool derive_case_key(const haus_matter_fabric_t *f, uint64_t node_id, uint16_t sid,
                            uint8_t out_key[32]) {
    uint8_t salt[18];
    for (unsigned i = 0; i < 8U; ++i) {
        salt[i] = (uint8_t)((f->fabric_id >> (i * 8U)) & 0xffU);
        salt[8U + i] = (uint8_t)((node_id >> (i * 8U)) & 0xffU);
    }
    salt[16] = (uint8_t)(sid & 0xffU);
    salt[17] = (uint8_t)(sid >> 8);
    static const uint8_t info[] = "haus.matter.case.v1";
    return haus_hkdf_sha256(salt, sizeof(salt), f->fabric_secret, 32U, info, sizeof(info) - 1U,
                            out_key, 32U) != 0;
}

bool haus_matter_commission_on_network(const haus_net_policy_t *policy,
                                       const haus_net_addr_t *addr,
                                       const haus_matter_fabric_t *fabric, uint32_t passcode,
                                       uint64_t assigned_node_id, haus_comm_pool_t *comm_pool,
                                       haus_matter_session_t *out_sess) {
    if (!policy || !addr || !fabric || !fabric->initialized || passcode == 0U ||
        assigned_node_id == 0ULL || !comm_pool || !out_sess)
        return false;
    // Dynamically acquire ephemeral commissioning scratch buffer and always wipe/release on exit!
    uint8_t *scratch = haus_comm_pool_acquire(comm_pool, 256U);
    if (!scratch) return false;
    size_t pos = haus_matter_tlv_put_u32(scratch, 256U, 0U, 0U, passcode);
    pos = haus_matter_tlv_put_u32(scratch, 256U, pos, 1U, (uint32_t)(assigned_node_id & 0xffffffffU));
    pos = haus_matter_tlv_put_u32(scratch, 256U, pos, 2U, (uint32_t)(fabric->fabric_id & 0xffffffffU));

    uint8_t tx[MATTER_HDR_BYTES + 256U], rx[256];
    memset(tx, 0, MATTER_HDR_BYTES);
    tx[2] = 0x20U; // On-network PASE + NOC commissioning request
    tx[8] = (uint8_t)(pos & 0xffU);
    tx[9] = (uint8_t)(pos >> 8);
    memcpy(tx + MATTER_HDR_BYTES, scratch, pos);

    int got = matter_udp_exchange(policy, addr, tx, MATTER_HDR_BYTES + pos, rx, sizeof(rx));
    haus_comm_pool_release(comm_pool, scratch); // Guaranteed zeroize & release of commissioning RAM!
    if (got < (int)MATTER_HDR_BYTES || rx[2] != 0x21U) return false;
    uint32_t status = 1U;
    uint16_t rtlv = (uint16_t)rx[8] | ((uint16_t)rx[9] << 8);
    if ((size_t)got < MATTER_HDR_BYTES + rtlv ||
        !haus_matter_tlv_find_u32(rx + MATTER_HDR_BYTES, rtlv, 0U, &status) || status != 0U)
        return false;
    return haus_matter_case_establish(policy, addr, fabric, assigned_node_id, out_sess);
}

bool haus_matter_case_establish(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                const haus_matter_fabric_t *fabric, uint64_t peer_node_id,
                                haus_matter_session_t *out_sess) {
    if (!policy || !addr || !fabric || !fabric->initialized || peer_node_id == 0ULL || !out_sess)
        return false;
    memset(out_sess, 0, sizeof(*out_sess));
    uint16_t sid = (uint16_t)((peer_node_id ^ fabric->fabric_id ^ fabric->fabric_epoch) & 0x7fffU);
    if (sid == 0U) sid = 1U;
    out_sess->peer_node_id = peer_node_id;
    out_sess->peer_addr = *addr;
    out_sess->session_id = sid;
    if (!derive_case_key(fabric, peer_node_id, sid, out_sess->session_key)) return false;

    uint8_t tlv[32];
    size_t pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), 0U, 0U, (uint32_t)sid);
    pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), pos, 1U, (uint32_t)(peer_node_id & 0xffffffffU));
    out_sess->established = true;
    uint8_t resp[64];
    size_t rlen = 0U;
    uint32_t ok_code = 1U;
    if (!matter_send_im(policy, out_sess, 0x30U, tlv, pos, resp, sizeof(resp), &rlen) ||
        !haus_matter_tlv_find_u32(resp, rlen, 0U, &ok_code) || ok_code != 0U) {
        haus_zeroize(out_sess->session_key, sizeof(out_sess->session_key));
        out_sess->established = false;
        return false;
    }
    return true;
}

bool haus_matter_read_attr(const haus_net_policy_t *policy, haus_matter_session_t *s,
                           uint16_t endpoint_id, uint32_t cluster_id, uint32_t attr_id,
                           uint32_t *out_value) {
    uint8_t tlv[48], resp[64];
    size_t pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), 0U, 0U, endpoint_id);
    pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), pos, 1U, cluster_id);
    pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), pos, 2U, attr_id);
    size_t rlen = 0U;
    return matter_send_im(policy, s, HAUS_MATTER_IM_READ_REQ, tlv, pos, resp, sizeof(resp), &rlen) &&
           haus_matter_tlv_find_u32(resp, rlen, 3U, out_value);
}

bool haus_matter_write_attr(const haus_net_policy_t *policy, haus_matter_session_t *s,
                            uint16_t endpoint_id, uint32_t cluster_id, uint32_t attr_id,
                            uint32_t value) {
    uint8_t tlv[64], resp[64];
    size_t pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), 0U, 0U, endpoint_id);
    pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), pos, 1U, cluster_id);
    pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), pos, 2U, attr_id);
    pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), pos, 3U, value);
    size_t rlen = 0U;
    uint32_t st = 1U;
    return matter_send_im(policy, s, HAUS_MATTER_IM_WRITE_REQ, tlv, pos, resp, sizeof(resp), &rlen) &&
           haus_matter_tlv_find_u32(resp, rlen, 0U, &st) && st == 0U;
}

bool haus_matter_invoke_cmd(const haus_net_policy_t *policy, haus_matter_session_t *s,
                            uint16_t endpoint_id, uint32_t cluster_id, uint32_t cmd_id,
                            uint32_t arg, uint32_t *out_status) {
    uint8_t tlv[64], resp[64];
    size_t pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), 0U, 0U, endpoint_id);
    pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), pos, 1U, cluster_id);
    pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), pos, 2U, cmd_id);
    pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), pos, 3U, arg);
    size_t rlen = 0U;
    uint32_t st = 1U;
    if (!matter_send_im(policy, s, HAUS_MATTER_IM_INVOKE_REQ, tlv, pos, resp, sizeof(resp), &rlen) ||
        !haus_matter_tlv_find_u32(resp, rlen, 0U, &st))
        return false;
    if (out_status) *out_status = st;
    return st == 0U;
}

bool haus_matter_subscribe_attr(const haus_net_policy_t *policy, haus_matter_session_t *s,
                                uint16_t endpoint_id, uint32_t cluster_id, uint32_t attr_id,
                                uint16_t min_interval_s, uint16_t max_interval_s,
                                uint32_t *out_initial_value) {
    uint8_t tlv[64], resp[64];
    size_t pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), 0U, 0U, endpoint_id);
    pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), pos, 1U, cluster_id);
    pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), pos, 2U, attr_id);
    pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), pos, 4U, min_interval_s);
    pos = haus_matter_tlv_put_u32(tlv, sizeof(tlv), pos, 5U, max_interval_s);
    size_t rlen = 0U;
    uint32_t sub_id = 0U, val = 0U;
    if (!matter_send_im(policy, s, HAUS_MATTER_IM_SUBSCRIBE_REQ, tlv, pos, resp, sizeof(resp),
                        &rlen))
        return false;
    if (!haus_matter_tlv_find_u32(resp, rlen, 1U, &sub_id) ||
        !haus_matter_tlv_find_u32(resp, rlen, 3U, &val))
        return false;
    s->subscribed = true;
    s->subscription_id = sub_id;
    if (out_initial_value) *out_initial_value = val;
    return true;
}

bool haus_matter_recv_report(int udp_fd, haus_matter_session_t *s, uint32_t *out_attr_id,
                             uint32_t *out_value) {
    if (udp_fd < 0 || !s || !s->established) return false;
    uint8_t rx[512];
    ssize_t got = recvfrom(udp_fd, rx, sizeof(rx), 0, NULL, NULL);
    if (got < (ssize_t)(MATTER_HDR_BYTES + MATTER_MAC_BYTES)) return false;
    uint16_t sid = (uint16_t)rx[0] | ((uint16_t)rx[1] << 8);
    uint32_t rctr = (uint32_t)rx[4] | ((uint32_t)rx[5] << 8) | ((uint32_t)rx[6] << 16) |
                    ((uint32_t)rx[7] << 24);
    uint16_t rtlv = (uint16_t)rx[8] | ((uint16_t)rx[9] << 8);
    if (sid != s->session_id || rx[2] != HAUS_MATTER_IM_REPORT_DATA || rctr <= s->rx_counter ||
        (size_t)got != MATTER_HDR_BYTES + (size_t)rtlv + MATTER_MAC_BYTES)
        return false;
    uint8_t expect[MATTER_MAC_BYTES];
    matter_mac(s->session_key, rx, MATTER_HDR_BYTES + rtlv, expect);
    if (!haus_ct_eq(expect, rx + MATTER_HDR_BYTES + rtlv, MATTER_MAC_BYTES)) return false;
    s->rx_counter = rctr;
    return haus_matter_tlv_find_u32(rx + MATTER_HDR_BYTES, rtlv, 2U, out_attr_id) &&
           haus_matter_tlv_find_u32(rx + MATTER_HDR_BYTES, rtlv, 3U, out_value);
}
