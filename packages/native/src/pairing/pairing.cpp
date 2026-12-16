/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of HomeKit pairing cryptography (haus/crypto/pairing.h) over the platform interfaces. */

#include "haus/crypto/pairing.h"

#include <cstring>

#include "haus/crypto/ed25519.hpp"
#include "haus/crypto/secure.hpp"
#include "haus/crypto/srp.hpp"
#include "haus/platform/crypto.h"
#include "haus/platform/entropy.h"

namespace {

using haus::ed25519::Encoding;

static_assert(sizeof(haus_hap_srp_client_t) == haus::srp::kBytes + 3U * haus::srp::kHash);
static_assert(sizeof(haus_hap_srp_server_t) ==
              haus::srp::kSalt + 2U * haus::srp::kBytes + haus::srp::kSecret + 2U * haus::srp::kHash);
static_assert(HAUS_HAP_SRP_BYTES == haus::srp::kBytes && HAUS_HAP_SHA512_BYTES == haus::srp::kHash);

// The encoding rules, at the edges of each range.
constexpr Encoding with(Encoding e, std::size_t i, std::uint8_t b) {
    e[i] = b;
    return e;
}
constexpr Encoding kOne = {0x01};
constexpr Encoding kPminus1 = haus::ed25519::kSmallOrder[4];
constexpr Encoding kTwo = {0x02};
static_assert(haus::ed25519::canonicalScalar(with(haus::ed25519::kL, 0U, 0xec)));  // L − 1
static_assert(!haus::ed25519::canonicalScalar(haus::ed25519::kL));                  // L
static_assert(!haus::ed25519::canonicalScalar(with(haus::ed25519::kL, 0U, 0xee)));  // L + 1
static_assert(haus::ed25519::canonicalPoint(kPminus1));                             // y = p − 1
static_assert(!haus::ed25519::canonicalPoint(haus::ed25519::kP));                   // y = p
static_assert(!haus::ed25519::canonicalPoint(with(haus::ed25519::kP, 31U, 0xff)));  // p with the sign bit
static_assert(haus::ed25519::canonicalPoint(with(kPminus1, 31U, 0xff)));            // p − 1 with the sign bit
static_assert(haus::ed25519::smallOrder(kOne) && haus::ed25519::smallOrder(with(kOne, 31U, 0x80)));
static_assert(!haus::ed25519::smallOrder(kTwo) && haus::ed25519::acceptableKey(kTwo));
static_assert(!haus::ed25519::acceptableKey(kPminus1) && !haus::ed25519::acceptableKey(haus::ed25519::kSmallOrder[2]));

template <std::size_t N> std::span<const std::uint8_t, N> fixed(const std::uint8_t *p) {
    return std::span<const std::uint8_t, N>{p, N};
}

template <class T> bool load(T &out, const std::uint8_t *in) {
    std::memcpy(out.data(), in, out.size());
    return true;
}

} // namespace

extern "C" bool haus_hap_random(uint8_t *out, size_t len) {
    return out != nullptr && len > 0U && haus_platform_entropy(out, len);
}

extern "C" bool haus_hap_sha512(const uint8_t *data, size_t len, uint8_t out[HAUS_HAP_SHA512_BYTES]) {
    const haus_platform_part_t part{data, len};
    return haus_platform_sha512(&part, 1U, out);
}

extern "C" bool haus_hap_hkdf_sha512(const uint8_t *salt, size_t salt_len, const uint8_t *ikm, size_t ikm_len,
                                     const uint8_t *info, size_t info_len, uint8_t *okm, size_t okm_len) {
    return haus_platform_hkdf_sha512(salt, salt != nullptr ? salt_len : 0U, ikm, ikm_len, info, info_len, okm,
                                     okm_len);
}

extern "C" bool haus_hap_aead_encrypt(const uint8_t key[32], const uint8_t nonce12[12], const uint8_t *aad,
                                      size_t aad_len, const uint8_t *pt, size_t pt_len, uint8_t *ct, uint8_t tag[16]) {
    return haus_platform_aead_seal(key, nonce12, aad, aad_len, pt, pt_len, ct, tag);
}

extern "C" bool haus_hap_aead_decrypt(const uint8_t key[32], const uint8_t nonce12[12], const uint8_t *aad,
                                      size_t aad_len, const uint8_t *ct, size_t ct_len, const uint8_t tag[16],
                                      uint8_t *pt) {
    return haus_platform_aead_open(key, nonce12, aad, aad_len, ct, ct_len, tag, pt);
}

extern "C" bool haus_hap_x25519_keygen(uint8_t sk[32], uint8_t pk[32]) {
    if (sk == nullptr || pk == nullptr) return false;
    if (haus_platform_entropy(sk, 32U) && haus_platform_x25519_public(pk, sk)) return true;
    haus::crypto::zeroize(std::span<std::uint8_t>{sk, 32U});
    return false;
}

