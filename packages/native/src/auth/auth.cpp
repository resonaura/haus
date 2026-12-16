/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Embedded Hub authentication, SoftAP Wi-Fi provisioning (NO Bluetooth), client pairing,
 * and persistent constant-time session management (haus/auth/hub_auth.h).
 */

#include "haus/auth/auth.h"

#include "haus/crypto/pairing.h"
#include "haus/crypto/secure.hpp"
#include "haus/crypto/sha256.hpp"
#include "haus/platform/entropy.h"
#include "haus/wire/le.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <span>
#include <string_view>

namespace {

constexpr char kHex[] = "0123456789abcdef";

void toHex(std::span<const std::uint8_t> in, char *out) {
    for (std::size_t i = 0U; i < in.size(); ++i) {
        out[i * 2U] = kHex[in[i] >> 4U];
        out[i * 2U + 1U] = kHex[in[i] & 0x0fU];
    }
    out[in.size() * 2U] = '\0';
}

bool randomHex(std::size_t bytes, char *out) {
    std::array<std::uint8_t, 32> raw{};
    if (bytes > raw.size() || !haus_platform_entropy(raw.data(), bytes)) return false;
    toHex(std::span<const std::uint8_t>(raw.data(), bytes), out);
    haus::crypto::zeroize(raw);
    return true;
}

bool randomUuid(char out[HAUS_AUTH_ID_MAX]) {
    std::array<std::uint8_t, 16> b{};
    if (!haus_platform_entropy(b.data(), b.size())) return false;
    b[6] = static_cast<std::uint8_t>((b[6] & 0x0fU) | 0x40U);
    b[8] = static_cast<std::uint8_t>((b[8] & 0x3fU) | 0x80U);
    std::snprintf(out, HAUS_AUTH_ID_MAX, "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x", b[0],
                  b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]);
    haus::crypto::zeroize(b);
    return true;
}

bool randomDigits(char *out, std::size_t count) {
    std::array<std::uint8_t, 16> raw{};
    if (count > raw.size() || !haus_platform_entropy(raw.data(), count)) return false;
    for (std::size_t i = 0U; i < count; ++i) out[i] = static_cast<char>('0' + (raw[i] % 10U));
    out[count] = '\0';
    haus::crypto::zeroize(raw);
    return true;
}

void hashToken(std::string_view token, std::uint8_t out[HAUS_SHA256_BYTES]) {
    haus::crypto::sha256(
        std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(token.data()), token.size()),
        std::span<std::uint8_t, HAUS_SHA256_BYTES>(out, HAUS_SHA256_BYTES));
}

std::size_t boundedLen(const char *s, std::size_t max) {
    if (s == nullptr) return 0U;
    std::size_t n = 0U;
    while (n < max && s[n] != '\0') ++n;
    return n;
}

void copyStr(char *dst, std::size_t cap, const char *src) {
    std::memset(dst, 0, cap);
    if (src == nullptr || cap == 0U) return;
    const std::size_t n = boundedLen(src, cap - 1U);
    std::memcpy(dst, src, n);
}

bool persistIdentity(haus_hub_auth_t &a) {
    if (a.store == nullptr || !a.store->mounted) return true;
    // Compact binary: hub_id(48) + home_id(48) + ed_seed(32) + ed_pub(32) + setup_pop(16) = 176 B (encrypted!)
    std::array<std::uint8_t, 176> buf{};
    std::memcpy(buf.data(), a.identity.hub_id, 48U);
    std::memcpy(buf.data() + 48U, a.identity.home_id, 48U);
    std::memcpy(buf.data() + 96U, a.identity.ed_seed, 32U);
    std::memcpy(buf.data() + 128U, a.identity.ed_pub, 32U);
    std::memcpy(buf.data() + 160U, a.identity.setup_pop, 16U);
    const haus_store_err_t rc =
        haus_domain_put(a.store, HAUS_REC_HUB_IDENTITY, "self", buf.data(), buf.size(), true, nullptr);
    haus::crypto::zeroize(buf);
    return rc == HAUS_STORE_OK;
}

