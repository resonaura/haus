/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * SHA-256, HMAC-SHA256 and HKDF part of the HBus differential test: random messages streamed in
 * random pieces (empty and null pieces included), keys around the block size, salts, infos and
 * output lengths around the 64-byte bound. Contexts are compared after every call, not only the
 * digests, on the C ABI build, the C++ API and the C11 reference.
 */

#pragma once

#include "common.hpp"
#include "haus/crypto/sha256.hpp"

#include <array>
#include <cstring>
#include <span>
#include <vector>

namespace hbustest {

namespace crypto = haus::crypto;

inline bool same(const haus_sha256_ctx_t &a, const haus_sha256_ctx_t &b) { return std::memcmp(&a, &b, sizeof a) == 0; }

inline bool same(const haus_hmac_sha256_ctx_t &a, const haus_hmac_sha256_ctx_t &b) {
    return std::memcmp(&a, &b, sizeof a) == 0;
}

inline size_t messageLength(Random &rng) {
    switch (rng.below(6)) {
    case 0: return rng.below(4);
    case 1: return 55U + rng.below(11);
    case 2: return 119U + rng.below(11);
    case 3: return rng.below(3000);
    default: return rng.below(300);
    }
}

inline size_t keyLength(Random &rng) {
    switch (rng.below(4)) {
    case 0: return 62U + rng.below(5);
    case 1: return 32U;
    default: return rng.below(140);
    }
}

/** Streams `message` into all three contexts in random pieces, comparing after each piece. */
template <class Ctx, class AbiUpdate, class RefUpdate, class Cpp>
void stream(Random &rng, const std::vector<uint8_t> &message, Ctx &a, Ctx &c, Ctx &r, AbiUpdate abi, RefUpdate ref,
            Cpp cpp) {
    size_t at = 0U;
    while (at < message.size()) {
        const size_t piece = rng.chance(8) ? 0U : std::min<size_t>(1U + rng.below(150), message.size() - at);
        if (piece == 0U && rng.chance(2)) {
            // A null pointer with a length is ignored by the C ABI and the C11 code alike.
            const size_t ghost = 1U + rng.below(40);
            abi(&a, nullptr, ghost);
            ref(&r, nullptr, ghost);
        } else {
            abi(&a, message.data() + at, piece);
            ref(&r, message.data() + at, piece);
            cpp(c, std::span<const uint8_t>{message.data() + at, piece});
        }
        at += piece;
        ++gOps;
        check(same(a, c) && same(a, r), "context after update");
    }
}

inline void sha256Case(Random &rng) {
    const std::vector<uint8_t> message = rng.bytes(messageLength(rng));
    haus_sha256_ctx_t a{};
    rng.fill(reinterpret_cast<uint8_t *>(&a), sizeof a);
    haus_sha256_ctx_t c = a;
    haus_sha256_ctx_t r = a;
    haus_sha256_init(&a);
    crypto::init(c);
    ref_sha256_init(&r);
    check(same(a, c) && same(a, r), "context after init");
    stream(rng, message, a, c, r, haus_sha256_update, ref_sha256_update,
           [](haus_sha256_ctx_t &ctx, std::span<const uint8_t> piece) { crypto::update(ctx, piece); });
    std::array<uint8_t, 32> da{};
    std::array<uint8_t, 32> dc{};
    std::array<uint8_t, 32> dr{};
    haus_sha256_final(&a, da.data());
    crypto::finish(c, dc);
    ref_sha256_final(&r, dr.data());
    check(da == dc && da == dr && same(a, c) && same(a, r), "digest and context after final");
    std::array<uint8_t, 32> oa{};
    std::array<uint8_t, 32> orf{};
    haus_sha256(message.data(), message.size(), oa.data());
    ref_sha256(message.data(), message.size(), orf.data());
    check(oa == da && orf == da && crypto::sha256(message) == da, "one-shot digest");
    gOps += 2U;
}

inline void hmacCase(Random &rng) {
    std::vector<uint8_t> key = rng.bytes(keyLength(rng));
    const std::vector<uint8_t> message = rng.bytes(messageLength(rng) % 700U);
    haus_hmac_sha256_ctx_t a{};
    rng.fill(reinterpret_cast<uint8_t *>(&a), sizeof a);
    haus_hmac_sha256_ctx_t c = a;
    haus_hmac_sha256_ctx_t r = a;
    // A null key of at most a block is the zero key in both; longer null keys are covered directly.
    const bool nullKey = key.size() <= 64U && rng.chance(10);
    haus_hmac_sha256_init(&a, nullKey ? nullptr : key.data(), key.size());
    ref_hmac_sha256_init(&r, nullKey ? nullptr : key.data(), key.size());
    crypto::init(c, nullKey ? std::span<const uint8_t>{} : std::span<const uint8_t>{key});
    check(same(a, c) && same(a, r), "HMAC context after init");
    stream(rng, message, a, c, r, haus_hmac_sha256_update, ref_hmac_sha256_update,
           [](haus_hmac_sha256_ctx_t &ctx, std::span<const uint8_t> piece) { crypto::update(ctx, piece); });
    std::array<uint8_t, 32> ta{};
    std::array<uint8_t, 32> tc{};
    std::array<uint8_t, 32> tr{};
    haus_hmac_sha256_final(&a, ta.data());
    crypto::finish(c, tc);
    ref_hmac_sha256_final(&r, tr.data());
    const haus_hmac_sha256_ctx_t zero{};
    check(ta == tc && ta == tr && same(a, zero) && same(c, zero) && same(r, zero), "tag, and final zeroizes");
    if (nullKey) key.clear();
    std::array<uint8_t, 32> oa{};
    std::array<uint8_t, 32> orf{};
    haus_hmac_sha256(key.data(), key.size(), message.data(), message.size(), oa.data());
    ref_hmac_sha256(key.data(), key.size(), message.data(), message.size(), orf.data());
    check(oa == ta && orf == ta && crypto::hmac(key, message) == ta, "one-shot tag");
    gOps += 2U;
}

/** Salt, IKM or info: null, empty or random. Null and empty both mean "absent". */
struct Field {
    std::vector<uint8_t> bytes;
    bool null = false;
    const uint8_t *data() const { return null ? nullptr : bytes.data(); }
    size_t size() const { return bytes.size(); }
    std::span<const uint8_t> view() const { return null ? std::span<const uint8_t>{} : std::span<const uint8_t>{bytes}; }
};

inline Field field(Random &rng, uint32_t maxLen) {
    Field f;
    switch (rng.below(5)) {
    case 0: f.null = true; f.bytes.resize(rng.below(8)); break;
    case 1: break;
    default: f.bytes = rng.bytes(1U + rng.below(maxLen)); break;
    }
    return f;
}

inline void hkdfCase(Random &rng) {
    const Field salt = field(rng, 100U);
    const Field ikm = field(rng, 100U);
    const Field info = field(rng, 80U);
    const size_t length = rng.chance(4) ? 60U + rng.below(10) : rng.below(71);
    std::array<uint8_t, 80> oa{};
    rng.fill(oa.data(), oa.size());
    std::array<uint8_t, 80> oc = oa;
    std::array<uint8_t, 80> orf = oa;
    const int ra = haus_hkdf_sha256(salt.data(), salt.size(), ikm.data(), ikm.size(), info.data(), info.size(),
                                    oa.data(), length);
    const int rr = ref_hkdf_sha256(salt.data(), salt.size(), ikm.data(), ikm.size(), info.data(), info.size(),
                                   orf.data(), length);
    const bool rc = crypto::hkdf(salt.view(), ikm.view(), info.view(), std::span<uint8_t>{oc}.first(length));
    check(ra == rr && (ra == 1) == rc && ra == (length >= 1U && length <= 64U ? 1 : 0), "HKDF result");
    check(oa == oc && oa == orf, "HKDF output, and nothing past it");
    ++gOps;
}

inline void secretCase(Random &rng) {
    const size_t len = rng.below(81);
    std::array<uint8_t, 80> x{};
    rng.fill(x.data(), x.size());
    std::array<uint8_t, 80> y = x;
    if (len > 0U && rng.chance(2)) y[rng.below(static_cast<uint32_t>(len))] ^= static_cast<uint8_t>(1U << rng.below(8));
    const int ea = haus_ct_eq(x.data(), y.data(), len);
    check(ea == ref_ct_eq(x.data(), y.data(), len) &&
              (ea == 1) == crypto::equal(std::span{x}.first(len), std::span{y}.first(len)),
          "constant-time comparison");
    const size_t from = rng.below(80);
    const size_t count = rng.below(static_cast<uint32_t>(81U - from));
    std::array<uint8_t, 80> za = x;
    std::array<uint8_t, 80> zr = x;
    std::array<uint8_t, 80> zc = x;
    haus_zeroize(za.data() + from, count);
    ref_zeroize(zr.data() + from, count);
    crypto::zeroize(std::span<uint8_t>{zc}.subspan(from, count));
    check(za == zr && za == zc, "zeroization range");
    gOps += 2U;
}

inline void digestPart(uint64_t seed) {
    gPart = "digest";
    Random rng{seed * 0x9e3779b97f4a7c15ULL + 7U};
    for (gStep = 0; gStep < 60; ++gStep) {
        sha256Case(rng);
        hmacCase(rng);
        hkdfCase(rng);
        hkdfCase(rng);
        secretCase(rng);
    }
}

} // namespace hbustest
