/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Hybrid Post-Quantum Pairing API endpoints (`haus-pq-v1`, Phase 78 A16):
 *   - POST /api/auth/pq/offer
 *   - POST /api/auth/pq/complete
 * Uses unioned non-overlapping scratch buffers (~8.8 KB offer / ~11.2 KB complete) and unlocks
 * the Hub mutex during ML-KEM-768 and ML-DSA-65 operations to keep automations responsive.
 */

#pragma once

#include "haus/api/router.hpp"
#include "haus/crypto/pairing.h"
#include "haus/crypto/pq.h"
#include "haus/crypto/pq_codec.hpp"
#include "haus/crypto/secure.hpp"
#include "haus/crypto/sha256.h"
#include "haus/platform/crypto.h"
#include "haus/platform/entropy.h"

#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::api_detail {

inline constexpr std::uint64_t kPqOfferTtlMs = 120000ULL;
inline constexpr std::uint8_t kPqMaxBadAttempts = 3U;

inline bool ensurePqIdentitySeed(haus_hub_t &hub) {
    if (hub.auth.identity.mldsa_ready) return true;
    std::size_t len = 0U;
    if (hub.store.mounted) {
        const auto err = haus_domain_get(&hub.store, HAUS_REC_HUB_IDENTITY, "pq_seed", hub.auth.identity.mldsa_seed,
                                         sizeof hub.auth.identity.mldsa_seed, &len, nullptr);
        if (err == HAUS_STORE_OK && len == sizeof hub.auth.identity.mldsa_seed) {
            hub.auth.identity.mldsa_ready = true;
            return true;
        }
        if (err != HAUS_STORE_ERR_NOT_FOUND) return false;
    }
    if (!haus_platform_entropy(hub.auth.identity.mldsa_seed, sizeof hub.auth.identity.mldsa_seed)) return false;
    if (hub.store.mounted &&
        haus_domain_put(&hub.store, HAUS_REC_HUB_IDENTITY, "pq_seed", hub.auth.identity.mldsa_seed,
                        sizeof hub.auth.identity.mldsa_seed, true, nullptr) != HAUS_STORE_OK) {
        haus_zeroize(hub.auth.identity.mldsa_seed, sizeof hub.auth.identity.mldsa_seed);
        return false;
    }
    hub.auth.identity.mldsa_ready = true;
    return true;
}

struct PqBusyLease {
    haus_hub_t &hub;
    explicit PqBusyLease(haus_hub_t &h) : hub(h) { hub.auth.pq.busy = true; }
    ~PqBusyLease() { hub.auth.pq.busy = false; }
};

inline void clearPqPending(haus_pq_pending_t &p) {
    haus_zeroize(p.x25519_priv, sizeof p.x25519_priv);
    haus_zeroize(p.mlkem_coins, sizeof p.mlkem_coins);
    p.active = false;
}