bool loadIdentity(haus_hub_auth_t &a) {
    if (a.store == nullptr || !a.store->mounted) return false;
    std::array<std::uint8_t, 176> buf{};
    std::size_t len = 0U;
    if (haus_domain_get(a.store, HAUS_REC_HUB_IDENTITY, "self", buf.data(), buf.size(), &len, nullptr) !=
            HAUS_STORE_OK ||
        len != buf.size()) {
        haus::crypto::zeroize(buf);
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
    haus::crypto::zeroize(buf);
    std::array<std::uint8_t, HAUS_SHA256_BYTES> fp{};
    haus::crypto::sha256(a.identity.ed_pub, fp);
    toHex(fp, a.identity.fingerprint);
    a.identity.initialized = true;
    return true;
}

bool persistWifi(haus_hub_auth_t &a) {
    if (a.store == nullptr || !a.store->mounted) return true;
    std::array<std::uint8_t, HAUS_AUTH_SSID_MAX + 1U + HAUS_AUTH_PASS_MAX + 1U> buf{};
    std::memcpy(buf.data(), a.wifi.ssid, HAUS_AUTH_SSID_MAX + 1U);
    std::memcpy(buf.data() + HAUS_AUTH_SSID_MAX + 1U, a.wifi.password, HAUS_AUTH_PASS_MAX + 1U);
    const haus_store_err_t rc =
        haus_domain_put(a.store, HAUS_REC_WIFI_CONFIG, "sta", buf.data(), buf.size(), true, nullptr);
    haus::crypto::zeroize(buf);
    return rc == HAUS_STORE_OK;
}

void loadWifi(haus_hub_auth_t &a) {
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
    haus::crypto::zeroize(buf);
}

bool persistSession(haus_hub_auth_t &a, const haus_client_session_t &s) {
    if (a.store == nullptr || !a.store->mounted) return true;
    // session_id(48) + client_id(48) + client_name(48) + role(1) + revoked(1) + expires(8) + tokHash(32) + refHash(32) = 218 B
    std::array<std::uint8_t, 218> buf{};
    std::memcpy(buf.data(), s.session_id, 48U);
    std::memcpy(buf.data() + 48U, s.client_id, 48U);
    std::memcpy(buf.data() + 96U, s.client_name, 48U);
    buf[144] = static_cast<std::uint8_t>(s.role);
    buf[145] = s.revoked ? 1U : 0U;
    haus::wire::put64(buf, 146U, s.expires_ms);
    std::memcpy(buf.data() + 154U, s.token_hash, 32U);
    std::memcpy(buf.data() + 186U, s.refresh_hash, 32U);
    const haus_store_err_t rc =
        haus_domain_put(a.store, HAUS_REC_SESSION, s.session_id, buf.data(), buf.size(), true, nullptr);
    haus::crypto::zeroize(buf);
    return rc == HAUS_STORE_OK;
}

void loadSessions(haus_hub_auth_t &a) {
    if (a.store == nullptr || !a.store->mounted) return;
    (void)haus_domain_scan(
        a.store, HAUS_REC_SESSION,
        [](void *ctx, haus_record_kind_t, const char *, uint64_t, bool tomb, const uint8_t *val, size_t len) -> bool {
            if (tomb || len != 218U) return true;
            auto &auth = *static_cast<haus_hub_auth_t *>(ctx);
            for (auto &slot : auth.sessions) {
                if (slot.in_use) continue;
                slot.in_use = true;
                std::memcpy(slot.session_id, val, 48U);
                slot.session_id[47] = '\0';
                std::memcpy(slot.client_id, val + 48U, 48U);
                slot.client_id[47] = '\0';
                std::memcpy(slot.client_name, val + 96U, 48U);
                slot.client_name[47] = '\0';
                slot.role = static_cast<haus_client_role_t>(val[144]);
                slot.revoked = val[145] != 0U;
                slot.expires_ms = haus::wire::get64(std::span<const std::uint8_t>(val, len), 146U);
                std::memcpy(slot.token_hash, val + 154U, 32U);
                std::memcpy(slot.refresh_hash, val + 186U, 32U);
                break;
            }
            return true;
        },
        &a);
}

bool ctStrEq(const char *a, const char *b) {
    if (a == nullptr || b == nullptr) return false;
    const std::size_t la = std::strlen(a), lb = std::strlen(b);
    return la == lb && haus::crypto::equal(std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(a), la),
                                           std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(b), lb));
}

} // namespace