extern "C" bool haus_hap_x25519_shared(const uint8_t sk[32], const uint8_t peer_pk[32], uint8_t shared[32]) {
    return haus_platform_x25519(shared, sk, peer_pk);
}

extern "C" bool haus_hap_ed25519_keygen(uint8_t seed[32], uint8_t pk[32]) {
    if (seed == nullptr || pk == nullptr) return false;
    if (haus_platform_entropy(seed, 32U) && haus_platform_ed25519_public(pk, seed)) return true;
    haus::crypto::zeroize(std::span<std::uint8_t>{seed, 32U});
    return false;
}

extern "C" bool haus_hap_ed25519_sign(const uint8_t seed[32], const uint8_t *msg, size_t msg_len, uint8_t sig[64]) {
    return haus_platform_ed25519_sign(sig, seed, msg, msg_len);
}

extern "C" bool haus_hap_ed25519_verify(const uint8_t pk[32], const uint8_t *msg, size_t msg_len,
                                        const uint8_t sig[64]) {
    if (pk == nullptr || sig == nullptr) return false;
    return haus::ed25519::acceptable(fixed<32>(pk), fixed<64>(sig)) &&
           haus_platform_ed25519_verify(sig, pk, msg, msg_len);
}

extern "C" bool haus_hap_srp_client_step(const char *pin, const uint8_t salt[16],
                                         const uint8_t server_pub[HAUS_HAP_SRP_BYTES], haus_hap_srp_client_t *out) {
    if (out == nullptr) return false;
    std::memset(out, 0, sizeof(*out));
    if (pin == nullptr || salt == nullptr || server_pub == nullptr) return false;
    haus::srp::Salt s{};
    haus::srp::Number b{};
    haus::srp::Secret a{};
    haus::srp::Client c{};
    const bool ok = load(s, salt) && load(b, server_pub) && haus_platform_entropy(a.data(), a.size()) &&
                    haus::srp::client(pin, s, b, a, c);
    haus::crypto::zeroize(a);
    if (ok) {
        std::memcpy(out->client_pub, c.pub.data(), sizeof(out->client_pub));
        std::memcpy(out->session_key, c.key.data(), sizeof(out->session_key));
        std::memcpy(out->client_proof, c.proof.data(), sizeof(out->client_proof));
        std::memcpy(out->expected_server_proof, c.serverProof.data(), sizeof(out->expected_server_proof));
    }
    haus::crypto::zeroize(c);
    return ok;
}

extern "C" bool haus_hap_srp_server_start(const char *pin, haus_hap_srp_server_t *srv) {
    if (srv == nullptr) return false;
    std::memset(srv, 0, sizeof(*srv));
    if (pin == nullptr) return false;
    haus::srp::Salt salt{};
    haus::srp::Secret b{};
    haus::srp::Server s{};
    const bool ok = haus_platform_entropy(salt.data(), salt.size()) && haus_platform_entropy(b.data(), b.size()) &&
                    haus::srp::serverStart(pin, salt, b, s);
    haus::crypto::zeroize(b);
    if (ok) {
        std::memcpy(srv->salt, s.salt.data(), sizeof(srv->salt));
        std::memcpy(srv->verifier, s.verifier.data(), sizeof(srv->verifier));
        std::memcpy(srv->server_priv, s.priv.data(), sizeof(srv->server_priv));
        std::memcpy(srv->server_pub, s.pub.data(), sizeof(srv->server_pub));
    }
    haus::crypto::zeroize(s);
    return ok;
}

extern "C" bool haus_hap_srp_server_verify(haus_hap_srp_server_t *srv, const uint8_t client_pub[HAUS_HAP_SRP_BYTES],
                                           const uint8_t client_proof[HAUS_HAP_SHA512_BYTES]) {
    if (srv == nullptr) return false;
    haus::srp::Server s{};
    haus::srp::Number a{};
    haus::srp::Hash m1{};
    bool ok = client_pub != nullptr && client_proof != nullptr && load(s.salt, srv->salt) &&
              load(s.verifier, srv->verifier) && load(s.priv, srv->server_priv) && load(s.pub, srv->server_pub) &&
              load(a, client_pub) && load(m1, client_proof);
    ok = ok && haus::srp::serverVerify(s, a, m1);
    // A refused proof clears the key and proof the struct may still hold.
    std::memcpy(srv->session_key, s.key.data(), sizeof(srv->session_key));
    std::memcpy(srv->server_proof, s.proof.data(), sizeof(srv->server_proof));
    haus::crypto::zeroize(s);
    return ok;
}
