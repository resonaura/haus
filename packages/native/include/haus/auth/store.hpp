/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Internal encrypted persistence, replay-ring, and reboot-safe session expiry helpers for
 * haus_hub_auth_t. Keeps src/auth/auth.cpp concise and strictly <= 500 lines.
 */

#pragma once

#include "haus/auth/auth.h"

#include "haus/crypto/secure.hpp"
#include "haus/crypto/sha256.hpp"
#include "haus/platform/entropy.h"
#include "haus/wire/le.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::auth_detail {

inline constexpr char kHex[] = "0123456789abcdef";
inline constexpr std::size_t kSessionRecBytes = 272U;

inline void toHex(std::span<const std::uint8_t> in, char *out) {
    for (std::size_t i = 0U; i < in.size(); ++i) {
        out[i * 2U] = kHex[in[i] >> 4U];
        out[i * 2U + 1U] = kHex[in[i] & 0x0fU];
    }
    out[in.size() * 2U] = '\0';
}

inline bool randomHex(std::size_t bytes, char *out) {
    std::array<std::uint8_t, 32> raw{};
    if (bytes > raw.size() || !haus_platform_entropy(raw.data(), bytes)) return false;
    toHex(std::span<const std::uint8_t>(raw.data(), bytes), out);
    crypto::zeroize(raw);
    return true;
}

inline bool randomUuid(char out[HAUS_AUTH_ID_MAX]) {
    std::array<std::uint8_t, 16> b{};
    if (!haus_platform_entropy(b.data(), b.size())) return false;
    b[6] = static_cast<std::uint8_t>((b[6] & 0x0fU) | 0x40U);
    b[8] = static_cast<std::uint8_t>((b[8] & 0x3fU) | 0x80U);
    std::snprintf(out, HAUS_AUTH_ID_MAX, "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x", b[0],
                  b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]);
    crypto::zeroize(b);
    return true;
}

inline bool randomDigits(char *out, std::size_t count) {
    std::array<std::uint8_t, 16> raw{};
    if (count > raw.size() || !haus_platform_entropy(raw.data(), count)) return false;
    for (std::size_t i = 0U; i < count; ++i) out[i] = static_cast<char>('0' + (raw[i] % 10U));
    out[count] = '\0';
    crypto::zeroize(raw);
    return true;
}

inline void hashToken(std::string_view token, std::uint8_t out[HAUS_SHA256_BYTES]) {
    crypto::sha256(std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(token.data()), token.size()),
                   std::span<std::uint8_t, HAUS_SHA256_BYTES>(out, HAUS_SHA256_BYTES));
}

inline std::size_t boundedLen(const char *s, std::size_t max) {
    if (s == nullptr) return 0U;
    std::size_t n = 0U;
    while (n < max && s[n] != '\0') ++n;
    return n;
}

inline void copyStr(char *dst, std::size_t cap, const char *src) {
    std::memset(dst, 0, cap);
    if (src == nullptr || cap == 0U) return;
    const std::size_t n = boundedLen(src, cap - 1U);
    std::memcpy(dst, src, n);
}

inline bool ctStrEq(const char *a, const char *b) {
    if (a == nullptr || b == nullptr) return false;
    const std::size_t la = std::strlen(a), lb = std::strlen(b);
    return la == lb && crypto::equal(std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(a), la),
                                     std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(b), lb));
}

inline bool wasConsumed(const haus_hub_auth_t &a, std::string_view id) {
    std::array<std::uint8_t, HAUS_SHA256_BYTES> h{};
    hashToken(id, h.data());
    const std::uint32_t lim = a.consumed_count < HAUS_AUTH_REPLAY_RING ? a.consumed_count : HAUS_AUTH_REPLAY_RING;
    for (std::uint32_t i = 0U; i < lim; ++i) {
        if (crypto::equal(std::span<const std::uint8_t>(h.data(), 16U),
                          std::span<const std::uint8_t>(a.consumed_ids[i], 16U)))
            return true;
    }
    return false;
}

inline void markConsumed(haus_hub_auth_t &a, std::string_view id) {
    std::array<std::uint8_t, HAUS_SHA256_BYTES> h{};
    hashToken(id, h.data());
    std::memcpy(a.consumed_ids[a.consumed_head % HAUS_AUTH_REPLAY_RING], h.data(), 16U);
    a.consumed_head = (a.consumed_head + 1U) % HAUS_AUTH_REPLAY_RING;
    if (a.consumed_count < HAUS_AUTH_REPLAY_RING) ++a.consumed_count;
}