HAUS_API_NOINLINE inline bool handlePqOffer(haus_hub_t &hub, std::uint64_t nowMs, haus_api_response_t &res) {
    if (hub.auth.pq.busy) { writeError(res, 503U, "pq_handshake_busy"); return true; }
    if (!ensurePqIdentitySeed(hub)) { writeError(res, 503U, "pq_identity_unavailable"); return true; }
    std::uint8_t nonce[32]{}, xPriv[32]{}, xPub[32]{}, kemCoins[HAUS_PQ_MLKEM768_COINS_BYTES]{};
    if (!haus_platform_entropy(nonce, sizeof nonce) || !haus_hap_x25519_keygen(xPriv, xPub) ||
        !haus_platform_entropy(kemCoins, sizeof kemCoins)) {
        haus_zeroize(xPriv, sizeof xPriv);
        haus_zeroize(kemCoins, sizeof kemCoins);
        writeError(res, 503U, "entropy_unavailable");
        return true;
    }
    std::uint8_t mldsaSeed[HAUS_PQ_MLDSA65_SEED_BYTES]{}, edPub[32]{};
    std::memcpy(mldsaSeed, hub.auth.identity.mldsa_seed, sizeof mldsaSeed);
    std::memcpy(edPub, hub.auth.identity.ed_pub, sizeof edPub);
    char hubId[HAUS_AUTH_ID_MAX]{}, homeId[HAUS_AUTH_ID_MAX]{};
    std::memcpy(hubId, hub.auth.identity.hub_id, sizeof hubId);
    std::memcpy(homeId, hub.auth.identity.home_id, sizeof homeId);
    const std::uint64_t expires = nowMs + kPqOfferTtlMs;

    PqBusyLease busy(hub);
    void (*const unlockFn)(void *) = hub.io_unlock_fn;
    void (*const lockFn)(void *) = hub.io_lock_fn;
    void *const lockCtx = hub.io_lock_ctx;
    if (unlockFn != nullptr) unlockFn(lockCtx);

    struct OfferWork {
        union {
            struct { std::uint8_t pk[HAUS_PQ_MLKEM768_PK_BYTES], sk[HAUS_PQ_MLKEM768_SK_BYTES]; } kem;
            struct { std::uint8_t pk[HAUS_PQ_MLDSA65_PK_BYTES], sk[HAUS_PQ_MLDSA65_SK_BYTES]; } dsa;
        } u;
        char pemBuf[2800];
    };
    auto *work = static_cast<OfferWork *>(std::calloc(1U, sizeof(OfferWork)));
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    bool ok = work != nullptr;
    if (ok) {
        char nonceHex[65]{};
        pq_codec::bytesToHex(nonce, nonceHex);
        w.put('{');
        bool f = true;
        kvStr(w, f, "posture", "hybrid-pq");
        kvStr(w, f, "suite", pq_codec::kSuiteId);
        kvStr(w, f, "hubId", hubId);
        kvStr(w, f, "homeId", homeId);
        kvStr(w, f, "hubNonceHex", nonceHex);
        std::size_t pemLen = 0U;
        ok = pq_codec::encodeSpkiPem(pq_codec::kSpkiX25519, xPub, work->pemBuf, sizeof work->pemBuf, pemLen);
        if (ok) kvStr(w, f, "x25519PublicPem", std::string_view(work->pemBuf, pemLen));
        ok = ok && haus_pq_mlkem768_keypair_derand(work->u.kem.pk, work->u.kem.sk, kemCoins) &&
             pq_codec::encodeSpkiPem(pq_codec::kSpkiMlkem768, work->u.kem.pk, work->pemBuf, sizeof work->pemBuf,
                                     pemLen);
        if (ok) kvStr(w, f, "mlkemPublicPem", std::string_view(work->pemBuf, pemLen));
        haus_zeroize(&work->u.kem, sizeof work->u.kem);
        ok = ok && pq_codec::encodeSpkiPem(pq_codec::kSpkiEd25519, edPub, work->pemBuf, sizeof work->pemBuf, pemLen);
        if (ok) kvStr(w, f, "hubEd25519PublicPem", std::string_view(work->pemBuf, pemLen));
        ok = ok && haus_pq_mldsa65_keypair_derand(work->u.dsa.pk, work->u.dsa.sk, mldsaSeed) &&
             pq_codec::encodeSpkiPem(pq_codec::kSpkiMldsa65, work->u.dsa.pk, work->pemBuf, sizeof work->pemBuf,
                                     pemLen);
        if (ok) kvStr(w, f, "hubMldsaPublicPem", std::string_view(work->pemBuf, pemLen));
        kvU64(w, f, "expiresAtMs", expires);
        w.put('}');
        ok = ok && (w.size < w.out.size());
    }
    haus_zeroize(mldsaSeed, sizeof mldsaSeed);
    if (work != nullptr) { haus_zeroize(work, sizeof(*work)); std::free(work); }

    if (lockFn != nullptr) lockFn(lockCtx);
    if (!hub.booted || !ok) {
        haus_zeroize(xPriv, sizeof xPriv);
        haus_zeroize(kemCoins, sizeof kemCoins);
        writeError(res, 503U, !hub.booted ? "hub_unavailable" : "pq_offer_failed");
        return true;
    }
    auto &p = hub.auth.pq;
    p.active = true;
    p.failed_attempts = 0U;
    std::memcpy(p.hub_nonce, nonce, sizeof p.hub_nonce);
    std::memcpy(p.x25519_priv, xPriv, sizeof p.x25519_priv);
    std::memcpy(p.mlkem_coins, kemCoins, sizeof p.mlkem_coins);
    p.created_ms = nowMs;
    p.expires_ms = expires;
    haus_zeroize(xPriv, sizeof xPriv);
    haus_zeroize(kemCoins, sizeof kemCoins);
    res.status = 200U;
    res.body_len = w.finish();
    return true;
}

