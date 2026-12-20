/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Embedded Hub authentication, SoftAP Wi-Fi provisioning (NO Bluetooth), server-assigned
 * client roles, pairing replay protection, rate limiting, and reboot-safe session management.
 */

#include "haus/auth/store.hpp"

#include "haus/crypto/pairing.h"
#include "haus/crypto/secure.hpp"

#include <array>
#include <cstdint>
#include <cstring>
#include <span>
#include <string_view>

namespace {

using namespace haus::auth_detail;

// Leave the live entry intact until the tombstone is committed. A missing persisted record
// is already revoked on disk.
bool commitRevocation(haus_hub_auth_t &auth, haus_client_session_t &session) {
    if (auth.store != nullptr && auth.store->mounted) {
        const auto result = haus_domain_delete(auth.store, HAUS_REC_SESSION, session.session_id, nullptr);
        if (result != HAUS_STORE_OK && result != HAUS_STORE_ERR_NOT_FOUND) return false;
    }
    haus::crypto::zeroize(session);
    return true;
}

bool validAssignableRole(haus_client_role_t r) {
    return r == HAUS_ROLE_GUEST || r == HAUS_ROLE_MEMBER || r == HAUS_ROLE_ADMIN || r == HAUS_ROLE_NODE;
}

void initSessionDeadlines(const haus_hub_auth_t &a, haus_client_session_t &s, std::uint64_t nowMs) {
    s.remaining_ttl_ms = HAUS_AUTH_SESSION_TTL_MS;
    s.last_checkpoint_ms = nowMs;
    s.expires_ms = nowMs + HAUS_AUTH_SESSION_TTL_MS;
    s.created_boot_count = a.boot_count;
    std::uint64_t wallS = 0U;
    s.expires_wall_s = wallUtcNow(a, wallS) ? wallS + (HAUS_AUTH_SESSION_TTL_MS / 1000ULL) : 0U;
}

void recordProvFailure(haus_hub_auth_t &a, std::uint64_t nowMs) {
    ++a.prov_failed_attempts;
    const std::uint32_t shift = a.prov_failed_attempts > 6U ? 6U : a.prov_failed_attempts;
    a.prov_lockout_until_ms = nowMs + (1000ULL << shift);
    if (a.prov_failed_attempts >= HAUS_AUTH_PROV_MAX_ATTEMPTS) {
        a.prov_lockout_until_ms = nowMs + HAUS_AUTH_PROV_LOCKOUT_MS;
        a.prov_failed_attempts = 0U;
        if (a.prov_state == HAUS_PROV_SOFTAP_ACTIVE || a.prov_state == HAUS_PROV_RECOVERY_SOFTAP) {
            a.prov_state = a.wifi.configured ? HAUS_PROV_PROVISIONED_STA : HAUS_PROV_UNPROVISIONED;
            a.softap_until_ms = 0U;
        }
    }
}

} // namespace

