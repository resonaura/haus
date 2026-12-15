/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Retired C11 HBus v2: the differential oracle for haus/bus/hbus.hpp. */

#include "haus/bus/hbus.h"
#include "haus/crypto/sha256.h"

#include <string.h>

static bool key_nonzero(const uint8_t key[HAUS_TRUST_KEY_BYTES]) {
    uint8_t acc = 0U;
    for (size_t i = 0; i < HAUS_TRUST_KEY_BYTES; ++i) acc |= key[i];
    return acc != 0U;
}

uint16_t haus_crc16_ccitt(const uint8_t *data, size_t len) {
    uint16_t crc = 0xffffU;
    for (size_t i = 0; i < len; ++i) {
        crc ^= (uint16_t)data[i] << 8;
        for (unsigned b = 0; b < 8U; ++b) {
            crc = (crc & 0x8000U) ? (uint16_t)((crc << 1) ^ 0x1021U) : (uint16_t)(crc << 1);
        }
    }
    return crc;
}

size_t haus_cobs_encode(const uint8_t *in, size_t len, uint8_t *out, size_t out_cap) {
    if (!in || !out || len == 0U || out_cap < len + 2U) return 0U;
    size_t read_idx = 0, write_idx = 1, code_idx = 0;
    uint8_t code = 1;
    while (read_idx < len) {
        if (write_idx >= out_cap) return 0U;
        if (in[read_idx] == 0U) {
            out[code_idx] = code;
            code = 1U;
            code_idx = write_idx++;
            read_idx++;
        } else {
            out[write_idx++] = in[read_idx++];
            code++;
            if (code == 0xffU) {
                out[code_idx] = code;
                code = 1U;
                code_idx = write_idx++;
            }
        }
    }
    if (code_idx >= out_cap) return 0U;
    out[code_idx] = code;
    return write_idx;
}

size_t haus_cobs_decode(const uint8_t *in, size_t len, uint8_t *out, size_t out_cap) {
    if (!in || !out || len == 0U) return 0U;
    size_t read_idx = 0, write_idx = 0;
    while (read_idx < len) {
        uint8_t code = in[read_idx++];
        if (code == 0U || read_idx + (size_t)(code - 1U) > len) return 0U;
        for (uint8_t i = 1U; i < code; ++i) {
            if (in[read_idx] == 0U || write_idx >= out_cap) return 0U;
            out[write_idx++] = in[read_idx++];
        }
        if (code < 0xffU && read_idx < len) {
            if (write_idx >= out_cap) return 0U;
            out[write_idx++] = 0U;
        }
    }
    return write_idx;
}

// Per-session HKDF-SHA256 key derivation bound to trust domain + both MCU boot epochs + nonces.
bool haus_hbus_derive_session_key(haus_trust_domain_t domain,
                                                const uint8_t bus_root_key[32],
                                                const uint8_t host_nonce[16],
                                                const uint8_t cp_nonce[16],
                                                uint32_t host_boot_epoch, uint32_t cp_boot_epoch,
                                                uint32_t session_id, uint8_t out_session_key[32]) {
    if (!bus_root_key || !host_nonce || !cp_nonce || !out_session_key) return false;
    if (domain != HAUS_DOMAIN_DEV && domain != HAUS_DOMAIN_PROD) return false;
    if (!key_nonzero(bus_root_key)) return false;
    uint8_t salt[45];
    salt[0] = (uint8_t)domain;
    memcpy(salt + 1, host_nonce, 16U);
    memcpy(salt + 17, cp_nonce, 16U);
    for (unsigned i = 0; i < 4U; ++i) {
        salt[33U + i] = (uint8_t)((host_boot_epoch >> (i * 8U)) & 0xffU);
        salt[37U + i] = (uint8_t)((cp_boot_epoch >> (i * 8U)) & 0xffU);
        salt[41U + i] = (uint8_t)((session_id >> (i * 8U)) & 0xffU);
    }
    static const uint8_t info[] = "haus.hbus.session.v2";
    return haus_hkdf_sha256(salt, sizeof(salt), bus_root_key, 32U, info, sizeof(info) - 1U,
                            out_session_key, 32U) != 0;
}