HAUS_API_NOINLINE inline bool handlePqComplete(haus_hub_t &hub, const haus_api_request_t &req, std::uint64_t nowMs,
                                               haus_api_response_t &res) {
    if (req.body == nullptr || req.body_len == 0U || req.body_len > HAUS_API_MAX_PQ_REQ_BODY) {
        writeError(res, 400U, "pq_invalid_client_payload"); return true;
    }
    if (hub.auth.pq.busy) { writeError(res, 503U, "pq_handshake_busy"); return true; }
    if (!hub.auth.pq.active) { writeError(res, 409U, "pq_pairing_replay"); return true; }
    if (nowMs >= hub.auth.pq.expires_ms) { clearPqPending(hub.auth.pq); writeError(res, 409U, "pq_pairing_expired"); return true; }
    if (!ensurePqIdentitySeed(hub)) { writeError(res, 503U, "pq_identity_unavailable"); return true; }

    const std::string_view body(req.body, req.body_len);
    char suite[64]{}, clientId[HAUS_AUTH_ID_MAX]{}, clientName[HAUS_AUTH_NAME_MAX]{}, clientNonceHex[68]{};
    char grantId[HAUS_AUTH_ID_MAX]{}, setupPop[32]{};
    std::size_t n = 0U;
    bool hasSuite = false, hasCid = false, hasCname = false, hasCnonce = false, hasGrant = false, hasPop = false;
    if (!pq_codec::scanJsonString(body, "suite", suite, sizeof suite, n, hasSuite) || !hasSuite ||
        std::string_view(suite, n) != pq_codec::kSuiteId) { writeError(res, 400U, "pq_downgrade_rejected"); return true; }
    if (!pq_codec::scanJsonString(body, "clientId", clientId, sizeof clientId, n, hasCid) || !hasCid || n == 0U ||
        !pq_codec::scanJsonString(body, "clientNonceHex", clientNonceHex, sizeof clientNonceHex, n, hasCnonce) ||
        !hasCnonce || !pq_codec::isHex64(std::string_view(clientNonceHex, n)) ||
        !pq_codec::scanJsonString(body, "grantId", grantId, sizeof grantId, n, hasGrant) ||
        !pq_codec::scanJsonString(body, "setupPop", setupPop, sizeof setupPop, n, hasPop) ||
        !pq_codec::scanJsonString(body, "clientName", clientName, sizeof clientName, n, hasCname)) {
        haus_zeroize(setupPop, sizeof setupPop);
        haus_zeroize(grantId, sizeof grantId);
        writeError(res, 400U, "pq_invalid_client_payload");
        return true;
    }

    const auto wipeInputSecrets = [&]() { haus_zeroize(setupPop, sizeof setupPop); haus_zeroize(grantId, sizeof grantId); };
    const auto ctStrEq = [](const char *a, const char *b) {
        const std::size_t len = std::strlen(a);
        return std::strlen(b) == len &&
               haus::crypto::equal(std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(a), len),
                                   std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(b), len));
    };
    const auto rejectAuth = [&](std::uint16_t st, const char *code, bool throttle) {
        if (throttle) {
            ++hub.auth.prov_failed_attempts;
            const std::uint32_t shift = hub.auth.prov_failed_attempts > 6U ? 6U : hub.auth.prov_failed_attempts;
            hub.auth.prov_lockout_until_ms = nowMs + (1000ULL << shift);
            if (hub.auth.prov_failed_attempts >= HAUS_AUTH_PROV_MAX_ATTEMPTS) {
                hub.auth.prov_lockout_until_ms = nowMs + HAUS_AUTH_PROV_LOCKOUT_MS;
                hub.auth.prov_failed_attempts = 0U;
                if (hub.auth.prov_state == HAUS_PROV_SOFTAP_ACTIVE || hub.auth.prov_state == HAUS_PROV_RECOVERY_SOFTAP) {
                    hub.auth.prov_state = hub.auth.wifi.configured ? HAUS_PROV_PROVISIONED_STA : HAUS_PROV_UNPROVISIONED;
                    hub.auth.softap_until_ms = 0U;
                }
            }
        }
        wipeInputSecrets();
        writeError(res, st, code);
        return true;
    };

    bool authorizedGrant = false, authorizedPop = false;
    if (hasGrant && grantId[0] != '\0') {
        if (nowMs < hub.auth.prov_lockout_until_ms) return rejectAuth(429U, "rate_limited", false);
        for (const auto &g : hub.auth.grants) {
            if (g.in_use && !g.revoked && nowMs < g.expires_ms && ctStrEq(g.grant_id, grantId) &&
                std::strcmp(g.client_id, clientId) == 0) {
                authorizedGrant = true;
                break;
            }
        }
        if (!authorizedGrant) return rejectAuth(401U, "invalid_grant", true);
    } else if (hasPop && setupPop[0] != '\0') {
        if (haus_auth_active_sessions(&hub.auth, nowMs) > 0U) return rejectAuth(403U, "approval_required", false);
        if (nowMs < hub.auth.prov_lockout_until_ms) return rejectAuth(429U, "rate_limited", false);
        if (!ctStrEq(setupPop, hub.auth.identity.setup_pop)) return rejectAuth(401U, "invalid_setup_pop", true);
        authorizedPop = true;
    } else {
        return rejectAuth(401U, "pq_authorization_required", false);
    }

    std::uint8_t hubNonce[32]{}, xPriv[32]{}, xPub[32]{}, kemCoins[HAUS_PQ_MLKEM768_COINS_BYTES]{};
    std::uint8_t edSeed[32]{}, dsaSeed[HAUS_PQ_MLDSA65_SEED_BYTES]{};
    std::memcpy(hubNonce, hub.auth.pq.hub_nonce, sizeof hubNonce);
    std::memcpy(xPriv, hub.auth.pq.x25519_priv, sizeof xPriv);
    std::memcpy(kemCoins, hub.auth.pq.mlkem_coins, sizeof kemCoins);
    std::memcpy(edSeed, hub.auth.identity.ed_seed, sizeof edSeed);
    std::memcpy(dsaSeed, hub.auth.identity.mldsa_seed, sizeof dsaSeed);
    char hubId[HAUS_AUTH_ID_MAX]{}, homeId[HAUS_AUTH_ID_MAX]{};
    std::memcpy(hubId, hub.auth.identity.hub_id, sizeof hubId);
    std::memcpy(homeId, hub.auth.identity.home_id, sizeof homeId);

    PqBusyLease busy(hub);
    void (*const unlockFn)(void *) = hub.io_unlock_fn;
    void (*const lockFn)(void *) = hub.io_lock_fn;
    void *const lockCtx = hub.io_lock_ctx;
    if (unlockFn != nullptr) unlockFn(lockCtx);

    // Unioned non-overlapping phase workspace (~13.4 KiB vs ~25.6 KiB flat).
    struct CompleteWork {
        union {
            struct {
                char text[4600];
                std::uint8_t dsaPk[HAUS_PQ_MLDSA65_PK_BYTES];
                std::uint8_t dsaSig[HAUS_PQ_MLDSA65_SIG_BYTES];
            } verify;
            struct {
                std::uint8_t pk[HAUS_PQ_MLKEM768_PK_BYTES];
                std::uint8_t sk[HAUS_PQ_MLKEM768_SK_BYTES];
                std::uint8_t ct[HAUS_PQ_MLKEM768_CT_BYTES];
                char pem[1760];
            } kem;
            struct {
                std::uint8_t pk[HAUS_PQ_MLDSA65_PK_BYTES];
                std::uint8_t sk[HAUS_PQ_MLDSA65_SK_BYTES];
            } sign;
            char sigB64[4500];
        } u;
        std::uint8_t clientXPub[32];
        std::uint8_t clientEdPub[32];
        std::uint8_t clientEdSig[64];
        std::uint8_t hubEdSig[64];
        std::uint8_t hubDsaSig[HAUS_PQ_MLDSA65_SIG_BYTES];
        std::uint8_t transcript[32];
        std::uint8_t sessionKey[32];
    };

    auto *work = static_cast<CompleteWork *>(std::calloc(1U, sizeof(CompleteWork)));
    std::uint16_t errStatus = 503U;
    const char *errCode = "pq_out_of_memory";
    bool ok = false;
    const auto fail = [&](std::uint16_t st, const char *code) {
        if (work != nullptr) { haus_zeroize(work, sizeof(*work)); std::free(work); }
        wipeInputSecrets();
        writeError(res, st, code);
        return true;
    };

    if (work != nullptr) {
        errStatus = 400U;
        errCode = "pq_invalid_client_payload";
        std::size_t flen = 0U, decLen = 0U, pemLen = 0U;
        bool f1 = false, f2 = false, f3 = false, f4 = false, f5 = false, f6 = false;
        std::uint8_t ikm[64]{};

        char hubNonceHex[65]{};
        pq_codec::bytesToHex(hubNonce, hubNonceHex);
        haus_sha256_ctx_t sha{};
        haus_sha256_init(&sha);
        pq_codec::hashField(sha, "HAUS-PQ-PAIRING-TRANSCRIPT-V1");
        pq_codec::hashField(sha, pq_codec::kSuiteId);
        pq_codec::hashField(sha, hubId);
        pq_codec::hashField(sha, homeId);
        pq_codec::hashField(sha, clientId);
        pq_codec::hashField(sha, hubNonceHex);
        pq_codec::hashField(sha, clientNonceHex);

        bool phase1 = haus_platform_x25519_public(xPub, xPriv) &&
                      pq_codec::encodeSpkiPem(pq_codec::kSpkiX25519, xPub, work->u.kem.pem, sizeof work->u.kem.pem,
                                              pemLen);
        if (phase1) pq_codec::hashField(sha, std::string_view(work->u.kem.pem, pemLen));
        phase1 = phase1 &&
                 pq_codec::scanJsonString(body, "x25519PublicPem", work->u.kem.pem, sizeof work->u.kem.pem, flen, f1) &&
                 f1 && pq_codec::decodeSpkiPem(std::string_view(work->u.kem.pem, flen), pq_codec::kSpkiX25519,
                                               work->clientXPub);
        if (phase1) pq_codec::hashField(sha, std::string_view(work->u.kem.pem, flen));
        phase1 = phase1 && haus_pq_mlkem768_keypair_derand(work->u.kem.pk, work->u.kem.sk, kemCoins) &&
                 pq_codec::encodeSpkiPem(pq_codec::kSpkiMlkem768, work->u.kem.pk, work->u.kem.pem,
                                         sizeof work->u.kem.pem, pemLen);
        if (phase1) pq_codec::hashField(sha, std::string_view(work->u.kem.pem, pemLen));
        phase1 = phase1 &&
                 pq_codec::scanJsonString(body, "mlkemCiphertextB64", work->u.kem.pem, sizeof work->u.kem.pem, flen,
                                          f2) &&
                 f2 && pq_codec::b64Decode(std::string_view(work->u.kem.pem, flen), work->u.kem.ct,
                                           sizeof work->u.kem.ct, decLen, false) &&
                 decLen == sizeof work->u.kem.ct;
        if (phase1) {
            pq_codec::hashField(sha, std::string_view(work->u.kem.pem, flen));
            haus_sha256_final(&sha, work->transcript);
            phase1 = haus_hap_x25519_shared(xPriv, work->clientXPub, ikm) &&
                     haus_pq_mlkem768_decaps(ikm + 32U, work->u.kem.ct, work->u.kem.sk);
        }
        haus_zeroize(&work->u.kem, sizeof work->u.kem);

        if (phase1) {
            const bool parsedAuth =
                pq_codec::scanJsonString(body, "clientEd25519PublicPem", work->u.verify.text,
                                         sizeof work->u.verify.text, flen, f3) &&
                f3 && pq_codec::decodeSpkiPem(std::string_view(work->u.verify.text, flen), pq_codec::kSpkiEd25519,
                                              work->clientEdPub) &&
                pq_codec::scanJsonString(body, "clientMldsaPublicPem", work->u.verify.text, sizeof work->u.verify.text,
                                         flen, f4) &&
                f4 && pq_codec::decodeSpkiPem(std::string_view(work->u.verify.text, flen), pq_codec::kSpkiMldsa65,
                                              work->u.verify.dsaPk) &&
                pq_codec::scanJsonString(body, "ed25519SignatureB64", work->u.verify.text, sizeof work->u.verify.text,
                                         flen, f5) &&
                f5 && pq_codec::b64Decode(std::string_view(work->u.verify.text, flen), work->clientEdSig,
                                          sizeof work->clientEdSig, decLen, false) &&
                decLen == sizeof work->clientEdSig &&
                pq_codec::scanJsonString(body, "mldsaSignatureB64", work->u.verify.text, sizeof work->u.verify.text,
                                         flen, f6) &&
                f6 && pq_codec::b64Decode(std::string_view(work->u.verify.text, flen), work->u.verify.dsaSig,
                                          sizeof work->u.verify.dsaSig, decLen, false) &&
                decLen == sizeof work->u.verify.dsaSig;
            if (parsedAuth) {
                const bool edOk = haus_hap_ed25519_verify(work->clientEdPub, work->transcript, sizeof work->transcript,
                                                          work->clientEdSig);
                const bool dsaOk = haus_pq_mldsa65_verify(work->u.verify.dsaSig, work->transcript,
                                                          sizeof work->transcript, work->u.verify.dsaPk);
                haus_zeroize(&work->u.verify, sizeof work->u.verify);
                if (!edOk || !dsaOk) {
                    errStatus = 401U;
                    errCode = "pq_client_authentication_failed";
                } else {
                    haus_hkdf_sha256(work->transcript, sizeof work->transcript, ikm, sizeof ikm,
                                     reinterpret_cast<const std::uint8_t *>(pq_codec::kSuiteId.data()),
                                     pq_codec::kSuiteId.size(), work->sessionKey, sizeof work->sessionKey);
                    std::uint8_t hubConfirm[12U + 32U]{};
                    std::memcpy(hubConfirm, "HUB-CONFIRM:", 12U);
                    std::memcpy(hubConfirm + 12U, work->transcript, 32U);
                    ok = haus_pq_mldsa65_keypair_derand(work->u.sign.pk, work->u.sign.sk, dsaSeed) &&
                         haus_hap_ed25519_sign(edSeed, hubConfirm, sizeof hubConfirm, work->hubEdSig) &&
                         haus_pq_mldsa65_sign(work->hubDsaSig, hubConfirm, sizeof hubConfirm, work->u.sign.sk);
                    haus_zeroize(&work->u.sign, sizeof work->u.sign);
                    if (!ok) {
                        errStatus = 503U;
                        errCode = "pq_sign_failed";
                    }
                }
            }
        }
        haus_zeroize(ikm, sizeof ikm);
    }
    haus_zeroize(xPriv, sizeof xPriv);
    haus_zeroize(kemCoins, sizeof kemCoins);
    haus_zeroize(edSeed, sizeof edSeed);
    haus_zeroize(dsaSeed, sizeof dsaSeed);

    if (lockFn != nullptr) lockFn(lockCtx);
    if (!hub.booted) return fail(503U, "hub_unavailable");
    if (!ok) {
        if (errStatus == 401U && ++hub.auth.pq.failed_attempts >= kPqMaxBadAttempts) clearPqPending(hub.auth.pq);
        return fail(errStatus, errCode);
    }
    const std::uint64_t commitNow = hub.clock.mono_ms > nowMs ? hub.clock.mono_ms : nowMs;
    if (!hub.auth.pq.active || std::memcmp(hub.auth.pq.hub_nonce, hubNonce, sizeof hubNonce) != 0)
        return fail(409U, "pq_pairing_replay");
    if (commitNow >= hub.auth.pq.expires_ms) {
        clearPqPending(hub.auth.pq);
        return fail(409U, "pq_pairing_expired");
    }

    char effectiveGrant[HAUS_AUTH_ID_MAX]{};
    const char *pairErr = "pair_failed";
    std::uint16_t pairStatus = 401U;
    bool paired = false;
    haus_session_creds_t creds{};
    if (authorizedGrant) {
        paired = haus_auth_pair(&hub.auth, commitNow, grantId, &creds, &pairErr);
    } else if (authorizedPop) {
        if (haus_auth_active_sessions(&hub.auth, commitNow) > 0U) {
            pairStatus = 403U;
            pairErr = "approval_required";
        } else {
            char sid[HAUS_AUTH_ID_MAX]{}, code[HAUS_AUTH_CODE_LEN + 1U]{}, cnonce[HAUS_AUTH_NONCE_HEX + 1U]{};
            const char *cname = (hasCname && clientName[0] != '\0') ? clientName : clientId;
            if (haus_auth_open_challenge(&hub.auth, commitNow, cname, false, HAUS_ROLE_ADMIN, sid, code, cnonce) &&
                haus_auth_confirm_challenge(&hub.auth, commitNow, sid, nullptr, setupPop, cnonce, clientId, cname,
                                            hub.auth.identity.home_id, hub.auth.identity.hub_id, effectiveGrant,
                                            &pairErr))
                paired = haus_auth_pair(&hub.auth, commitNow, effectiveGrant, &creds, &pairErr);
            haus_zeroize(code, sizeof code);
            haus_zeroize(cnonce, sizeof cnonce);
            haus_zeroize(sid, sizeof sid);
        }
    }
    haus_zeroize(effectiveGrant, sizeof effectiveGrant);
    if (!paired) {
        haus_zeroize(&creds, sizeof creds);
        return fail(pairStatus, pairErr != nullptr ? pairErr : "pair_failed");
    }
    wipeInputSecrets();

    std::memcpy(hub.auth.pq.last_consumed_nonce, hubNonce, sizeof hubNonce);
    hub.auth.pq.has_consumed = true;
    clearPqPending(hub.auth.pq);

    std::uint8_t proof[HAUS_SHA256_BYTES]{};
    haus_hmac_sha256_ctx_t hctx{};
    haus_hmac_sha256_init(&hctx, work->sessionKey, sizeof work->sessionKey);
    static constexpr char kBind[] = "HAUS-PQ-SESSION-BIND:";
    haus_hmac_sha256_update(&hctx, reinterpret_cast<const std::uint8_t *>(kBind), sizeof(kBind) - 1U);
    haus_hmac_sha256_update(&hctx, reinterpret_cast<const std::uint8_t *>(creds.session_id),
                            std::strlen(creds.session_id));
    haus_hmac_sha256_update(&hctx, work->transcript, sizeof work->transcript);
    haus_hmac_sha256_final(&hctx, proof);

    char trHex[65]{}, proofHex[65]{}, edSigB64[96]{};
    pq_codec::bytesToHex(work->transcript, trHex);
    pq_codec::bytesToHex(proof, proofHex);
    std::size_t edSigLen = 0U, dsaSigLen = 0U;
    const bool encOk = pq_codec::b64Encode(work->hubEdSig, edSigB64, sizeof edSigB64, edSigLen, false) &&
                       pq_codec::b64Encode(work->hubDsaSig, work->u.sigB64, sizeof work->u.sigB64, dsaSigLen, false);
    wire::Text w{std::span<char>(res.body, sizeof res.body)};
    if (encOk) {
        w.put('{');
        bool f = true;
        kvStr(w, f, "posture", "hybrid-pq");
        kvStr(w, f, "suite", pq_codec::kSuiteId);
        kvStr(w, f, "transcriptHashHex", trHex);
        kvStr(w, f, "hubEd25519SigB64", std::string_view(edSigB64, edSigLen));
        kvStr(w, f, "hubMldsaSigB64", std::string_view(work->u.sigB64, dsaSigLen));
        kvStr(w, f, "sessionKeyProofHex", proofHex);
        kvStr(w, f, "sessionId", creds.session_id);
        kvStr(w, f, "sessionToken", creds.session_token);
        kvStr(w, f, "refreshToken", creds.refresh_token);
        kvStr(w, f, "role", roleName(creds.role));
        kvU64(w, f, "expiresAtMs", creds.expires_ms);
        w.put('}');
    }
    haus_zeroize(work, sizeof(*work));
    std::free(work);
    haus_zeroize(&creds, sizeof creds);
    if (!encOk || w.size >= w.out.size()) {
        haus_zeroize(res.body, sizeof res.body);
        writeError(res, 500U, "pq_response_overflow");
        return true;
    }
    res.status = 200U;
    res.body_len = w.finish();
    return true;
}

inline bool handlePqPairing(haus_hub_t &hub, std::string_view method, std::string_view path,
                            const haus_api_request_t &req, std::uint64_t nowMs, haus_api_response_t &res) {
    if (method == "POST" && path == "/api/auth/pq/offer") return handlePqOffer(hub, nowMs, res);
    if (method == "POST" && path == "/api/auth/pq/complete") return handlePqComplete(hub, req, nowMs, res);
    return false;
}

} // namespace haus::api_detail