extern "C" {

bool haus_auth_init(haus_hub_auth_t *auth, haus_domain_store_t *store, uint64_t now_ms) {
    if (auth == nullptr) return false;
    std::memset(auth, 0, sizeof *auth);
    auth->store = store;
    auth->boot_count = 1U;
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
    loadSessions(*auth, now_ms);
    return true;
}

void haus_auth_attach_clock(haus_hub_auth_t *auth, const haus_clock_t *clock, uint32_t boot_count, uint64_t now_ms) {
    if (auth == nullptr) return;
    auth->clock = clock;
    auth->boot_count = boot_count > 0U ? boot_count : 1U;
    for (auto &s : auth->sessions) {
        if (!s.in_use || s.revoked) continue;
        s.last_checkpoint_ms = now_ms;
        s.expires_ms = now_ms + s.remaining_ttl_ms;
        std::uint64_t wallS = 0U;
        if (s.expires_wall_s > 0U && wallUtcNow(*auth, wallS)) {
            if (wallS >= s.expires_wall_s) {
                s.remaining_ttl_ms = 0U;
                s.expires_ms = now_ms;
            } else {
                const std::uint64_t wallRemMs = (s.expires_wall_s - wallS) * 1000ULL;
                if (wallRemMs < s.remaining_ttl_ms) s.remaining_ttl_ms = wallRemMs;
                s.expires_ms = now_ms + s.remaining_ttl_ms;
            }
        }
    }
}

void haus_auth_checkpoint_sessions(haus_hub_auth_t *auth, uint64_t now_ms) {
    if (auth == nullptr) return;
    for (auto &s : auth->sessions) {
        if (!s.in_use) continue;
        if (s.revoked) {
            (void)commitRevocation(*auth, s);
            continue;
        }
        const std::uint64_t elapsed = now_ms > s.last_checkpoint_ms ? (now_ms - s.last_checkpoint_ms) : 0U;
        s.remaining_ttl_ms = elapsed >= s.remaining_ttl_ms ? 0U : (s.remaining_ttl_ms - elapsed);
        s.last_checkpoint_ms = now_ms;
        s.expires_ms = now_ms + s.remaining_ttl_ms;
        (void)persistSession(*auth, s);
    }
}

bool haus_auth_begin_softap(haus_hub_auth_t *auth, uint64_t now_ms, uint64_t duration_ms, bool recovery) {
    if (auth == nullptr || duration_ms == 0U || duration_ms > 1800ULL * 1000ULL) return false;
    if (auth->wifi.configured && !recovery) return false; // Never open setup automatically once provisioned.
    if (now_ms < auth->prov_lockout_until_ms) return false;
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
    // One retry per tick, at most once per five seconds per pending revocation.
    for (auto &s : auth->sessions) {
        if (!s.in_use || !s.revoked || now_ms < s.last_checkpoint_ms ||
            now_ms - s.last_checkpoint_ms < 5000ULL)
            continue;
        s.last_checkpoint_ms = now_ms;
        (void)commitRevocation(*auth, s);
        break;
    }
}

bool haus_auth_provision_wifi(haus_hub_auth_t *auth, const char *ssid, const char *password, const char *pop_code,
                              bool caller_is_admin, uint64_t now_ms, const char **out_error) {
    const auto fail = [&](const char *e) {
        if (out_error != nullptr) *out_error = e;
        return false;
    };
    if (auth == nullptr || ssid == nullptr || password == nullptr) return fail("invalid_request_payload");
    haus_auth_tick(auth, now_ms);
    const std::size_t slen = boundedLen(ssid, HAUS_AUTH_SSID_MAX + 1U);
    const std::size_t plen = boundedLen(password, HAUS_AUTH_PASS_MAX + 1U);
    if (slen == 0U || slen > HAUS_AUTH_SSID_MAX || plen > HAUS_AUTH_PASS_MAX) return fail("invalid_wifi_credentials");

    const bool softap =
        auth->prov_state == HAUS_PROV_SOFTAP_ACTIVE || auth->prov_state == HAUS_PROV_RECOVERY_SOFTAP;
    if (!caller_is_admin) {
        if (now_ms < auth->prov_lockout_until_ms) return fail("rate_limited");
        if (!softap) return fail("provisioning_window_closed");
        if (pop_code == nullptr || !ctStrEq(pop_code, auth->identity.setup_pop)) {
            recordProvFailure(*auth, now_ms);
            return fail(now_ms < auth->prov_lockout_until_ms && auth->prov_failed_attempts == 0U
                            ? "provisioning_locked"
                            : "invalid_setup_pop");
        }
    }
    haus_wifi_creds_t wifi{};
    copyStr(wifi.ssid, sizeof wifi.ssid, ssid);
    copyStr(wifi.password, sizeof wifi.password, password);
    wifi.configured = true;
    const bool saved = persistWifi(*auth, wifi);
    if (saved) auth->wifi = wifi;
    haus::crypto::zeroize(wifi);
    if (!saved) return fail("storage_failed");
    auth->prov_failed_attempts = 0U;
    auth->prov_lockout_until_ms = 0U;
    auth->prov_state = HAUS_PROV_PROVISIONED_STA;
    auth->softap_until_ms = 0U;
    return true;
}

uint32_t haus_auth_active_sessions(const haus_hub_auth_t *auth, uint64_t now_ms) {
    if (auth == nullptr) return 0U;
    std::uint32_t count = 0U;
    for (const auto &s : auth->sessions)
        if (!sessionExpired(*auth, s, now_ms)) ++count;
    return count;
}

bool haus_auth_open_challenge(haus_hub_auth_t *auth, uint64_t now_ms, const char *requester_name, bool caller_is_admin,
                              haus_client_role_t admin_assigned_role, char out_session_id[HAUS_AUTH_ID_MAX],
                              char out_code[HAUS_AUTH_CODE_LEN + 1U], char out_nonce[HAUS_AUTH_NONCE_HEX + 1U]) {
    if (auth == nullptr || out_session_id == nullptr) return false;
    haus_auth_tick(auth, now_ms);
    if (auth->challenge.active && now_ms < auth->challenge.lockout_until_ms) return false;
    if (!caller_is_admin && now_ms < auth->prov_lockout_until_ms) return false;

    const bool hasPaired = haus_auth_active_sessions(auth, now_ms) > 0U;
    haus::crypto::zeroize(auth->challenge);
    if (!randomUuid(auth->challenge.session_id) || !randomDigits(auth->challenge.code, HAUS_AUTH_CODE_LEN) ||
        !randomHex(16U, auth->challenge.nonce))
        return false;
    copyStr(auth->challenge.requester_name, sizeof auth->challenge.requester_name,
            requester_name != nullptr ? requester_name : "Haus Client");
    auth->challenge.active = true;
    auth->challenge.created_ms = now_ms;
    auth->challenge.expires_ms = now_ms + HAUS_AUTH_CHALLENGE_TTL_MS;

    if (caller_is_admin) {
        auth->challenge.unclaimed_claim = false;
        auth->challenge.requires_approval = false;
        auth->challenge.approved = true;
        auth->challenge.assigned_role =
            validAssignableRole(admin_assigned_role) ? admin_assigned_role : HAUS_ROLE_MEMBER;
    } else if (!hasPaired) {
        // First-client Hub claim: requires per-device setup_pop verification; never exposes code unauthenticated.
        auth->challenge.unclaimed_claim = true;
        auth->challenge.requires_approval = false;
        auth->challenge.approved = true;
        auth->challenge.assigned_role = HAUS_ROLE_ADMIN;
    } else {
        // Subsequent client: requires explicit existing-admin approval + admin-chosen role; code sent ONLY to admin.
        auth->challenge.unclaimed_claim = false;
        auth->challenge.requires_approval = true;
        auth->challenge.approved = false;
        auth->challenge.assigned_role = HAUS_ROLE_MEMBER;
    }

    copyStr(out_session_id, HAUS_AUTH_ID_MAX, auth->challenge.session_id);
    if (out_nonce != nullptr) copyStr(out_nonce, HAUS_AUTH_NONCE_HEX + 1U, auth->challenge.nonce);
    // Security invariant (Wave 1 §7.2): NEVER expose challengeCode to an unauthenticated caller!
    if (out_code != nullptr) {
        if (caller_is_admin) copyStr(out_code, HAUS_AUTH_CODE_LEN + 1U, auth->challenge.code);
        else out_code[0] = '\0';
    }
    if (hasPaired && !caller_is_admin && auth->on_pairing_notify != nullptr) {
        auth->on_pairing_notify(auth->notify_ctx, auth->challenge.session_id, auth->challenge.code,
                                auth->challenge.requester_name, auth->challenge.expires_ms);
    }
    return true;
}

bool haus_auth_decide_challenge(haus_hub_auth_t *auth, const char *session_id, bool approve,
                                haus_client_role_t assigned_role) {
    if (auth == nullptr || session_id == nullptr || !auth->challenge.active) return false;
    if (!ctStrEq(auth->challenge.session_id, session_id)) return false;
    if (!approve) {
        markConsumed(*auth, session_id);
        haus::crypto::zeroize(auth->challenge);
        return true;
    }
    auth->challenge.assigned_role = validAssignableRole(assigned_role) ? assigned_role : HAUS_ROLE_MEMBER;
    auth->challenge.approved = true;
    return true;
}

bool haus_auth_confirm_challenge(haus_hub_auth_t *auth, uint64_t now_ms, const char *session_id, const char *code,
                                 const char *setup_pop, const char *nonce, const char *client_id,
                                 const char *client_name, const char *expected_home_id, const char *expected_hub_id,
                                 char out_grant_id[HAUS_AUTH_ID_MAX], const char **out_error) {
    const auto fail = [&](const char *e) {
        if (out_error != nullptr) *out_error = e;
        return false;
    };
    if (auth == nullptr || session_id == nullptr || client_id == nullptr || client_id[0] == '\0' ||
        out_grant_id == nullptr)
        return fail("invalid_request_payload");
    if (wasConsumed(*auth, session_id)) return fail("replay_detected");
    if (expected_hub_id == nullptr || expected_hub_id[0] == '\0' || !ctStrEq(expected_hub_id, auth->identity.hub_id))
        return fail("spoofed_hub");
    if (expected_home_id == nullptr || expected_home_id[0] == '\0' ||
        !ctStrEq(expected_home_id, auth->identity.home_id))
        return fail("wrong_home");
    if (!auth->challenge.active || !ctStrEq(auth->challenge.session_id, session_id)) return fail("pairing_cancelled");
    if (now_ms >= auth->challenge.expires_ms) {
        haus::crypto::zeroize(auth->challenge);
        return fail("pairing_expired");
    }
    if (nonce == nullptr || !ctStrEq(nonce, auth->challenge.nonce)) return fail("invalid_nonce");

    if (auth->challenge.unclaimed_claim) {
        if (now_ms < auth->prov_lockout_until_ms) return fail("rate_limited");
        if (setup_pop == nullptr || !ctStrEq(setup_pop, auth->identity.setup_pop)) {
            recordProvFailure(*auth, now_ms);
            if (auth->prov_failed_attempts == 0U) haus::crypto::zeroize(auth->challenge);
            return fail("invalid_setup_pop");
        }
        auth->prov_failed_attempts = 0U;
        auth->prov_lockout_until_ms = 0U;
    } else {
        if (now_ms < auth->challenge.lockout_until_ms) return fail("rate_limited");
        if (auth->challenge.requires_approval && !auth->challenge.approved) return fail("approval_required");
        if (code == nullptr || !ctStrEq(code, auth->challenge.code)) {
            ++auth->challenge.failed_attempts;
            const std::uint32_t shift = auth->challenge.failed_attempts > 5U ? 5U : auth->challenge.failed_attempts;
            auth->challenge.lockout_until_ms = now_ms + (1000ULL << shift);
            if (auth->challenge.failed_attempts >= 5U) haus::crypto::zeroize(auth->challenge);
            return fail("invalid_pairing_code");
        }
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
    // Security invariant (Wave 1 §7.3): strictly server/admin-assigned role, never client-controlled.
    slot->role = validAssignableRole(auth->challenge.assigned_role) ? auth->challenge.assigned_role : HAUS_ROLE_MEMBER;
    slot->expires_ms = now_ms + HAUS_AUTH_CHALLENGE_TTL_MS;
    copyStr(out_grant_id, HAUS_AUTH_ID_MAX, slot->grant_id);
    markConsumed(*auth, session_id);
    haus::crypto::zeroize(auth->challenge);
    return true;
}

bool haus_auth_pair(haus_hub_auth_t *auth, uint64_t now_ms, const char *grant_id, haus_session_creds_t *out_creds,
                    const char **out_error) {
    const auto fail = [&](const char *e) {
        if (out_error != nullptr) *out_error = e;
        return false;
    };
    if (auth == nullptr || grant_id == nullptr || grant_id[0] == '\0' || out_creds == nullptr)
        return fail("invalid_request_payload");
    if (wasConsumed(*auth, grant_id)) return fail("replay_detected");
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
        if (!(s.in_use && s.revoked) && sessionExpired(*auth, s, now_ms)) {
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
    initSessionDeadlines(*auth, *slot, now_ms);
    hashToken(out_creds->session_token, slot->token_hash);
    hashToken(out_creds->refresh_token, slot->refresh_hash);
    markConsumed(*auth, grant_id);
    g->in_use = false;

    copyStr(out_creds->session_id, sizeof out_creds->session_id, slot->session_id);
    out_creds->expires_ms = slot->expires_ms;
    out_creds->expires_wall_s = slot->expires_wall_s;
    out_creds->role = slot->role;
    return persistSession(*auth, *slot);
}

const haus_client_session_t *haus_auth_authenticate(const haus_hub_auth_t *auth, uint64_t now_ms,
                                                    const char *bearer_token) {
    if (auth == nullptr || bearer_token == nullptr || bearer_token[0] == '\0') return nullptr;
    std::array<std::uint8_t, HAUS_SHA256_BYTES> h{};
    hashToken(bearer_token, h.data());
    const auto *found = haus_auth_live_session(auth, now_ms, h.data());
    haus::crypto::zeroize(h);
    return found;
}

const haus_client_session_t *haus_auth_live_session(const haus_hub_auth_t *auth, uint64_t now_ms,
                                                    const uint8_t *token_hash) {
    if (!auth || !token_hash) return nullptr;
    const auto h = std::span<const std::uint8_t>(token_hash, HAUS_SHA256_BYTES);
    const haus_client_session_t *found = nullptr;
    for (const auto &s : auth->sessions) {
        if (sessionExpired(*auth, s, now_ms)) continue;
        if (haus::crypto::equal(h, std::span<const std::uint8_t>(s.token_hash, HAUS_SHA256_BYTES))) found = &s;
    }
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
        if (!s.in_use || s.revoked || !ctStrEq(s.session_id, session_id)) continue;
        // Replay detection (Wave 1 §7.9): replaying an already-rotated refresh token revokes the session.
        if (s.has_prev_refresh &&
            haus::crypto::equal(h, std::span<const std::uint8_t>(s.prev_refresh_hash, HAUS_SHA256_BYTES))) {
            haus::crypto::zeroize(h);
            if (!commitRevocation(*auth, s)) {
                // Preserve fail-closed replay handling in RAM while a durable retry is pending.
                s.revoked = true;
                s.last_checkpoint_ms = now_ms;
            }
            return false;
        }
        if (sessionExpired(*auth, s, now_ms)) continue;
        if (haus::crypto::equal(h, std::span<const std::uint8_t>(s.refresh_hash, HAUS_SHA256_BYTES))) {
            slot = &s;
            break;
        }
    }
    haus::crypto::zeroize(h);
    if (slot == nullptr) return false;

    std::memset(out_creds, 0, sizeof *out_creds);
    if (!randomHex(32U, out_creds->session_token) || !randomHex(32U, out_creds->refresh_token)) {
        haus::crypto::zeroize(*out_creds);
        return false;
    }
    haus_client_session_t next = *slot;
    std::memcpy(next.prev_refresh_hash, next.refresh_hash, sizeof next.prev_refresh_hash);
    next.has_prev_refresh = true;
    hashToken(out_creds->session_token, next.token_hash);
    hashToken(out_creds->refresh_token, next.refresh_hash);
    initSessionDeadlines(*auth, next, now_ms);
    const bool saved = persistSession(*auth, next);
    if (saved) *slot = next;
    haus::crypto::zeroize(next);
    if (!saved) {
        haus::crypto::zeroize(*out_creds);
        return false;
    }
    copyStr(out_creds->session_id, sizeof out_creds->session_id, slot->session_id);
    out_creds->expires_ms = slot->expires_ms;
    out_creds->expires_wall_s = slot->expires_wall_s;
    out_creds->role = slot->role;
    return true;
}

bool haus_auth_logout(haus_hub_auth_t *auth, const char *session_id) {
    if (auth == nullptr || session_id == nullptr) return false;
    for (auto &s : auth->sessions) {
        if (s.in_use && ctStrEq(s.session_id, session_id)) return commitRevocation(*auth, s);
    }
    return false;
}

} // extern "C"
