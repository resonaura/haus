/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * SRP-6a: known answers from fast-srp-hap 2.0.4 (HAP-NodeJS's implementation, an independent one;
 * A, B and v as SHA-512 digests), then the core against the retired host backend in both roles,
 * with wrong codes, forged proofs and out-of-range public values.
 */

#pragma once

#include "ref.hpp"

#include "haus/crypto/srp.hpp"

#include <array>
#include <cstring>

namespace pairingtest {

struct SrpKat {
    const char *pin, *salt, *a, *b, *digestA, *digestB, *digestV, *key, *m1, *m2;
};

inline const std::array<SrpKat, 3> kSrpKats{{
    {"031-45-154", "0102030405060708090a0b0c0d0e0f10", "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
     "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2",
     "2aa986cf5504e6660a1b586be14e31ee0bb0fcfa38f5bea2dfd99146c2b55afee167501ab7dd87f6fce0ee51c9c9015ebbd511395b3bae45ebac4c9d0ce50d08",
     "98d81fe0f302871907aa32f22dd124e86c420fac7a6a9b752c58ee0e0b86c7b2acb55c9fcfdf0a1783618c60d8e2801ea3a88b3f74efbd4029f645860b3a6565",
     "072d4a7125b8e8f73fb191d6d7f105eeeab91c3639711f9e3480c86240ad3f234a98cadf875ff73aca9aefbe72ff5a06bae065371a4043f09816c66d785bfe94",
     "f7b81fb42713df1fadd7a8781fd0561cd1f2180708ba9a53f0241cc4d087e45a722b8bee0af8c544ed87a98fb125d4fd0e0b61ef74a5636c044341942e40b0bb",
     "5df6c7b6d6d68ada38aba5ad8f61578f3afaff93e121206c95c93b9d61091370cb2814e2a8f16c8031d4ea9a71f54d32fe3f4d7389ee07fb8dcab861b14d1155",
     "e6932581570b44c5f60221c0504db399fed6da1d5b455f1f883c569f358bfa49486305c0ff12f58f0f4ea5ede86d42c2876c3c350d54c2fa3dfea8a420e12702"},
    {"123-45-678", "f0e1d2c3b4a5968778695a4b3c2d1e0f", "0000000000000000000000000000000000000000000000000000000000000007",
     "7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
     "baf3912b07522be96152a08a1e6725ff0463e2260624a8fa40ac4fdf707305ceab3e97b1f88b990c57628a69866bec828f491147df51e804f78638f118aa2190",
     "76c1d05ee73eb7a9d97f9e3114ef38d753c5a8282500145e5686cefcaf02c4e06792f999c973d2f9189e0fbc7705530b075f608c463f56942f14e7ed37671a22",
     "c455f28c050d341046a2ba84fba39228fd30925f1c0ce8a210dbc6af5c8052c1102aad11f0ff0159f02dca71b389e346861bdc1b1c575fdcb297cf7ff799de2f",
     "d282e6cbbb73a345c62530eac2d0e79f2399bd9ce30695eae20ffee7a59af3c00bed85d38385f51c8be7b0d0127e46812fb250e1fb815f6b62aefd8adae705dd",
     "a2b0486be4a2875428a5251b317b61145c40d3511a02989d1728aec2b44d3bf2420352f3be0a39f8f962aedaf968fef21367026ad17f11186b67f4ee154f1e87",
     "46e80248d7837cbfc9bac6b4f4dcc88e213b9fce8b7a1faae50ad9b118effb92f91345a3b77a5b4e1ae127e47577bb8cca262d53170bcb684f67a0e4fdc3baec"},
    {"", "00000000000000000000000000000000", "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
     "0100000000000000000000000000000000000000000000000000000000000000",
     "614bb7d13567d6c7411a69e3011491d9b55e1ad4494860c99bb4d119b7fef590f8883c964b13f28ad9725c5d9b82a78380d63b5b69d08673cfe0403a60e79274",
     "50fca686c8407f68e6dc8fc669258684fd64e8730f2d6be284e637a314f3b75e1b93c1852e0245a6ec899cdd24350307d709bd442d0aa5d2f3003ef8b8691e22",
     "7cb45029b6a069f1496b5a85a17cad0e4b817316c3518770336c35d5a7cab09e791ad2153b9649f9cb3cb742a8b2cb86b8bdecd9bb3e3ab08fcfa66d6c4ed365",
     "125991881ecd68b560ca66fd156451b675f4711c6782493db7cd7e3a81c264b0ab78d58ce1aa20c5612fb3b93e0b86f861d8968570445d30e6708e2e011f02bc",
     "829fc166284e4a6570048e89f7d8de01f33f1f1e2ea49e2a671bde12c7225c1738cb19266cecc5c5e7e0cb5de927eaedb222451e545c31d64ef927a62b71340b",
     "a77ee5e05a0286a35512f39f77b10bc04259379a71b9b0e59d448951e494d994c465e930b1bf44a7f5a5d24c2b094349a19ca7d999c7ae6a62d233fa503c0c08"},
}};

template <class T> T load(const std::string &h) {
    T out{};
    const Bytes b = hex(h);
    check(b.size() == out.size(), "a vector's length");
    std::memcpy(out.data(), b.data(), out.size());
    return out;
}

inline Bytes digest(const haus::srp::Number &n) {
    std::uint8_t h[64];
    check(haus_hap_sha512(n.data(), n.size(), h), "a digest");
    return Bytes(h, h + 64);
}

inline void srpKats(Stats &st) {
    using namespace haus::srp;
    for (const SrpKat &k : kSrpKats) {
        Server srv;
        Client cl;
        check(serverStart(k.pin, load<Salt>(k.salt), load<Secret>(k.b), srv), "the accessory starts");
        check(digest(srv.verifier) == hex(k.digestV) && digest(srv.pub) == hex(k.digestB), "v and B are fast-srp-hap's");
        check(client(k.pin, srv.salt, srv.pub, load<Secret>(k.a), cl), "the client steps");
        check(digest(cl.pub) == hex(k.digestA), "A is fast-srp-hap's");
        check(Bytes(cl.key.begin(), cl.key.end()) == hex(k.key) && Bytes(cl.proof.begin(), cl.proof.end()) == hex(k.m1) &&
                  Bytes(cl.serverProof.begin(), cl.serverProof.end()) == hex(k.m2),
              "K, M1 and M2 are fast-srp-hap's");
        check(serverVerify(srv, cl.pub, cl.proof) && srv.key == cl.key && srv.proof == cl.serverProof,
              "the accessory accepts the proof");
        ++st.katsSrp;
    }
}

inline std::string pin(Random &rng) {
    std::string p;
    for (int i = 0; i < 10; ++i) p.push_back(i == 3 || i == 6 ? '-' : static_cast<char>('0' + rng.below(10U)));
    return p;
}

/** One exchange with the core on one side and the retired backend on the other. */
inline void srpOp(Random &rng, Stats &st, bool coreClient) {
    const std::string code = pin(rng);
    const bool wrong = rng.below(4U) == 0U;
    const std::string typed = wrong ? pin(rng) : code;
    const bool forge = !wrong && rng.below(4U) == 0U;
    haus_hap_srp_server_t srv{};
    haus_hap_srp_client_t cl{};
    check((coreClient ? ref_hap_srp_server_start : haus_hap_srp_server_start)(code.c_str(), &srv), "server start");
    check((coreClient ? haus_hap_srp_client_step : ref_hap_srp_client_step)(typed.c_str(), srv.salt, srv.server_pub, &cl),
          "client step");
    if (forge) cl.client_proof[rng.below(64U)] ^= 0x20U;
    const bool accepted =
        (coreClient ? ref_hap_srp_server_verify : haus_hap_srp_server_verify)(&srv, cl.client_pub, cl.client_proof);
    const bool same = typed == code;
    check(accepted == (same && !forge), "a proof is accepted exactly when the code is right");
    if (accepted) {
        check(std::memcmp(srv.session_key, cl.session_key, 64U) == 0 &&
                  std::memcmp(srv.server_proof, cl.expected_server_proof, 64U) == 0,
              "both sides hold the same K and M2");
        ++st.interop;
    } else if (!coreClient) {
        check(zero(srv.session_key) && zero(srv.server_proof), "a refused proof leaves no key in the core's server");
    } else {
        check(!zero(srv.session_key), "the old server kept a key after refusing the proof");
        ++st.corrections.keysAfterRefusal;
    }
    if (wrong) ++st.wrongPins;
    if (forge) ++st.badProofs;
}

/** A or B at least N but not a multiple of it: the old backend reduced it, the core refuses it. */
inline void srpRangeOp(Random &rng, Stats &st) {
    using haus::srp::kN;
    haus_hap_srp_server_t srv{};
    check(haus_hap_srp_server_start("111-22-333", &srv), "server start");
    std::uint8_t above[384];
    std::memcpy(above, kN.data(), sizeof(above));
    // N + d for a small d: below 2^3072, and congruent to d, not to 0.
    std::size_t carry = 1U + rng.below(200U);
    for (std::size_t i = sizeof(above); i-- > 0U && carry != 0U;) {
        const std::size_t v = above[i] + carry;
        above[i] = static_cast<std::uint8_t>(v & 0xffU);
        carry = v >> 8U;
    }
    haus_hap_srp_client_t a{}, b{};
    const bool core = haus_hap_srp_client_step("111-22-333", srv.salt, above, &a);
    const bool old = ref_hap_srp_client_step("111-22-333", srv.salt, above, &b);
    check(!core && zero(a.client_pub) && zero(a.session_key), "the core refuses B at least N and leaves no output");
    check(old, "the old client took B at least N");
    // A at least N, with the proof a client would compute over those bytes: S is the same as for
    // A − N, so only the range check refuses it.
    {
        namespace d = haus::srp::detail;
        haus::srp::Salt salt{};
        haus::srp::Number serverPub{}, clientPub{}, s{};
        std::memcpy(salt.data(), srv.salt, salt.size());
        std::memcpy(serverPub.data(), srv.server_pub, serverPub.size());
        std::memcpy(clientPub.data(), above, clientPub.size());
        haus::srp::Hash u{}, key{}, m1{}, m2{};
        haus::srp::Number vu{}, avu{}, verifier{};
        std::memcpy(verifier.data(), srv.verifier, verifier.size());
        haus::srp::Secret priv{};
        std::memcpy(priv.data(), srv.server_priv, priv.size());
        check(d::hash({d::part(clientPub), d::part(serverPub)}, u) && d::exp(vu, verifier, u) &&
                  d::mul(avu, clientPub, vu) && d::exp(s, avu, priv) && d::hash({d::part(s)}, key) &&
                  d::proofs(salt, clientPub, serverPub, key, m1, m2),
              "the proof for A at least N");
        haus_hap_srp_server_t copy = srv;
        check(!haus_hap_srp_server_verify(&copy, above, m1.data()) && zero(copy.session_key),
              "the core refuses A at least N even with its proof");
        // A ≡ 0 (mod N) makes S = 0 whatever the code, so K = H(0) and this forged M1 would pass.
        for (const bool atN : {false, true}) {
            haus::srp::Number forgedPub{};
            if (atN) forgedPub = kN;
            const haus::srp::Number zeroS{};
            check(d::hash({d::part(zeroS)}, key) && d::proofs(salt, forgedPub, serverPub, key, m1, m2),
                  "the forged proof");
            haus_hap_srp_server_t mine = srv, theirs = srv;
            check(!haus_hap_srp_server_verify(&mine, forgedPub.data(), m1.data()) &&
                      !ref_hap_srp_server_verify(&theirs, forgedPub.data(), m1.data()),
                  "A = 0 or N with the proof S = 0 gives is refused by both");
        }
    }
    const std::uint8_t zeroB[384] = {};
    for (const std::uint8_t *edge : {kN.data(), zeroB}) {
        haus_hap_srp_client_t c{};
        check(!haus_hap_srp_client_step("111-22-333", srv.salt, edge, &c) &&
                  !ref_hap_srp_client_step("111-22-333", srv.salt, edge, &c),
              "B = 0 and B = N are refused by both");
    }
    ++st.corrections.outOfRange;
}

} // namespace pairingtest
