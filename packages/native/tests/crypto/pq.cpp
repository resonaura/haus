/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Post-quantum cryptographic KAT, OpenSSL 3.5+/4.x cross-implementation interoperability,
 * bounded heap telemetry, and haus-pq-v1 pairing security tests (Phase 78 A16).
 */

#include "haus/api/router.h"
#include "haus/crypto/pairing.h"
#include "haus/crypto/pq.h"
#include "haus/crypto/pq_codec.hpp"
#include "haus/crypto/sha256.h"
#include "haus/runtime/hub.h"

#include <cassert>
#include <cstdio>
#include <cstring>
#include <openssl/evp.h>
#include <openssl/x509.h>
#include <span>
#include <string>
#include <string_view>
#include <vector>

extern "C" {
void *haus_pq_alloc(size_t bytes);
void haus_pq_free(void *ptr, size_t bytes);
}

namespace {

using namespace haus::pq_codec;

// Cross-check vendored PQCA ML-KEM-768 directly against OpenSSL EVP_PKEY ML-KEM-768.
void testMlkemOpenSslInterop() {
    haus_pq_mem_stats_reset();
    std::uint8_t coins[HAUS_PQ_MLKEM768_COINS_BYTES]{};
    for (std::size_t i = 0; i < sizeof coins; ++i) coins[i] = static_cast<std::uint8_t>(i * 7U + 3U);

    std::uint8_t pk[HAUS_PQ_MLKEM768_PK_BYTES]{}, sk[HAUS_PQ_MLKEM768_SK_BYTES]{};
    assert(haus_pq_mlkem768_keypair_derand(pk, sk, coins));

    // Deterministic KAT check: same coins produce identical pk/sk.
    std::uint8_t pk2[HAUS_PQ_MLKEM768_PK_BYTES]{}, sk2[HAUS_PQ_MLKEM768_SK_BYTES]{};
    assert(haus_pq_mlkem768_keypair_derand(pk2, sk2, coins));
    assert(std::memcmp(pk, pk2, sizeof pk) == 0);
    assert(std::memcmp(sk, sk2, sizeof sk) == 0);

    // Import PQCA pk into OpenSSL via SPKI DER, encapsulate with OpenSSL, decapsulate with PQCA!
    std::vector<std::uint8_t> spki(sizeof kSpkiMlkem768 + sizeof pk);
    std::memcpy(spki.data(), kSpkiMlkem768, sizeof kSpkiMlkem768);
    std::memcpy(spki.data() + sizeof kSpkiMlkem768, pk, sizeof pk);
    const unsigned char *p = spki.data();
    EVP_PKEY *osslPk = d2i_PUBKEY(nullptr, &p, static_cast<long>(spki.size()));
    assert(osslPk != nullptr);

    EVP_PKEY_CTX *encCtx = EVP_PKEY_CTX_new_from_pkey(nullptr, osslPk, nullptr);
    assert(encCtx != nullptr && EVP_PKEY_encapsulate_init(encCtx, nullptr) == 1);
    std::uint8_t ct[HAUS_PQ_MLKEM768_CT_BYTES]{}, ssOssl[HAUS_PQ_MLKEM768_SS_BYTES]{};
    std::size_t ctLen = sizeof ct, ssLen = sizeof ssOssl;
    assert(EVP_PKEY_encapsulate(encCtx, ct, &ctLen, ssOssl, &ssLen) == 1);
    assert(ctLen == sizeof ct && ssLen == sizeof ssOssl);
    EVP_PKEY_CTX_free(encCtx);
    EVP_PKEY_free(osslPk);

    std::uint8_t ssPqca[HAUS_PQ_MLKEM768_SS_BYTES]{};
    assert(haus_pq_mlkem768_decaps(ssPqca, ct, sk));
    assert(std::memcmp(ssOssl, ssPqca, sizeof ssOssl) == 0);

    // Corrupted ciphertext must produce implicit rejection (different shared secret, never crash).
    ct[0] ^= 0x55U;
    std::uint8_t ssBad[HAUS_PQ_MLKEM768_SS_BYTES]{};
    assert(haus_pq_mlkem768_decaps(ssBad, ct, sk));
    assert(std::memcmp(ssOssl, ssBad, sizeof ssOssl) != 0);

    // Reverse direction: OpenSSL keygen -> PQCA encaps -> OpenSSL decaps!
    EVP_PKEY *osslKp = EVP_PKEY_Q_keygen(nullptr, nullptr, "ML-KEM-768");
    assert(osslKp != nullptr);
    unsigned char *der = nullptr;
    const int derLen = i2d_PUBKEY(osslKp, &der);
    assert(derLen == static_cast<int>(sizeof kSpkiMlkem768 + HAUS_PQ_MLKEM768_PK_BYTES));
    assert(std::memcmp(der, kSpkiMlkem768, sizeof kSpkiMlkem768) == 0);

    std::uint8_t ct2[HAUS_PQ_MLKEM768_CT_BYTES]{}, ssPqca2[HAUS_PQ_MLKEM768_SS_BYTES]{};
    assert(haus_pq_mlkem768_encaps(ct2, ssPqca2, der + sizeof kSpkiMlkem768));
    OPENSSL_free(der);

    EVP_PKEY_CTX *decCtx = EVP_PKEY_CTX_new_from_pkey(nullptr, osslKp, nullptr);
    assert(decCtx != nullptr && EVP_PKEY_decapsulate_init(decCtx, nullptr) == 1);
    std::uint8_t ssOssl2[HAUS_PQ_MLKEM768_SS_BYTES]{};
    std::size_t ssLen2 = sizeof ssOssl2;
    assert(EVP_PKEY_decapsulate(decCtx, ssOssl2, &ssLen2, ct2, sizeof ct2) == 1);
    assert(ssLen2 == sizeof ssOssl2 && std::memcmp(ssPqca2, ssOssl2, sizeof ssOssl2) == 0);
    EVP_PKEY_CTX_free(decCtx);
    EVP_PKEY_free(osslKp);

    haus_pq_mem_stats_t st{};
    haus_pq_mem_stats_get(&st);
    assert(st.active_bytes == 0U && st.alloc_failures == 0U);
    std::printf("pq ml-kem-768 interop PASS (peak_heap=%zu B, allocs=%zu)\n", st.peak_bytes, st.alloc_count);
}

// Cross-check vendored PQCA ML-DSA-65 (REDUCE_RAM) directly against OpenSSL EVP_PKEY ML-DSA-65.
void testMldsaOpenSslInterop() {
    haus_pq_mem_stats_reset();
    std::uint8_t seed[HAUS_PQ_MLDSA65_SEED_BYTES]{};
    for (std::size_t i = 0; i < sizeof seed; ++i) seed[i] = static_cast<std::uint8_t>(i * 11U + 5U);

    std::uint8_t pk[HAUS_PQ_MLDSA65_PK_BYTES]{}, sk[HAUS_PQ_MLDSA65_SK_BYTES]{};
    assert(haus_pq_mldsa65_keypair_derand(pk, sk, seed));

    // Deterministic KAT check: identical seed produces identical pk/sk.
    std::uint8_t pk2[HAUS_PQ_MLDSA65_PK_BYTES]{}, sk2[HAUS_PQ_MLDSA65_SK_BYTES]{};
    assert(haus_pq_mldsa65_keypair_derand(pk2, sk2, seed));
    assert(std::memcmp(pk, pk2, sizeof pk) == 0);
    assert(std::memcmp(sk, sk2, sizeof sk) == 0);

    static constexpr char kMsg[] = "HUB-CONFIRM:haus-pq-v1-interop-test";
    std::uint8_t sig[HAUS_PQ_MLDSA65_SIG_BYTES]{};
    assert(haus_pq_mldsa65_sign(sig, reinterpret_cast<const std::uint8_t *>(kMsg), sizeof(kMsg) - 1U, sk));
    assert(haus_pq_mldsa65_verify(sig, reinterpret_cast<const std::uint8_t *>(kMsg), sizeof(kMsg) - 1U, pk));

    // Verify PQCA signature with OpenSSL EVP_DigestVerify!
    std::vector<std::uint8_t> spki(sizeof kSpkiMldsa65 + sizeof pk);
    std::memcpy(spki.data(), kSpkiMldsa65, sizeof kSpkiMldsa65);
    std::memcpy(spki.data() + sizeof kSpkiMldsa65, pk, sizeof pk);
    const unsigned char *p = spki.data();
    EVP_PKEY *osslPk = d2i_PUBKEY(nullptr, &p, static_cast<long>(spki.size()));
    assert(osslPk != nullptr);

    EVP_MD_CTX *vctx = EVP_MD_CTX_new();
    assert(vctx != nullptr && EVP_DigestVerifyInit(vctx, nullptr, nullptr, nullptr, osslPk) == 1);
    assert(EVP_DigestVerify(vctx, sig, sizeof sig, reinterpret_cast<const unsigned char *>(kMsg), sizeof(kMsg) - 1U) ==
           1);
    EVP_MD_CTX_free(vctx);
    EVP_PKEY_free(osslPk);

    // Reverse direction: OpenSSL sign -> PQCA verify!
    EVP_PKEY *osslKp = EVP_PKEY_Q_keygen(nullptr, nullptr, "ML-DSA-65");
    assert(osslKp != nullptr);
    unsigned char *der = nullptr;
    const int derLen = i2d_PUBKEY(osslKp, &der);
    assert(derLen == static_cast<int>(sizeof kSpkiMldsa65 + HAUS_PQ_MLDSA65_PK_BYTES));
    assert(std::memcmp(der, kSpkiMldsa65, sizeof kSpkiMldsa65) == 0);

    std::uint8_t osslSig[HAUS_PQ_MLDSA65_SIG_BYTES]{};
    std::size_t osslSigLen = sizeof osslSig;
    EVP_MD_CTX *sctx = EVP_MD_CTX_new();
    assert(sctx != nullptr && EVP_DigestSignInit(sctx, nullptr, nullptr, nullptr, osslKp) == 1);
    assert(EVP_DigestSign(sctx, osslSig, &osslSigLen, reinterpret_cast<const unsigned char *>(kMsg),
                          sizeof(kMsg) - 1U) == 1);
    assert(osslSigLen == sizeof osslSig);
    EVP_MD_CTX_free(sctx);

    assert(haus_pq_mldsa65_verify(osslSig, reinterpret_cast<const std::uint8_t *>(kMsg), sizeof(kMsg) - 1U,
                                  der + sizeof kSpkiMldsa65));
    // Tampered signature must fail verification.
    osslSig[42] ^= 0x01U;
    assert(!haus_pq_mldsa65_verify(osslSig, reinterpret_cast<const std::uint8_t *>(kMsg), sizeof(kMsg) - 1U,
                                   der + sizeof kSpkiMldsa65));
    OPENSSL_free(der);
    EVP_PKEY_free(osslKp);

    haus_pq_mem_stats_t st{};
    haus_pq_mem_stats_get(&st);
    assert(st.active_bytes == 0U && st.alloc_failures == 0U);
    std::printf("pq ml-dsa-65 interop PASS (peak_heap=%zu B, allocs=%zu)\n", st.peak_bytes, st.alloc_count);
}

std::string jsonEscape(std::string_view s) {
    std::string out;
    out.reserve(s.size() + 32U);
    for (char c : s) {
        if (c == '\\') out += "\\\\";
        else if (c == '"') out += "\\\"";
        else if (c == '\n') out += "\\n";
        else out.push_back(c);
    }
    return out;
}

std::string buildClientResponseJson(const std::string &offerBody, std::string_view suiteOverride,
                                    std::string_view setupPop, bool flipEdSig, bool flipDsaSig,
                                    std::uint8_t outSessionKey[32], std::uint8_t outTranscript[32]) {
    char hubId[64]{}, homeId[64]{}, hubNonceHex[68]{}, hubXPem[256]{}, hubKemPem[2048]{};
    std::size_t n1 = 0, n2 = 0, n3 = 0, n4 = 0, n5 = 0;
    bool f1 = false, f2 = false, f3 = false, f4 = false, f5 = false;
    assert(scanJsonString(offerBody, "hubId", hubId, sizeof hubId, n1, f1) && f1);
    assert(scanJsonString(offerBody, "homeId", homeId, sizeof homeId, n2, f2) && f2);
    assert(scanJsonString(offerBody, "hubNonceHex", hubNonceHex, sizeof hubNonceHex, n3, f3) && f3);
    assert(scanJsonString(offerBody, "x25519PublicPem", hubXPem, sizeof hubXPem, n4, f4) && f4);
    assert(scanJsonString(offerBody, "mlkemPublicPem", hubKemPem, sizeof hubKemPem, n5, f5) && f5);

    std::uint8_t hubXPub[32]{}, hubKemPk[HAUS_PQ_MLKEM768_PK_BYTES]{};
    assert(decodeSpkiPem(std::string_view(hubXPem, n4), kSpkiX25519, hubXPub));
    assert(decodeSpkiPem(std::string_view(hubKemPem, n5), kSpkiMlkem768, hubKemPk));

    std::uint8_t cxPriv[32]{}, cxPub[32]{}, cEdSeed[32]{}, cEdPub[32]{};
    std::uint8_t cDsaSeed[32]{}, cDsaPk[HAUS_PQ_MLDSA65_PK_BYTES]{}, cDsaSk[HAUS_PQ_MLDSA65_SK_BYTES]{};
    std::uint8_t ct[HAUS_PQ_MLKEM768_CT_BYTES]{}, xShared[32]{}, kemShared[32]{}, cNonce[32]{};
    assert(haus_hap_x25519_keygen(cxPriv, cxPub));
    assert(haus_hap_x25519_shared(cxPriv, hubXPub, xShared));
    assert(haus_hap_ed25519_keygen(cEdSeed, cEdPub));
    assert(haus_hap_random(cDsaSeed, sizeof cDsaSeed) && haus_hap_random(cNonce, sizeof cNonce));
    assert(haus_pq_mldsa65_keypair_derand(cDsaPk, cDsaSk, cDsaSeed));
    assert(haus_pq_mlkem768_encaps(ct, kemShared, hubKemPk));

    char cxPem[256]{}, cEdPem[256]{}, cDsaPem[3000]{}, ctB64[1600]{}, cNonceHex[65]{};
    std::size_t cxLen = 0, cEdLen = 0, cDsaLen = 0, ctLen = 0;
    assert(encodeSpkiPem(kSpkiX25519, cxPub, cxPem, sizeof cxPem, cxLen));
    assert(encodeSpkiPem(kSpkiEd25519, cEdPub, cEdPem, sizeof cEdPem, cEdLen));
    assert(encodeSpkiPem(kSpkiMldsa65, cDsaPk, cDsaPem, sizeof cDsaPem, cDsaLen));
    assert(b64Encode(ct, ctB64, sizeof ctB64, ctLen, false));
    bytesToHex(cNonce, cNonceHex);

    haus_sha256_ctx_t sha{};
    haus_sha256_init(&sha);
    hashField(sha, "HAUS-PQ-PAIRING-TRANSCRIPT-V1");
    hashField(sha, suiteOverride);
    hashField(sha, std::string_view(hubId, n1));
    hashField(sha, std::string_view(homeId, n2));
    hashField(sha, "client-pq-test");
    hashField(sha, std::string_view(hubNonceHex, n3));
    hashField(sha, cNonceHex);
    hashField(sha, std::string_view(hubXPem, n4));
    hashField(sha, std::string_view(cxPem, cxLen));
    hashField(sha, std::string_view(hubKemPem, n5));
    hashField(sha, std::string_view(ctB64, ctLen));
    haus_sha256_final(&sha, outTranscript);

    std::uint8_t ikm[64]{};
    std::memcpy(ikm, xShared, 32U);
    std::memcpy(ikm + 32U, kemShared, 32U);
    haus_hkdf_sha256(outTranscript, 32U, ikm, sizeof ikm, reinterpret_cast<const std::uint8_t *>(kSuiteId.data()),
                     kSuiteId.size(), outSessionKey, 32U);

    std::uint8_t edSig[64]{}, dsaSig[HAUS_PQ_MLDSA65_SIG_BYTES]{};
    assert(haus_hap_ed25519_sign(cEdSeed, outTranscript, 32U, edSig));
    assert(haus_pq_mldsa65_sign(dsaSig, outTranscript, 32U, cDsaSk));
    if (flipEdSig) edSig[0] ^= 0x01U;
    if (flipDsaSig) dsaSig[0] ^= 0x01U;

    char edSigB64[128]{}, dsaSigB64[4600]{};
    std::size_t edSigLen = 0, dsaSigLen = 0;
    assert(b64Encode(edSig, edSigB64, sizeof edSigB64, edSigLen, false));
    assert(b64Encode(dsaSig, dsaSigB64, sizeof dsaSigB64, dsaSigLen, false));

    std::string j = "{";
    j += "\"suite\":\"" + std::string(suiteOverride) + "\"";
    j += ",\"clientId\":\"client-pq-test\"";
    j += ",\"clientNonceHex\":\"" + std::string(cNonceHex) + "\"";
    j += ",\"x25519PublicPem\":\"" + jsonEscape(std::string_view(cxPem, cxLen)) + "\"";
    j += ",\"mlkemCiphertextB64\":\"" + std::string(ctB64, ctLen) + "\"";
    j += ",\"clientEd25519PublicPem\":\"" + jsonEscape(std::string_view(cEdPem, cEdLen)) + "\"";
    j += ",\"clientMldsaPublicPem\":\"" + jsonEscape(std::string_view(cDsaPem, cDsaLen)) + "\"";
    j += ",\"ed25519SignatureB64\":\"" + std::string(edSigB64, edSigLen) + "\"";
    j += ",\"mldsaSignatureB64\":\"" + std::string(dsaSigB64, dsaSigLen) + "\"";
    if (!setupPop.empty()) j += ",\"setupPop\":\"" + std::string(setupPop) + "\"";
    j += "}";
    return j;
}

void testPqPairingProtocolAndAttacks() {
    auto *hub = new haus_hub_t{};
    haus_hub_config_t cfg{};
    cfg.trust_domain = HAUS_DOMAIN_PROD;
    assert(haus_hub_boot(hub, &cfg, 1000ULL));

    auto call = [&](const char *method, const char *path, const std::string &body, std::uint64_t now) {
        auto *res = new haus_api_response_t{};
        haus_api_request_t req{};
        req.method = method;
        req.path = path;
        req.body = body.empty() ? nullptr : body.c_str();
        req.body_len = body.size();
        haus_api_handle(hub, &req, res, now);
        return res;
    };

    // 1. Offer generation.
    auto *offerRes = call("POST", "/api/auth/pq/offer", "", 1000ULL);
    assert(offerRes->status == 200U);
    const std::string offerBody(offerRes->body, offerRes->body_len);
    delete offerRes;

    std::uint8_t sKey[32]{}, tr[32]{};
    // 2. Downgrade attack rejected.
    const std::string downgradeBody =
        buildClientResponseJson(offerBody, "classical-x25519-only", hub->auth.identity.setup_pop, false, false, sKey, tr);
    auto *rDown = call("POST", "/api/auth/pq/complete", downgradeBody, 1100ULL);
    assert(rDown->status == 400U && std::strstr(rDown->body, "pq_downgrade_rejected") != nullptr);
    delete rDown;

    // 3. Missing authorization rejected before PQ crypto.
    const std::string noAuthBody = buildClientResponseJson(offerBody, kSuiteId, "", false, false, sKey, tr);
    auto *rNoAuth = call("POST", "/api/auth/pq/complete", noAuthBody, 1200ULL);
    assert(rNoAuth->status == 401U && std::strstr(rNoAuth->body, "pq_authorization_required") != nullptr);
    delete rNoAuth;

    // 4. Forged ML-DSA-65 signature rejected (even when Ed25519 is valid!).
    const std::string badDsaBody =
        buildClientResponseJson(offerBody, kSuiteId, hub->auth.identity.setup_pop, false, true, sKey, tr);
    auto *rBadDsa = call("POST", "/api/auth/pq/complete", badDsaBody, 1300ULL);
    assert(rBadDsa->status == 401U && std::strstr(rBadDsa->body, "pq_client_authentication_failed") != nullptr);
    delete rBadDsa;

    // 5. Forged Ed25519 signature rejected (even when ML-DSA-65 is valid!).
    const std::string badEdBody =
        buildClientResponseJson(offerBody, kSuiteId, hub->auth.identity.setup_pop, true, false, sKey, tr);
    auto *rBadEd = call("POST", "/api/auth/pq/complete", badEdBody, 1400ULL);
    assert(rBadEd->status == 401U && std::strstr(rBadEd->body, "pq_client_authentication_failed") != nullptr);
    delete rBadEd;

    // 6. Expiry rejected.
    const std::string validBody =
        buildClientResponseJson(offerBody, kSuiteId, hub->auth.identity.setup_pop, false, false, sKey, tr);
    auto *rExp = call("POST", "/api/auth/pq/complete", validBody, 1000ULL + 120001ULL);
    assert(rExp->status == 409U && std::strstr(rExp->body, "pq_pairing_expired") != nullptr);
    delete rExp;

    // 7. Full valid hybrid PQ pairing succeeds and verifies BOTH hub signatures + sessionKeyProof!
    auto *offer2Res = call("POST", "/api/auth/pq/offer", "", 2000ULL);
    assert(offer2Res->status == 200U);
    const std::string offer2Body(offer2Res->body, offer2Res->body_len);
    delete offer2Res;

    const std::string goodBody =
        buildClientResponseJson(offer2Body, kSuiteId, hub->auth.identity.setup_pop, false, false, sKey, tr);
    auto *rOk = call("POST", "/api/auth/pq/complete", goodBody, 2500ULL);
    assert(rOk->status == 200U);
    const std::string okBody(rOk->body, rOk->body_len);
    delete rOk;

    char sid[64]{}, proofHex[68]{}, hubEdSigB64[128]{}, hubDsaSigB64[4600]{};
    char hubEdPem[256]{}, hubDsaPem[3000]{};
    std::size_t nSid = 0, nProof = 0, nHEd = 0, nHDsa = 0, nPEd = 0, nPDsa = 0, dLen = 0;
    bool b1 = false, b2 = false, b3 = false, b4 = false, b5 = false, b6 = false;
    assert(scanJsonString(okBody, "sessionId", sid, sizeof sid, nSid, b1) && b1);
    assert(scanJsonString(okBody, "sessionKeyProofHex", proofHex, sizeof proofHex, nProof, b2) && b2);
    assert(scanJsonString(okBody, "hubEd25519SigB64", hubEdSigB64, sizeof hubEdSigB64, nHEd, b3) && b3);
    assert(scanJsonString(okBody, "hubMldsaSigB64", hubDsaSigB64, sizeof hubDsaSigB64, nHDsa, b4) && b4);
    assert(scanJsonString(offer2Body, "hubEd25519PublicPem", hubEdPem, sizeof hubEdPem, nPEd, b5) && b5);
    assert(scanJsonString(offer2Body, "hubMldsaPublicPem", hubDsaPem, sizeof hubDsaPem, nPDsa, b6) && b6);

    // Verify Hub's dual Ed25519 + ML-DSA-65 confirmation signatures!
    std::uint8_t hubEdPub[32]{}, hubDsaPk[HAUS_PQ_MLDSA65_PK_BYTES]{};
    std::uint8_t hubEdSig[64]{}, hubDsaSig[HAUS_PQ_MLDSA65_SIG_BYTES]{};
    assert(decodeSpkiPem(std::string_view(hubEdPem, nPEd), kSpkiEd25519, hubEdPub));
    assert(decodeSpkiPem(std::string_view(hubDsaPem, nPDsa), kSpkiMldsa65, hubDsaPk));
    assert(b64Decode(std::string_view(hubEdSigB64, nHEd), hubEdSig, sizeof hubEdSig, dLen, false) && dLen == 64U);
    assert(b64Decode(std::string_view(hubDsaSigB64, nHDsa), hubDsaSig, sizeof hubDsaSig, dLen, false) &&
           dLen == HAUS_PQ_MLDSA65_SIG_BYTES);
    std::uint8_t confirmMsg[12U + 32U]{};
    std::memcpy(confirmMsg, "HUB-CONFIRM:", 12U);
    std::memcpy(confirmMsg + 12U, tr, 32U);
    assert(haus_hap_ed25519_verify(hubEdPub, confirmMsg, sizeof confirmMsg, hubEdSig));
    assert(haus_pq_mldsa65_verify(hubDsaSig, confirmMsg, sizeof confirmMsg, hubDsaPk));

    // Verify exact sessionKeyProofHex!
    std::uint8_t expectedProof[32]{};
    haus_hmac_sha256_ctx_t hctx{};
    haus_hmac_sha256_init(&hctx, sKey, sizeof sKey);
    static constexpr char kBind[] = "HAUS-PQ-SESSION-BIND:";
    haus_hmac_sha256_update(&hctx, reinterpret_cast<const std::uint8_t *>(kBind), sizeof(kBind) - 1U);
    haus_hmac_sha256_update(&hctx, reinterpret_cast<const std::uint8_t *>(sid), nSid);
    haus_hmac_sha256_update(&hctx, tr, 32U);
    haus_hmac_sha256_final(&hctx, expectedProof);
    char expectedHex[65]{};
    bytesToHex(expectedProof, expectedHex);
    assert(std::string_view(proofHex, nProof) == expectedHex);

    // 8. Replay of the completed response is immediately rejected!
    auto *rReplay = call("POST", "/api/auth/pq/complete", goodBody, 2600ULL);
    assert(rReplay->status == 409U && std::strstr(rReplay->body, "pq_pairing_replay") != nullptr);
    delete rReplay;

    // 9. Hardening checks from independent review: strict Base64/PEM/hex/\u0000, 32-byte alignment.
    std::uint8_t decTmp[16]{};
    std::size_t decTmpLen = 0U;
    assert(!b64Decode("QQ==AAAA", decTmp, sizeof decTmp, decTmpLen, false)); // trailing after padding
    assert(!b64Decode("QR==", decTmp, sizeof decTmp, decTmpLen, false));     // non-zero pad bits
    assert(!isHex64("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")); // uppercase hex
    char nulOut[16]{};
    std::size_t nulLen = 0U;
    bool nulFound = false;
    assert(!scanJsonString("{\"a\":\"x\\u0000y\"}", "a", nulOut, sizeof nulOut, nulLen, nulFound));
    void *alignedPtr = haus_pq_alloc(128U);
    assert(alignedPtr != nullptr && (reinterpret_cast<std::uintptr_t>(alignedPtr) % 32U) == 0U);
    haus_pq_free(alignedPtr, 128U);

    haus_hub_shutdown(hub);
    delete hub;
    haus_pq_mem_stats_t st{};
    haus_pq_mem_stats_get(&st);
    assert(st.active_bytes == 0U && st.alloc_failures == 0U);
    std::printf("pq protocol + attacks PASS (peak_heap=%zu B)\n", st.peak_bytes);
}

} // namespace

int main() {
    testMlkemOpenSslInterop();
    testMldsaOpenSslInterop();
    testPqPairingProtocolAndAttacks();
    return 0;
}