inline bool wallUtcNow(const haus_hub_auth_t &a, std::uint64_t &outWallS) {
    outWallS = 0U;
    if (a.clock == nullptr) return false;
    std::int64_t s = 0;
    if (!haus_clock_wall_utc(a.clock, &s) || s <= 0) return false;
    outWallS = static_cast<std::uint64_t>(s);
    return true;
}

inline bool sessionExpired(const haus_hub_auth_t &a, const haus_client_session_t &s, std::uint64_t nowMs) {
    if (!s.in_use || s.revoked) return true;
    std::uint64_t wallS = 0U;
    if (s.expires_wall_s > 0U && wallUtcNow(a, wallS)) {
        if (wallS >= s.expires_wall_s) return true;
    } else if (a.boot_count > s.created_boot_count + HAUS_AUTH_MAX_UNTRUSTED_BOOTS) {
        return true;
    }
    return s.remaining_ttl_ms == 0U || nowMs >= s.expires_ms;
}

inline bool persistIdentity(haus_hub_auth_t &a) {
    if (a.store == nullptr || !a.store->mounted) return true;
    std::array<std::uint8_t, 176> buf{};
    std::memcpy(buf.data(), a.identity.hub_id, 48U);
    std::memcpy(buf.data() + 48U, a.identity.home_id, 48U);
    std::memcpy(buf.data() + 96U, a.identity.ed_seed, 32U);
    std::memcpy(buf.data() + 128U, a.identity.ed_pub, 32U);
    std::memcpy(buf.data() + 160U, a.identity.setup_pop, 16U);
    const haus_store_err_t rc =
        haus_domain_put(a.store, HAUS_REC_HUB_IDENTITY, "self", buf.data(), buf.size(), true, nullptr);
    crypto::zeroize(buf);
    return rc == HAUS_STORE_OK;
}

inline bool loadIdentity(haus_hub_auth_t &a) {
    if (a.store == nullptr || !a.store->mounted) return false;
    std::array<std::uint8_t, 176> buf{};
    std::size_t len = 0U;
    if (haus_domain_get(a.store, HAUS_REC_HUB_IDENTITY, "self", buf.data(), buf.size(), &len, nullptr) !=
            HAUS_STORE_OK ||
        len != buf.size()) {
        crypto::zeroize(buf);
        return false;
    }
    std::memcpy(a.identity.hub_id, buf.data(), 48U);
    a.identity.hub_id[47] = '\0';
    std::memcpy(a.identity.home_id, buf.data() + 48U, 48U);
    a.identity.home_id[47] = '\0';
    std::memcpy(a.identity.ed_seed, buf.data() + 96U, 32U);
    std::memcpy(a.identity.ed_pub, buf.data() + 128U, 32U);
    std::memcpy(a.identity.setup_pop, buf.data() + 160U, 16U);
    a.identity.setup_pop[15] = '\0';
    crypto::zeroize(buf);
    std::array<std::uint8_t, HAUS_SHA256_BYTES> fp{};
    crypto::sha256(a.identity.ed_pub, fp);
    toHex(fp, a.identity.fingerprint);
    a.identity.initialized = true;
    return true;
}

inline bool persistWifi(haus_hub_auth_t &a, const haus_wifi_creds_t &wifi) {
    if (a.store == nullptr || !a.store->mounted) return true;
    std::array<std::uint8_t, HAUS_AUTH_SSID_MAX + 1U + HAUS_AUTH_PASS_MAX + 1U> buf{};
    std::memcpy(buf.data(), wifi.ssid, HAUS_AUTH_SSID_MAX + 1U);
    std::memcpy(buf.data() + HAUS_AUTH_SSID_MAX + 1U, wifi.password, HAUS_AUTH_PASS_MAX + 1U);
    const haus_store_err_t rc =
        haus_domain_put(a.store, HAUS_REC_WIFI_CONFIG, "sta", buf.data(), buf.size(), true, nullptr);
    crypto::zeroize(buf);
    return rc == HAUS_STORE_OK;
}

