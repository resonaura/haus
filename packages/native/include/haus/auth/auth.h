/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Embedded Hub authentication, client pairing, SoftAP Wi-Fi provisioning (NO Bluetooth),
 * replay protection, rate limiting, and reboot-safe constant-time session management (C ABI).
 * Persists identity, credentials, and hashed session tokens encrypted in haus_domain_store_t.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/clock.h"
#include "haus/crypto/sha256.h"
#include "haus/storage/domain.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_AUTH_ID_MAX 48U
#define HAUS_AUTH_NAME_MAX 48U
#define HAUS_AUTH_TOKEN_HEX 64U /* 32 random bytes as lowercase hex */
#define HAUS_AUTH_NONCE_HEX 32U /* 16 random bytes as lowercase hex */
#define HAUS_AUTH_CODE_LEN 6U
#define HAUS_AUTH_SSID_MAX 32U
#define HAUS_AUTH_PASS_MAX 64U
#define HAUS_AUTH_MAX_SESSIONS 8U
#define HAUS_AUTH_MAX_GRANTS 4U
#define HAUS_AUTH_REPLAY_RING 16U
#define HAUS_AUTH_PROV_MAX_ATTEMPTS 5U
#define HAUS_AUTH_MAX_UNTRUSTED_BOOTS 64U
#define HAUS_AUTH_CHALLENGE_TTL_MS (300ULL * 1000ULL)
#define HAUS_AUTH_SESSION_TTL_MS (30ULL * 24ULL * 3600ULL * 1000ULL)
#define HAUS_AUTH_PROV_LOCKOUT_MS (300ULL * 1000ULL)

typedef enum {
    HAUS_ROLE_NONE = 0,
    HAUS_ROLE_GUEST = 1,
    HAUS_ROLE_MEMBER = 2,
    HAUS_ROLE_ADMIN = 3,
    HAUS_ROLE_NODE = 4,
} haus_client_role_t;

typedef enum {
    HAUS_PROV_UNPROVISIONED = 0,
    HAUS_PROV_SOFTAP_ACTIVE = 1,
    HAUS_PROV_PROVISIONED_STA = 2,
    HAUS_PROV_RECOVERY_SOFTAP = 3,
} haus_prov_state_t;

typedef struct {
    char hub_id[HAUS_AUTH_ID_MAX];
    char home_id[HAUS_AUTH_ID_MAX];
    char fingerprint[65];     /* SHA-256 hex of Ed25519 public key */
    char tls_fingerprint[65]; /* SHA-256 hex of device TLS X.509 certificate (for pinning) */
    uint8_t ed_seed[32];
    uint8_t ed_pub[32];
    uint8_t mldsa_seed[32];
    bool mldsa_ready;
    char setup_pop[16]; /* unique per-device SoftAP/onboarding secret (CSPRNG) */
    bool initialized;
} haus_hub_identity_t;

typedef struct {
    bool active;
    bool busy;
    uint8_t failed_attempts;
    bool has_consumed;
    uint8_t hub_nonce[32];
    uint8_t last_consumed_nonce[32];
    uint8_t x25519_priv[32];
    uint8_t mlkem_coins[64];
    uint64_t created_ms;
    uint64_t expires_ms;
} haus_pq_pending_t;

typedef struct {
    bool configured;
    char ssid[HAUS_AUTH_SSID_MAX + 1U];
    char password[HAUS_AUTH_PASS_MAX + 1U];
} haus_wifi_creds_t;

typedef struct {
    bool active;
    bool approved;
    bool requires_approval;
    bool unclaimed_claim; /* true only when Hub has zero paired admins; requires setup_pop */
    haus_client_role_t assigned_role; /* strictly server/admin-assigned, never client-controlled */
    char session_id[HAUS_AUTH_ID_MAX];
    char code[HAUS_AUTH_CODE_LEN + 1U];
    char nonce[HAUS_AUTH_NONCE_HEX + 1U];
    char requester_name[HAUS_AUTH_NAME_MAX];
    uint64_t created_ms;
    uint64_t expires_ms;
    uint32_t failed_attempts;
    uint64_t lockout_until_ms;
} haus_pairing_challenge_t;

typedef struct {
    bool in_use;
    bool revoked;
    char grant_id[HAUS_AUTH_ID_MAX];
    char client_id[HAUS_AUTH_ID_MAX];
    char client_name[HAUS_AUTH_NAME_MAX];
    haus_client_role_t role;
    uint64_t expires_ms;
} haus_pairing_grant_t;

typedef struct {
    bool in_use;
    bool revoked;
    char session_id[HAUS_AUTH_ID_MAX];
    char client_id[HAUS_AUTH_ID_MAX];
    char client_name[HAUS_AUTH_NAME_MAX];
    haus_client_role_t role;
    uint8_t token_hash[HAUS_SHA256_BYTES];
    uint8_t refresh_hash[HAUS_SHA256_BYTES];
    uint8_t prev_refresh_hash[HAUS_SHA256_BYTES];
    bool has_prev_refresh;
    uint64_t expires_ms;         /* monotonic deadline within current boot */
    uint64_t remaining_ttl_ms;   /* persisted monotonic TTL carried across reboots */
    uint64_t last_checkpoint_ms; /* monotonic timestamp of creation/refresh/checkpoint */
    uint64_t expires_wall_s;     /* UTC epoch seconds deadline when wall clock was trusted, else 0 */
    uint32_t created_boot_count; /* bounds validity when trusted wall clock is unavailable */
} haus_client_session_t;