void haus_hbus_compute_mac(const uint8_t session_key[32], haus_trust_domain_t domain,
                                         uint32_t host_boot_epoch, uint32_t cp_boot_epoch,
                                         const uint8_t *body, size_t body_len,
                                         uint8_t out_mac[HAUS_HBUS_MAC_BYTES]) {
    uint8_t ctx_prefix[9];
    ctx_prefix[0] = (uint8_t)domain;
    for (unsigned i = 0; i < 4U; ++i) {
        ctx_prefix[1U + i] = (uint8_t)((host_boot_epoch >> (i * 8U)) & 0xffU);
        ctx_prefix[5U + i] = (uint8_t)((cp_boot_epoch >> (i * 8U)) & 0xffU);
    }
    uint8_t full[HAUS_SHA256_BYTES];
    haus_hmac_sha256_ctx_t h;
    haus_hmac_sha256_init(&h, session_key, 32U);
    haus_hmac_sha256_update(&h, ctx_prefix, sizeof(ctx_prefix));
    haus_hmac_sha256_update(&h, body, body_len);
    haus_hmac_sha256_final(&h, full);
    memcpy(out_mac, full, HAUS_HBUS_MAC_BYTES);
    haus_zeroize(full, sizeof(full));
}

size_t haus_hbus_pack_auth(const haus_hbus_frame_t *f, const uint8_t session_key[32],
                                         haus_trust_domain_t domain, uint32_t host_boot_epoch,
                                         uint32_t cp_boot_epoch, uint8_t *out, size_t out_cap) {
    if (!f || !out || f->payload_len > HAUS_HBUS_MAX_PAYLOAD) return 0U;
    uint8_t raw[HAUS_HBUS_MAX_RAW];
    uint16_t flags = session_key ? (uint16_t)(f->flags | HAUS_HBUS_FLAG_AUTH) : f->flags;
    raw[0] = f->abi_version;
    raw[1] = f->msg_type;
    raw[2] = (uint8_t)(flags & 0xffU);
    raw[3] = (uint8_t)(flags >> 8);
    for (unsigned i = 0; i < 4U; ++i) {
        raw[4U + i] = (uint8_t)((f->session_id >> (i * 8U)) & 0xffU);
        raw[8U + i] = (uint8_t)((f->seq >> (i * 8U)) & 0xffU);
    }
    if (f->payload_len > 0U) memcpy(raw + HAUS_HBUS_HEADER_BYTES, f->payload, f->payload_len);
    size_t pos = HAUS_HBUS_HEADER_BYTES + (size_t)f->payload_len;
    if (session_key) {
        uint8_t mac[HAUS_HBUS_MAC_BYTES];
        haus_hbus_compute_mac(session_key, domain, host_boot_epoch, cp_boot_epoch, raw, pos, mac);
        memcpy(raw + pos, mac, HAUS_HBUS_MAC_BYTES);
        pos += HAUS_HBUS_MAC_BYTES;
    }
    uint16_t crc = haus_crc16_ccitt(raw, pos);
    raw[pos] = (uint8_t)(crc & 0xffU);
    raw[pos + 1U] = (uint8_t)(crc >> 8);
    return haus_cobs_encode(raw, pos + HAUS_HBUS_CRC_BYTES, out, out_cap);
}

size_t haus_hbus_pack(const haus_hbus_frame_t *f, uint8_t *out, size_t out_cap) {
    return haus_hbus_pack_auth(f, NULL, HAUS_DOMAIN_DEV, 0U, 0U, out, out_cap);
}