inline void loadWifi(haus_hub_auth_t &a) {
    if (a.store == nullptr || !a.store->mounted) return;
    std::array<std::uint8_t, HAUS_AUTH_SSID_MAX + 1U + HAUS_AUTH_PASS_MAX + 1U> buf{};
    std::size_t len = 0U;
    if (haus_domain_get(a.store, HAUS_REC_WIFI_CONFIG, "sta", buf.data(), buf.size(), &len, nullptr) == HAUS_STORE_OK &&
        len == buf.size() && buf[0] != '\0') {
        std::memcpy(a.wifi.ssid, buf.data(), HAUS_AUTH_SSID_MAX + 1U);
        a.wifi.ssid[HAUS_AUTH_SSID_MAX] = '\0';
        std::memcpy(a.wifi.password, buf.data() + HAUS_AUTH_SSID_MAX + 1U, HAUS_AUTH_PASS_MAX + 1U);
        a.wifi.password[HAUS_AUTH_PASS_MAX] = '\0';
        a.wifi.configured = true;
        a.prov_state = HAUS_PROV_PROVISIONED_STA;
    }
    crypto::zeroize(buf);
}

inline bool persistSession(haus_hub_auth_t &a, const haus_client_session_t &s) {
    if (a.store == nullptr || !a.store->mounted) return true;
    std::array<std::uint8_t, kSessionRecBytes> buf{};
    buf[0] = 'H';
    buf[1] = 'S';
    buf[2] = 2U; // schema v2: reboot-safe remaining_ttl_ms + expires_wall_s + created_boot + prev_refresh
    buf[3] = static_cast<std::uint8_t>((s.revoked ? 1U : 0U) | (s.has_prev_refresh ? 2U : 0U));
    buf[4] = static_cast<std::uint8_t>(s.role);
    wire::put32(buf, 8U, s.created_boot_count);
    wire::put64(buf, 12U, s.remaining_ttl_ms);
    wire::put64(buf, 20U, s.expires_wall_s);
    std::memcpy(buf.data() + 28U, s.session_id, 48U);
    std::memcpy(buf.data() + 76U, s.client_id, 48U);
    std::memcpy(buf.data() + 124U, s.client_name, 48U);
    std::memcpy(buf.data() + 172U, s.token_hash, 32U);
    std::memcpy(buf.data() + 204U, s.refresh_hash, 32U);
    std::memcpy(buf.data() + 236U, s.prev_refresh_hash, 32U);
    const haus_store_err_t rc =
        haus_domain_put(a.store, HAUS_REC_SESSION, s.session_id, buf.data(), buf.size(), true, nullptr);
    crypto::zeroize(buf);
    return rc == HAUS_STORE_OK;
}

inline void loadSessions(haus_hub_auth_t &a, std::uint64_t nowMs) {
    if (a.store == nullptr || !a.store->mounted) return;
    struct Ctx {
        haus_hub_auth_t *auth;
        std::uint64_t nowMs;
    } ctx{&a, nowMs};
    (void)haus_domain_scan(
        a.store, HAUS_REC_SESSION,
        [](void *c, haus_record_kind_t, const char *, uint64_t, bool tomb, const uint8_t *val, size_t len) -> bool {
            if (tomb || len != kSessionRecBytes || val[0] != 'H' || val[1] != 'S' || val[2] != 2U) return true;
            auto &x = *static_cast<Ctx *>(c);
            const std::span<const std::uint8_t> in(val, len);
            for (auto &slot : x.auth->sessions) {
                if (slot.in_use) continue;
                slot.in_use = true;
                slot.revoked = (val[3] & 1U) != 0U;
                slot.has_prev_refresh = (val[3] & 2U) != 0U;
                slot.role = static_cast<haus_client_role_t>(val[4]);
                slot.created_boot_count = wire::get32(in, 8U);
                slot.remaining_ttl_ms = wire::get64(in, 12U);
                slot.expires_wall_s = wire::get64(in, 20U);
                slot.last_checkpoint_ms = x.nowMs;
                slot.expires_ms = x.nowMs + slot.remaining_ttl_ms;
                std::memcpy(slot.session_id, val + 28U, 48U);
                slot.session_id[47] = '\0';
                std::memcpy(slot.client_id, val + 76U, 48U);
                slot.client_id[47] = '\0';
                std::memcpy(slot.client_name, val + 124U, 48U);
                slot.client_name[47] = '\0';
                std::memcpy(slot.token_hash, val + 172U, 32U);
                std::memcpy(slot.refresh_hash, val + 204U, 32U);
                std::memcpy(slot.prev_refresh_hash, val + 236U, 32U);
                break;
            }
            return true;
        },
        &ctx);
}

} // namespace haus::auth_detail