typedef struct {
    char session_id[HAUS_AUTH_ID_MAX];
    char session_token[HAUS_AUTH_TOKEN_HEX + 1U];
    char refresh_token[HAUS_AUTH_TOKEN_HEX + 1U];
    uint64_t expires_ms;
    uint64_t expires_wall_s;
    haus_client_role_t role;
} haus_session_creds_t;

/** Fired ONLY to authenticated admin clients when a new client requests pairing (§57.5). */
typedef void (*haus_pairing_notify_fn)(void *ctx, const char *request_id, const char *code,
                                       const char *requester_name, uint64_t expires_ms);

typedef struct {
    haus_domain_store_t *store;
    const haus_clock_t *clock;
    uint32_t boot_count;
    haus_hub_identity_t identity;
    haus_wifi_creds_t wifi;
    haus_prov_state_t prov_state;
    uint64_t softap_until_ms;
    uint32_t prov_failed_attempts;
    uint64_t prov_lockout_until_ms;
    haus_pairing_challenge_t challenge;
    haus_pq_pending_t pq;
    haus_pairing_grant_t grants[HAUS_AUTH_MAX_GRANTS];
    haus_client_session_t sessions[HAUS_AUTH_MAX_SESSIONS];
    uint8_t consumed_ids[HAUS_AUTH_REPLAY_RING][16];
    uint32_t consumed_head;
    uint32_t consumed_count;
    haus_pairing_notify_fn on_pairing_notify;
    void *notify_ctx;
} haus_hub_auth_t;

/** Loads or creates unique CSPRNG Hub identity, Wi-Fi creds, and persisted sessions from `store`. */
bool haus_auth_init(haus_hub_auth_t *auth, haus_domain_store_t *store, uint64_t now_ms);

/** Binds monotonic/wall clock and current boot counter for reboot-safe session expiration. */
void haus_auth_attach_clock(haus_hub_auth_t *auth, const haus_clock_t *clock, uint32_t boot_count,
                            uint64_t now_ms);

/** Updates persisted remaining monotonic TTL for active sessions (call on clean shutdown). */
void haus_auth_checkpoint_sessions(haus_hub_auth_t *auth, uint64_t now_ms);

/** Starts a bounded SoftAP provisioning window (NO Bluetooth); never opens automatically when provisioned. */
bool haus_auth_begin_softap(haus_hub_auth_t *auth, uint64_t now_ms, uint64_t duration_ms, bool recovery);
/** Checks if SoftAP window or challenge expired and transitions safely without erasing Wi-Fi creds. */
void haus_auth_tick(haus_hub_auth_t *auth, uint64_t now_ms);
/** Stores Wi-Fi credentials encrypted in domain store; rate-limited PoP check in SoftAP mode or admin. */
bool haus_auth_provision_wifi(haus_hub_auth_t *auth, const char *ssid, const char *password,
                              const char *pop_code, bool caller_is_admin, uint64_t now_ms,
                              const char **out_error);

/** Opens a pairing challenge; NEVER exposes `out_code` unless `caller_is_admin` is true. */
bool haus_auth_open_challenge(haus_hub_auth_t *auth, uint64_t now_ms, const char *requester_name,
                              bool caller_is_admin, haus_client_role_t admin_assigned_role,
                              char out_session_id[HAUS_AUTH_ID_MAX],
                              char out_code[HAUS_AUTH_CODE_LEN + 1U],
                              char out_nonce[HAUS_AUTH_NONCE_HEX + 1U]);
/** Existing authenticated admin approves (with explicit role) or denies an open pairing request. */
bool haus_auth_decide_challenge(haus_hub_auth_t *auth, const char *session_id, bool approve,
                                haus_client_role_t assigned_role);
/** Verifies setup_pop (unclaimed) or admin-approved code + nonce + hub/home binding; server assigns role. */
bool haus_auth_confirm_challenge(haus_hub_auth_t *auth, uint64_t now_ms, const char *session_id,
                                 const char *code, const char *setup_pop, const char *nonce,
                                 const char *client_id, const char *client_name,
                                 const char *expected_home_id, const char *expected_hub_id,
                                 char out_grant_id[HAUS_AUTH_ID_MAX], const char **out_error);
/** Exchanges an unrevoked one-time grant for a persisted session and fresh bearer + refresh tokens. */
bool haus_auth_pair(haus_hub_auth_t *auth, uint64_t now_ms, const char *grant_id,
                    haus_session_creds_t *out_creds, const char **out_error);
/** Recheck an already authenticated live socket after expiration, revocation or refresh. */
const haus_client_session_t *haus_auth_live_session(const haus_hub_auth_t *auth, uint64_t now_ms,
                                                    const uint8_t *token_hash);

/** Constant-time bearer token check with reboot-safe expiry; returns active session pointer or NULL. */
const haus_client_session_t *haus_auth_authenticate(const haus_hub_auth_t *auth, uint64_t now_ms,
                                                    const char *bearer_token);
/** Verifies sessionId + bearer token for `/api/auth/resume`. */
const haus_client_session_t *haus_auth_resume(const haus_hub_auth_t *auth, uint64_t now_ms,
                                              const char *session_id, const char *bearer_token);
/** Rotates BOTH bearer and refresh tokens; immediately revokes session on replayed old refresh token. */
bool haus_auth_refresh(haus_hub_auth_t *auth, uint64_t now_ms, const char *session_id,
                       const char *refresh_token, haus_session_creds_t *out_creds);
/** Revokes and removes a session from RAM and persistent storage. */
bool haus_auth_logout(haus_hub_auth_t *auth, const char *session_id);
/** Active non-revoked, non-expired session count. */
uint32_t haus_auth_active_sessions(const haus_hub_auth_t *auth, uint64_t now_ms);

#ifdef __cplusplus
}
#endif