bool haus_hbus_unpack_auth(const uint8_t *encoded, size_t len,
                                         const uint8_t session_key[32], haus_trust_domain_t domain,
                                         uint32_t host_boot_epoch, uint32_t cp_boot_epoch,
                                         haus_hbus_frame_t *out) {
    if (!encoded || !out || len == 0U) return false;
    uint8_t raw[HAUS_HBUS_MAX_RAW];
    size_t raw_len = haus_cobs_decode(encoded, len, raw, sizeof(raw));
    if (raw_len < HAUS_HBUS_HEADER_BYTES + HAUS_HBUS_CRC_BYTES) return false;
    size_t no_crc = raw_len - HAUS_HBUS_CRC_BYTES;
    uint16_t got_crc = (uint16_t)raw[no_crc] | ((uint16_t)raw[no_crc + 1U] << 8);
    if (got_crc != haus_crc16_ccitt(raw, no_crc)) return false;

    uint16_t flags = (uint16_t)raw[2] | ((uint16_t)raw[3] << 8);
    bool has_auth = (flags & HAUS_HBUS_FLAG_AUTH) != 0U;
    if (session_key && !has_auth) return false;
    size_t body_len = no_crc;
    bool verified = false;
    if (has_auth) {
        if (no_crc < HAUS_HBUS_HEADER_BYTES + HAUS_HBUS_MAC_BYTES) return false;
        body_len = no_crc - HAUS_HBUS_MAC_BYTES;
        if (session_key) {
            uint8_t expected[HAUS_HBUS_MAC_BYTES];
            haus_hbus_compute_mac(session_key, domain, host_boot_epoch, cp_boot_epoch, raw,
                                  body_len, expected);
            verified = haus_ct_eq(expected, raw + body_len, HAUS_HBUS_MAC_BYTES) != 0;
            haus_zeroize(expected, sizeof(expected));
            if (!verified) return false;
        }
    }
    memset(out, 0, sizeof(*out));
    out->abi_version = raw[0];
    out->msg_type = raw[1];
    out->flags = flags;
    out->session_id = (uint32_t)raw[4] | ((uint32_t)raw[5] << 8) | ((uint32_t)raw[6] << 16) |
                      ((uint32_t)raw[7] << 24);
    out->seq = (uint32_t)raw[8] | ((uint32_t)raw[9] << 8) | ((uint32_t)raw[10] << 16) |
               ((uint32_t)raw[11] << 24);
    out->payload_len = (uint16_t)(body_len - HAUS_HBUS_HEADER_BYTES);
    if (out->payload_len > 0U) memcpy(out->payload, raw + HAUS_HBUS_HEADER_BYTES, out->payload_len);
    if (has_auth) memcpy(out->mac, raw + body_len, HAUS_HBUS_MAC_BYTES);
    out->authenticated = verified;
    return true;
}

bool haus_hbus_unpack(const uint8_t *encoded, size_t len, haus_hbus_frame_t *out) {
    return haus_hbus_unpack_auth(encoded, len, NULL, HAUS_DOMAIN_DEV, 0U, 0U, out);
}

void haus_cp_sup_init(haus_cp_supervisor_t *sup, uint32_t session_id,
                                    uint32_t heartbeat_timeout_ms, uint8_t max_resets) {
    memset(sup, 0, sizeof(*sup));
    sup->state = HAUS_CP_STATE_NEGOTIATING;
    sup->domain = HAUS_DOMAIN_DEV;
    sup->session_id = session_id ? session_id : 1U;
    sup->host_boot_epoch = 1U;
    sup->cp_boot_epoch = 1U;
    sup->heartbeat_timeout_ms = heartbeat_timeout_ms ? heartbeat_timeout_ms : 15000U;
    sup->max_resets = max_resets ? max_resets : 3U;
}

bool haus_cp_sup_establish_auth(haus_cp_supervisor_t *sup, haus_trust_domain_t domain,
                                              const uint8_t bus_root_key[32],
                                              const uint8_t host_nonce[16],
                                              const uint8_t cp_nonce[16], uint32_t host_boot_epoch,
                                              uint32_t cp_boot_epoch, uint8_t peer_abi_min,
                                              uint8_t peer_abi_max, uint32_t peer_caps,
                                              uint64_t now_mono_ms) {
    if (!sup || peer_abi_max < HAUS_HBUS_ABI_MIN || peer_abi_min > HAUS_HBUS_ABI_MAX) return false;
    if (host_boot_epoch == 0U || cp_boot_epoch == 0U) return false;
    uint8_t derived[32];
    if (!haus_hbus_derive_session_key(domain, bus_root_key, host_nonce, cp_nonce, host_boot_epoch,
                                      cp_boot_epoch, sup->session_id, derived))
        return false;
    sup->domain = domain;
    sup->host_boot_epoch = host_boot_epoch;
    sup->cp_boot_epoch = cp_boot_epoch;
    memcpy(sup->session_key, derived, sizeof(derived));
    haus_zeroize(derived, sizeof(derived));
    sup->session_authenticated = true;
    sup->negotiated_abi = peer_abi_max < HAUS_HBUS_ABI_MAX ? peer_abi_max : HAUS_HBUS_ABI_MAX;
    sup->peer_caps = peer_caps;
    sup->last_rx_seq = 0U;
    sup->state = HAUS_CP_STATE_ONLINE;
    sup->last_heartbeat_mono_ms = now_mono_ms;
    sup->consecutive_resets = 0U;
    return true;
}