extern "C" {

bool haus_auth_init(haus_hub_auth_t *auth, haus_domain_store_t *store, uint64_t now_ms) {
    (void)now_ms;
    if (auth == nullptr) return false;
    std::memset(auth, 0, sizeof *auth);
    auth->store = store;
    auth->prov_state = HAUS_PROV_UNPROVISIONED;

    if (!loadIdentity(*auth)) {
        if (!randomUuid(auth->identity.hub_id) || !randomUuid(auth->identity.home_id) ||
            !haus_hap_ed25519_keygen(auth->identity.ed_seed, auth->identity.ed_pub) ||
            !randomDigits(auth->identity.setup_pop, 8U))
            return false;
        std::array<std::uint8_t, HAUS_SHA256_BYTES> fp{};
        haus::crypto::sha256(auth->identity.ed_pub, fp);
        toHex(fp, auth->identity.fingerprint);
        auth->identity.initialized = true;
        if (!persistIdentity(*auth)) return false;
    }
    loadWifi(*auth);
    loadSessions(*auth);
    return true;
}

bool haus_auth_begin_softap(haus_hub_auth_t *auth, uint64_t now_ms, uint64_t duration_ms, bool recovery) {
    if (auth == nullptr || duration_ms == 0U || duration_ms > 1800ULL * 1000ULL) return false;
    if (auth->wifi.configured && !recovery) return false; // Never enter open setup automatically once provisioned.
    auth->prov_state = recovery ? HAUS_PROV_RECOVERY_SOFTAP : HAUS_PROV_SOFTAP_ACTIVE;
    auth->softap_until_ms = now_ms + duration_ms;
    return true;
}

void haus_auth_tick(haus_hub_auth_t *auth, uint64_t now_ms) {
    if (auth == nullptr) return;
    if ((auth->prov_state == HAUS_PROV_SOFTAP_ACTIVE || auth->prov_state == HAUS_PROV_RECOVERY_SOFTAP) &&
        now_ms >= auth->softap_until_ms) {
        auth->prov_state = auth->wifi.configured ? HAUS_PROV_PROVISIONED_STA : HAUS_PROV_UNPROVISIONED;
        auth->softap_until_ms = 0U;
    }
    if (auth->challenge.active && now_ms >= auth->challenge.expires_ms) {
        haus::crypto::zeroize(auth->challenge);
    }
}

bool haus_auth_provision_wifi(haus_hub_auth_t *auth, const char *ssid, const char *password, const char *pop_code,
                              bool caller_is_admin, uint64_t now_ms) {
    if (auth == nullptr || ssid == nullptr || password == nullptr) return false;
    haus_auth_tick(auth, now_ms);
    const std::size_t slen = boundedLen(ssid, HAUS_AUTH_SSID_MAX + 1U);
    const std::size_t plen = boundedLen(password, HAUS_AUTH_PASS_MAX + 1U);
    if (slen == 0U || slen > HAUS_AUTH_SSID_MAX || plen > HAUS_AUTH_PASS_MAX) return false;

    const bool softap =
        auth->prov_state == HAUS_PROV_SOFTAP_ACTIVE || auth->prov_state == HAUS_PROV_RECOVERY_SOFTAP;
    if (!caller_is_admin) {
        if (!softap || pop_code == nullptr || !ctStrEq(pop_code, auth->identity.setup_pop)) return false;
    }
    copyStr(auth->wifi.ssid, sizeof auth->wifi.ssid, ssid);
    copyStr(auth->wifi.password, sizeof auth->wifi.password, password);
    auth->wifi.configured = true;
    auth->prov_state = HAUS_PROV_PROVISIONED_STA;
    auth->softap_until_ms = 0U;
    return persistWifi(*auth);
}

uint32_t haus_auth_active_sessions(const haus_hub_auth_t *auth, uint64_t now_ms) {
    if (auth == nullptr) return 0U;
    std::uint32_t count = 0U;
    for (const auto &s : auth->sessions)
        if (s.in_use && !s.revoked && now_ms < s.expires_ms) ++count;
    return count;
}

bool haus_auth_open_challenge(haus_hub_auth_t *auth, uint64_t now_ms, const char *requester_name, bool caller_is_admin,
                              char out_session_id[HAUS_AUTH_ID_MAX], char out_code[HAUS_AUTH_CODE_LEN + 1U]) {
    if (auth == nullptr || out_session_id == nullptr) return false;
    haus_auth_tick(auth, now_ms);
    if (auth->challenge.active && now_ms < auth->challenge.lockout_until_ms) return false;
    const bool hasPaired = haus_auth_active_sessions(auth, now_ms) > 0U;
    haus::crypto::zeroize(auth->challenge);
    if (!randomUuid(auth->challenge.session_id) || !randomDigits(auth->challenge.code, HAUS_AUTH_CODE_LEN))
        return false;
    copyStr(auth->challenge.requester_name, sizeof auth->challenge.requester_name,
            requester_name != nullptr ? requester_name : "Haus Client");
    auth->challenge.active = true;
    auth->challenge.requires_approval = hasPaired && !caller_is_admin;
    auth->challenge.approved = !auth->challenge.requires_approval;
    auth->challenge.created_ms = now_ms;
    auth->challenge.expires_ms = now_ms + HAUS_AUTH_CHALLENGE_TTL_MS;
    copyStr(out_session_id, HAUS_AUTH_ID_MAX, auth->challenge.session_id);

    // Only expose code to the caller directly during initial unclaimed onboarding or when an authenticated admin opens it.
    if (out_code != nullptr) {
        if (!auth->challenge.requires_approval) copyStr(out_code, HAUS_AUTH_CODE_LEN + 1U, auth->challenge.code);
        else out_code[0] = '\0';
    }
    if (hasPaired && auth->on_pairing_notify != nullptr) {
        auth->on_pairing_notify(auth->notify_ctx, auth->challenge.session_id, auth->challenge.code,
                                auth->challenge.requester_name, auth->challenge.expires_ms);
    }
    return true;
}

bool haus_auth_decide_challenge(haus_hub_auth_t *auth, const char *session_id, bool approve) {
    if (auth == nullptr || session_id == nullptr || !auth->challenge.active) return false;
    if (!ctStrEq(auth->challenge.session_id, session_id)) return false;
    if (!approve) {
        haus::crypto::zeroize(auth->challenge);
        return true;
    }
    auth->challenge.approved = true;
    return true;
}

bool haus_auth_confirm_challenge(haus_hub_auth_t *auth, uint64_t now_ms, const char *session_id, const char *code,
                                 const char *client_id, const char *client_name, haus_client_role_t role,
                                 const char *expected_home_id, const char *expected_hub_id,
                                 char out_grant_id[HAUS_AUTH_ID_MAX], const char **out_error) {
    const auto fail = [&](const char *e) {
        if (out_error != nullptr) *out_error = e;
        return false;
    };
    if (auth == nullptr || session_id == nullptr || code == nullptr || client_id == nullptr || out_grant_id == nullptr)
        return fail("invalid_request_payload");
    if (expected_hub_id != nullptr && expected_hub_id[0] != '\0' && !ctStrEq(expected_hub_id, auth->identity.hub_id))
        return fail("spoofed_hub");
    if (expected_home_id != nullptr && expected_home_id[0] != '\0' &&
        !ctStrEq(expected_home_id, auth->identity.home_id))
        return fail("wrong_home");
    if (!auth->challenge.active || !ctStrEq(auth->challenge.session_id, session_id)) return fail("pairing_cancelled");
    if (now_ms >= auth->challenge.expires_ms) {
        haus::crypto::zeroize(auth->challenge);
        return fail("pairing_expired");
    }
    if (now_ms < auth->challenge.lockout_until_ms) return fail("rate_limited");
    if (auth->challenge.requires_approval && !auth->challenge.approved) return fail("approval_required");

    if (!ctStrEq(code, auth->challenge.code)) {
        ++auth->challenge.failed_attempts;
        const std::uint32_t shift = auth->challenge.failed_attempts > 5U ? 5U : auth->challenge.failed_attempts;
        auth->challenge.lockout_until_ms = now_ms + (1000ULL << shift);
        if (auth->challenge.failed_attempts >= 5U) haus::crypto::zeroize(auth->challenge);
        return fail("invalid_pairing_code");
    }

    haus_pairing_grant_t *slot = nullptr;
    for (auto &g : auth->grants) {
        if (!g.in_use || g.revoked || now_ms >= g.expires_ms) {
            slot = &g;
            break;
        }
    }
    if (slot == nullptr) slot = &auth->grants[0];
    std::memset(slot, 0, sizeof *slot);
    if (!randomUuid(slot->grant_id)) return fail("entropy_failed");
    slot->in_use = true;
    copyStr(slot->client_id, sizeof slot->client_id, client_id);
    copyStr(slot->client_name, sizeof slot->client_name, client_name != nullptr ? client_name : "Haus Client");
    slot->role = role == HAUS_ROLE_NONE ? HAUS_ROLE_ADMIN : role;
    slot->expires_ms = now_ms + HAUS_AUTH_CHALLENGE_TTL_MS;
    copyStr(out_grant_id, HAUS_AUTH_ID_MAX, slot->grant_id);
    haus::crypto::zeroize(auth->challenge); // Atomic one-time completion.
    return true;
}

bool haus_auth_pair(haus_hub_auth_t *auth, uint64_t now_ms, const char *grant_id, haus_session_creds_t *out_creds,
                    const char **out_error) {
    const auto fail = [&](const char *e) {
        if (out_error != nullptr) *out_error = e;
        return false;
    };
    if (auth == nullptr || grant_id == nullptr || out_creds == nullptr) return fail("invalid_request_payload");
    haus_pairing_grant_t *g = nullptr;
    for (auto &cand : auth->grants)
        if (cand.in_use && ctStrEq(cand.grant_id, grant_id)) {
            g = &cand;
            break;
        }
    if (g == nullptr) return fail("invalid_grant");
    if (g->revoked) return fail("grant_revoked");
    if (now_ms >= g->expires_ms) {
        g->in_use = false;
        return fail("grant_expired");
    }

    haus_client_session_t *slot = nullptr;
    for (auto &s : auth->sessions) {
        if (!s.in_use || s.revoked || now_ms >= s.expires_ms) {
            slot = &s;
            break;
        }
    }
    if (slot == nullptr) return fail("session_limit_reached");

    std::memset(slot, 0, sizeof *slot);
    std::memset(out_creds, 0, sizeof *out_creds);
    if (!randomUuid(slot->session_id) || !randomHex(32U, out_creds->session_token) ||
        !randomHex(32U, out_creds->refresh_token))
        return fail("entropy_failed");

    slot->in_use = true;
    copyStr(slot->client_id, sizeof slot->client_id, g->client_id);
    copyStr(slot->client_name, sizeof slot->client_name, g->client_name);
    slot->role = g->role;
    slot->expires_ms = now_ms + HAUS_AUTH_SESSION_TTL_MS;
    hashToken(out_creds->session_token, slot->token_hash);
    hashToken(out_creds->refresh_token, slot->refresh_hash);
    g->in_use = false; // One-time grant consumed.

    copyStr(out_creds->session_id, sizeof out_creds->session_id, slot->session_id);
    out_creds->expires_ms = slot->expires_ms;
    out_creds->role = slot->role;
    return persistSession(*auth, *slot);
}

const haus_client_session_t *haus_auth_authenticate(const haus_hub_auth_t *auth, uint64_t now_ms,
                                                    const char *bearer_token) {
    if (auth == nullptr || bearer_token == nullptr || bearer_token[0] == '\0') return nullptr;
    std::array<std::uint8_t, HAUS_SHA256_BYTES> h{};
    hashToken(bearer_token, h.data());
    const haus_client_session_t *found = nullptr;
    for (const auto &s : auth->sessions) {
        if (!s.in_use || s.revoked || now_ms >= s.expires_ms) continue;
        if (haus::crypto::equal(h, std::span<const std::uint8_t>(s.token_hash, HAUS_SHA256_BYTES))) found = &s;
    }
    haus::crypto::zeroize(h);
    return found;
}

const haus_client_session_t *haus_auth_resume(const haus_hub_auth_t *auth, uint64_t now_ms, const char *session_id,
                                              const char *bearer_token) {
    const haus_client_session_t *s = haus_auth_authenticate(auth, now_ms, bearer_token);
    if (s == nullptr || session_id == nullptr || !ctStrEq(s->session_id, session_id)) return nullptr;
    return s;
}

bool haus_auth_refresh(haus_hub_auth_t *auth, uint64_t now_ms, const char *session_id, const char *refresh_token,
                       haus_session_creds_t *out_creds) {
    if (auth == nullptr || session_id == nullptr || refresh_token == nullptr || out_creds == nullptr) return false;
    std::array<std::uint8_t, HAUS_SHA256_BYTES> h{};
    hashToken(refresh_token, h.data());
    haus_client_session_t *slot = nullptr;
    for (auto &s : auth->sessions) {
        if (s.in_use && !s.revoked && ctStrEq(s.session_id, session_id) &&
            haus::crypto::equal(h, std::span<const std::uint8_t>(s.refresh_hash, HAUS_SHA256_BYTES))) {
            slot = &s;
            break;
        }
    }
    haus::crypto::zeroize(h);
    if (slot == nullptr) return false;

    std::memset(out_creds, 0, sizeof *out_creds);
    if (!randomHex(32U, out_creds->session_token) || !randomHex(32U, out_creds->refresh_token)) return false;
    hashToken(out_creds->session_token, slot->token_hash);
    hashToken(out_creds->refresh_token, slot->refresh_hash);
    slot->expires_ms = now_ms + HAUS_AUTH_SESSION_TTL_MS;
    copyStr(out_creds->session_id, sizeof out_creds->session_id, slot->session_id);
    out_creds->expires_ms = slot->expires_ms;
    out_creds->role = slot->role;
    return persistSession(*auth, *slot);
}

bool haus_auth_logout(haus_hub_auth_t *auth, const char *session_id) {
    if (auth == nullptr || session_id == nullptr) return false;
    for (auto &s : auth->sessions) {
        if (s.in_use && ctStrEq(s.session_id, session_id)) {
            s.revoked = true;
            s.in_use = false;
            haus::crypto::zeroize(std::span<std::uint8_t>(s.token_hash, sizeof s.token_hash));
            haus::crypto::zeroize(std::span<std::uint8_t>(s.refresh_hash, sizeof s.refresh_hash));
            if (auth->store != nullptr && auth->store->mounted)
                (void)haus_domain_delete(auth->store, HAUS_REC_SESSION, session_id, nullptr);
            return true;
        }
    }
    return false;
}

} // extern "C"
