/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Known answers every suite must give: FIPS-197 and SP 800-38A (AES), FIPS 180-2 (SHA-512),
 * RFC 8439 §2.8.2 (ChaCha20-Poly1305), RFC 7748 §5.2 and §6.1 (X25519), RFC 8032 §7.1 tests 1 to
 * 3 (Ed25519). The HKDF-SHA512 answers come from a first-principles RFC 5869 (Python's hmac), the
 * modular ones from Python's integers: RFC 5869 has no SHA-512 vectors.
 */

#pragma once

#include "suite.hpp"

namespace cryptotest {

inline void aesVector(const Suite &s, const std::string &key, const std::string &plain, const std::string &cipher) {
    const Bytes k = hex(key), p = hex(plain), c = hex(cipher);
    Bytes out(p.size());
    check(s.aes(true, k.data(), p.data(), p.size(), out.data()) && out == c, s.name, "AES encrypts the vector");
    check(s.aes(false, k.data(), c.data(), c.size(), out.data()) && out == p, s.name, "AES decrypts the vector");
}

inline void shaVector(const Suite &s, const Bytes &msg, const std::string &digest) {
    std::uint8_t out[64];
    const haus_platform_part_t whole{msg.data(), msg.size()};
    check(s.sha512(&whole, 1U, out) && Bytes(out, out + 64) == hex(digest), s.name, "SHA-512 of the vector");
    // The same bytes in three parts, one of them empty.
    const std::size_t cut = msg.size() / 3U;
    const haus_platform_part_t parts[3] = {{msg.data(), cut}, {nullptr, 0U}, {msg.data() + cut, msg.size() - cut}};
    check(s.sha512(parts, 3U, out) && Bytes(out, out + 64) == hex(digest), s.name, "SHA-512 over parts");
}

inline void hkdfVector(const Suite &s, const Bytes &salt, const Bytes &ikm, const Bytes &info,
                       const std::string &okm) {
    const Bytes want = hex(okm);
    Bytes out(want.size());
    check(s.hkdf(salt.data(), salt.size(), ikm.data(), ikm.size(), info.data(), info.size(), out.data(), out.size()) &&
              out == want,
          s.name, "HKDF-SHA512 of the vector");
}

inline void aeadVector(const Suite &s) {
    Bytes key(32);
    for (std::size_t i = 0; i < key.size(); ++i) key[i] = static_cast<std::uint8_t>(0x80U + i);
    const Bytes nonce = hex("070000004041424344454647"), aad = hex("50515253c0c1c2c3c4c5c6c7");
    const Bytes plain = text("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the "
                             "future, sunscreen would be it.");
    const Bytes cipher = hex("d31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d63dbea45e8ca967128"
                             "2fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b3692ddbd7f2d778b8c9803aee328091b58fab324"
                             "e4fad675945585808b4831d7bc3ff4def08e4b7a9de576d26586cec64b6116");
    const Bytes tag = hex("1ae10b594f09e26a7e902ecbd0600691");
    Bytes out(plain.size());
    std::uint8_t got[16];
    check(s.seal(key.data(), nonce.data(), aad.data(), aad.size(), plain.data(), plain.size(), out.data(), got) &&
              out == cipher && Bytes(got, got + 16) == tag,
          s.name, "ChaCha20-Poly1305 seals the RFC 8439 vector");
    check(s.open(key.data(), nonce.data(), aad.data(), aad.size(), cipher.data(), cipher.size(), tag.data(),
                 out.data()) &&
              out == plain,
          s.name, "ChaCha20-Poly1305 opens the RFC 8439 vector");
}

inline void x25519Vectors(const Suite &s) {
    std::uint8_t out[32];
    const Bytes scalar = hex("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4");
    const Bytes point = hex("e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c");
    check(s.x25519(out, scalar.data(), point.data()) &&
              Bytes(out, out + 32) == hex("c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552"),
          s.name, "X25519 of RFC 7748 §5.2");
    const Bytes alice = hex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
    const Bytes bob = hex("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb");
    const Bytes alicePub = hex("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a");
    const Bytes bobPub = hex("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f");
    const Bytes shared = hex("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742");
    check(s.x25519Public(out, alice.data()) && Bytes(out, out + 32) == alicePub, s.name, "RFC 7748 §6.1 Alice");
    check(s.x25519Public(out, bob.data()) && Bytes(out, out + 32) == bobPub, s.name, "RFC 7748 §6.1 Bob");
    check(s.x25519(out, alice.data(), bobPub.data()) && Bytes(out, out + 32) == shared, s.name, "Alice's secret");
    check(s.x25519(out, bob.data(), alicePub.data()) && Bytes(out, out + 32) == shared, s.name, "Bob's secret");
}

inline void ed25519Vector(const Suite &s, const std::string &seed, const std::string &key, const std::string &msg,
                          const std::string &sig) {
    const Bytes sd = hex(seed), k = hex(key), m = hex(msg), want = hex(sig);
    std::uint8_t pub[32], out[64];
    check(s.edPublic(pub, sd.data()) && Bytes(pub, pub + 32) == k, s.name, "Ed25519 public key of RFC 8032");
    check(s.sign(out, sd.data(), m.data(), m.size()) && Bytes(out, out + 64) == want, s.name, "RFC 8032 signature");
    check(s.verify(want.data(), k.data(), m.data(), m.size()), s.name, "RFC 8032 signature verifies");
}

inline void modVectors(const Suite &s) {
    const Bytes m = hex("fff1"); // 65521, prime
    std::uint8_t out[2];
    const Bytes a = hex("1234"), e = hex("beef"), big = hex("ffff"), b = hex("fff0"), one = hex("0001");
    check(s.exp(out, a.data(), e.data(), e.size(), m.data(), 2U) && Bytes(out, out + 2) == hex("fd59"), s.name,
          "0x1234 ^ 0xbeef mod 65521");
    check(s.mul(out, big.data(), a.data(), m.data(), 2U) && Bytes(out, out + 2) == hex("fed8"), s.name,
          "0xffff × 0x1234 mod 65521, an operand above the modulus");
    check(s.add(out, big.data(), b.data(), m.data(), 2U) && Bytes(out, out + 2) == hex("000d"), s.name,
          "0xffff + 0xfff0 mod 65521");
    check(s.sub(out, one.data(), b.data(), m.data(), 2U) && Bytes(out, out + 2) == hex("0002"), s.name,
          "1 − 0xfff0 mod 65521, lifted into range");
}

inline void vectors(const Suite &s) {
    aesVector(s, "000102030405060708090a0b0c0d0e0f", "00112233445566778899aabbccddeeff",
              "69c4e0d86a7b0430d8cdb78070b4c55a");
    aesVector(s, "2b7e151628aed2a6abf7158809cf4f3c",
              "6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e51"
              "30c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710",
              "3ad77bb40d7a3660a89ecaf32466ef97f5d3d58503b9699de785895a96fdbaaf"
              "43b1cd7f598ece23881b00e3ed0306887b0c785e27e8ad3f8223207104725dd4");
    shaVector(s, Bytes{}, "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d"
                          "2877eec2f63b931bd47417a81a538327af927da3e");
    shaVector(s, text("abc"), "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836b"
                              "a3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f");
    shaVector(s,
              text("abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrs"
                   "mnopqrstnopqrstu"),
              "8e959b75dae313da8cf4f72814fc143f8f7779c6eb9f7fa17299aeadb6889018501d289e4900f7e4331b99dec4b5433ac"
              "7d329eeb6dd26545e96e55b874be909");
    Bytes salt(16);
    for (std::size_t i = 0; i < salt.size(); ++i) salt[i] = static_cast<std::uint8_t>(i);
    hkdfVector(s, salt, Bytes(22, 0x0bU), text("Pair-Setup-Encrypt-Info"),
               "046532dc57ebe92a5a715aa63b0b6cedab98c51cb4af8215b0e74460ce931257");
    hkdfVector(s, Bytes{}, text("Control-Salt-ikm"), Bytes{},
               "437c78ca4b07ab9d4a6cc11a19617119a29a81fcd7f3ba64c5f6a653e65d55d60c78fbee0fbad8eeb4500fc63f6bb7992cf"
               "5266a79c8a144d7a6fb293483f5eacce349fa270a2f231d5ec22a4018b6bf9dc7c1babf27248f02101c8436154079fa0900"
               "e8");
    aeadVector(s);
    x25519Vectors(s);
    ed25519Vector(s, "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
                  "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "",
                  "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd2"
                  "5bf5f0595bbe24655141438e7a100b");
    ed25519Vector(s, "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
                  "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c", "72",
                  "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c38"
                  "7b2eaeb4302aeeb00d291612bb0c00");
    ed25519Vector(s, "c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7",
                  "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025", "af82",
                  "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a"
                  "7c15e9716ed28dc027beceea1ec40a");
    modVectors(s);
}

} // namespace cryptotest
