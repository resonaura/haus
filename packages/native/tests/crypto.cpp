/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The cryptography platform adapters: OpenSSL (platform/openssl, POSIX hosts) and mbedTLS
 * (platform/mbedtls, ESP-IDF; linked here as haus_mbedtls_aes128_ecb). Both meet the FIPS-197
 * and SP 800-38A AES-128 vectors, agree on random keys and lengths, in place too, and refuse
 * what the interface refuses.
 */

#include "haus/platform/crypto.h"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

extern "C" bool haus_mbedtls_aes128_ecb(bool encrypt, const uint8_t key[16], const uint8_t *in, size_t len,
                                        uint8_t *out);

namespace {

using Aes = bool (*)(bool, const uint8_t *, const uint8_t *, size_t, uint8_t *);

constexpr std::array<Aes, 2> kAdapters{haus_platform_aes128_ecb, haus_mbedtls_aes128_ecb};
constexpr std::array<const char *, 2> kNames{"openssl", "mbedtls"};

void check(bool ok, const char *what) {
    if (ok) return;
    std::fprintf(stderr, "crypto adapters FAILED: %s\n", what);
    std::exit(1);
}

std::vector<uint8_t> hex(const std::string &s) {
    std::vector<uint8_t> out;
    for (size_t i = 0; i + 1U < s.size(); i += 2U) out.push_back(static_cast<uint8_t>(std::stoul(s.substr(i, 2), nullptr, 16)));
    return out;
}

void vector(const std::string &key, const std::string &plain, const std::string &cipher) {
    const auto k = hex(key), p = hex(plain), c = hex(cipher);
    for (size_t a = 0; a < kAdapters.size(); ++a) {
        std::vector<uint8_t> out(p.size());
        check(kAdapters[a](true, k.data(), p.data(), p.size(), out.data()) && out == c, kNames[a]);
        check(kAdapters[a](false, k.data(), c.data(), c.size(), out.data()) && out == p, kNames[a]);
    }
}

struct Random {
    uint64_t state;
    uint64_t next() {
        state ^= state >> 12U;
        state ^= state << 25U;
        state ^= state >> 27U;
        return state * 2685821657736338717ULL;
    }
};

} // namespace

int main() {
    // FIPS-197 appendix C.1, then the four blocks of SP 800-38A F.1.1 (ECB-AES128) at once.
    vector("000102030405060708090a0b0c0d0e0f", "00112233445566778899aabbccddeeff", "69c4e0d86a7b0430d8cdb78070b4c55a");
    vector("2b7e151628aed2a6abf7158809cf4f3c",
           "6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e51"
           "30c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710",
           "3ad77bb40d7a3660a89ecaf32466ef97f5d3d58503b9699de785895a96fdbaaf"
           "43b1cd7f598ece23881b00e3ed0306887b0c785e27e8ad3f8223207104725dd4");
    Random rng{0x9E3779B97F4A7C15ULL};
    unsigned cases = 0;
    for (int i = 0; i < 3000; ++i) {
        uint8_t key[16];
        for (uint8_t &b : key) b = static_cast<uint8_t>(rng.next() >> 56U);
        const size_t len = 16U * static_cast<size_t>(rng.next() % 65U);
        std::vector<uint8_t> plain(len), a(len), b(len);
        for (uint8_t &x : plain) x = static_cast<uint8_t>(rng.next() >> 56U);
        check(haus_platform_aes128_ecb(true, key, plain.data(), len, a.data()), "openssl: encrypt");
        check(haus_mbedtls_aes128_ecb(true, key, plain.data(), len, b.data()), "mbedtls: encrypt");
        check(a == b, "the adapters agree");
        if (len > 0U) check(a != plain, "the ciphertext is not the plaintext");
        for (size_t s = 0; s < kAdapters.size(); ++s) { // decrypt in place
            std::vector<uint8_t> back = a;
            check(kAdapters[s](false, key, back.data(), len, back.data()) && back == plain, kNames[s]);
        }
        ++cases;
    }
    const uint8_t key[16] = {};
    uint8_t buf[32] = {};
    for (size_t a = 0; a < kAdapters.size(); ++a) {
        for (size_t len : {1U, 15U, 17U, 31U}) check(!kAdapters[a](true, key, buf, len, buf), "a partial block is refused");
        check(!kAdapters[a](true, nullptr, buf, 16U, buf), "a missing key is refused");
        check(!kAdapters[a](false, key, nullptr, 16U, buf) && !kAdapters[a](false, key, buf, 16U, nullptr),
              "a missing buffer is refused");
        check(kAdapters[a](true, key, nullptr, 0U, nullptr), "no blocks is no work");
    }
    std::printf("crypto adapters passed: OpenSSL and mbedTLS AES-128-ECB meet FIPS-197 and SP 800-38A, agree on "
                "%u random keys and lengths (in place too) and refuse partial blocks and missing arguments\n",
                cases);
    return 0;
}