bool haus_cp_sup_negotiate(haus_cp_supervisor_t *sup, uint8_t peer_abi_min,
                                         uint8_t peer_abi_max, uint32_t peer_caps,
                                         uint64_t now_mono_ms) {
    if (!sup || peer_abi_max < HAUS_HBUS_ABI_MIN || peer_abi_min > HAUS_HBUS_ABI_MAX) return false;
    sup->negotiated_abi = peer_abi_max < HAUS_HBUS_ABI_MAX ? peer_abi_max : HAUS_HBUS_ABI_MAX;
    sup->peer_caps = peer_caps;
    sup->state = HAUS_CP_STATE_ONLINE;
    sup->last_heartbeat_mono_ms = now_mono_ms;
    sup->consecutive_resets = 0U;
    return true;
}

bool haus_cp_sup_accept_frame(haus_cp_supervisor_t *sup, const haus_hbus_frame_t *f,
                                            uint64_t now_mono_ms) {
    if (!sup || !f || sup->state != HAUS_CP_STATE_ONLINE) return false;
    if (sup->session_authenticated && !f->authenticated) return false;
    if (f->abi_version != sup->negotiated_abi || f->session_id != sup->session_id) return false;
    if (f->seq <= sup->last_rx_seq) return false;
    sup->last_rx_seq = f->seq;
    if (f->msg_type == HAUS_HBUS_MSG_HEARTBEAT || f->msg_type == HAUS_HBUS_MSG_HEALTH) {
        sup->last_heartbeat_mono_ms = now_mono_ms;
    }
    return true;
}

// Invalidate active session keys immediately on host or coprocessor reboot so old frames cannot replay.
void haus_cp_sup_on_reboot(haus_cp_supervisor_t *sup, bool host_rebooted,
                                         uint32_t next_session_id) {
    if (!sup) return;
    haus_zeroize(sup->session_key, sizeof(sup->session_key));
    sup->session_authenticated = false;
    sup->signed_ota_armed = false;
    sup->last_rx_seq = 0U;
    if (host_rebooted) sup->host_boot_epoch++;
    else sup->cp_boot_epoch++;
    sup->session_id = next_session_id ? next_session_id : (sup->session_id + 1U);
    sup->state = HAUS_CP_STATE_NEGOTIATING;
}

bool haus_cp_sup_watchdog_tick(haus_cp_supervisor_t *sup, uint64_t now_mono_ms,
                                             uint32_t next_session_id) {
    if (!sup || sup->state != HAUS_CP_STATE_ONLINE) return false;
    if (now_mono_ms >= sup->last_heartbeat_mono_ms &&
        (now_mono_ms - sup->last_heartbeat_mono_ms) > sup->heartbeat_timeout_ms) {
        sup->consecutive_resets++;
        haus_cp_sup_on_reboot(sup, false, next_session_id);
        if (sup->consecutive_resets > sup->max_resets) {
            sup->state = HAUS_CP_STATE_FAULTED;
            return false;
        }
        sup->state = HAUS_CP_STATE_STUCK_RESETTING;
        return true;
    }
    return false;
}

bool haus_cp_sup_allow_ota_op(haus_cp_supervisor_t *sup, bool manifest_verified) {
    if (!sup) return false;
    if (sup->state != HAUS_CP_STATE_ONLINE || !sup->session_authenticated ||
        !sup->signed_ota_armed || !manifest_verified) {
        sup->blocked_ota_attempts++;
        return false;
    }
    return true;
}
