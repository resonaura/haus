/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Tuya frames for the differential test, built with OpenSSL directly: device frames with what a
 * correct decoder must make of them (open to a payload, or refuse), and the codec operations that
 * run the C ABI and the C11 client on them. The C11 client is held to its caps: 816 bytes of
 * ciphertext, where the native one takes any that fits a 1,024-byte frame.
 */

#pragma once

#include "../net/random.hpp"
#include "ref.hpp"

#include <array>
#include <cstring>
#include <openssl/evp.h>
#include <string>

namespace tuyatest {

using nettest::Random;

inline const uint8_t *u8(const std::string &s) { return reinterpret_cast<const uint8_t *>(s.data()); }

inline std::string be32(uint32_t v) {
    std::string out(4, '\0');
    for (int i = 0; i < 4; ++i) out[i] = static_cast<char>(v >> (24 - 8 * i));
    return out;
}

inline uint32_t be32(const std::string &s, size_t at) {
    uint32_t v = 0U;
    for (size_t i = 0; i < 4U; ++i) v = (v << 8U) | static_cast<uint8_t>(s[at + i]);
    return v;
}

/** AES-128-ECB without padding through libcrypto: the test's own cipher, not the adapter's. */
inline std::string aes(bool encrypt, const std::string &key, const std::string &in) {
    std::string out(in.size(), '\0');
    if (in.empty()) return out;
    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    int a = 0, b = 0;
    const bool ok = ctx != nullptr && EVP_CipherInit_ex(ctx, EVP_aes_128_ecb(), nullptr, u8(key), nullptr, encrypt ? 1 : 0) == 1 &&
                    EVP_CIPHER_CTX_set_padding(ctx, 0) == 1 &&
                    EVP_CipherUpdate(ctx, reinterpret_cast<uint8_t *>(out.data()), &a, u8(in), static_cast<int>(in.size())) == 1 &&
                    EVP_CipherFinal_ex(ctx, reinterpret_cast<uint8_t *>(out.data()) + a, &b) == 1 &&
                    static_cast<size_t>(a + b) == in.size();
    EVP_CIPHER_CTX_free(ctx);
    check(ok, "the test's AES");
    return out;
}

/** The CRC-32 (3.3) or HMAC-SHA256 (3.4) of `head`. */
inline std::string seal(int ver, const std::string &key, const std::string &head) {
    if (ver != 34) return be32(ref_tuya_crc32(u8(head), head.size()));
    uint8_t mac[32];
    ref_hmac_sha256(u8(key), 16U, u8(head), head.size(), mac);
    return {reinterpret_cast<const char *>(mac), 32U};
}

inline std::string header(char minor) {
    std::string h = "3.";
    h += minor;
    h.append(12U, '\0');
    return h;
}

inline std::string key(Random &rng) {
    std::string k(16U, '\0');
    for (char &c : k) c = rng.byte();
    return k;
}

inline std::string letters(Random &rng, size_t n, std::string_view alphabet = R"({}":,0123456789abcdefTrue )") {
    std::string s;
    for (size_t i = 0; i < n; ++i) s += alphabet[rng.below(static_cast<uint32_t>(alphabet.size()))];
    return s;
}

/** Payload text: short, empty, or long enough for ciphertext past the C11 cap of 816 bytes. */
inline std::string text(Random &rng) {
    switch (rng.below(10)) {
    case 0: return "";
    case 1: return letters(rng, 780U + rng.below(220)); // up to 992 bytes of ciphertext
    case 2: return R"({"dps":{"1":true,"2":25}})";
    default: return letters(rng, rng.below(120));
    }
}

/** A device frame and what a correct decoder makes of it. */
struct Made {
    std::string frame;
    bool opens = true;   // it opens, given room; otherwise it must be refused
    bool sealed = true;  // it carries ciphertext
    std::string payload; // what it opens to
    size_t cipher = 0;   // ciphertext bytes, after a clear 3.3 header
    uint32_t rc = 0U;
};

/** Recomputes the frame's CRC-32 or HMAC over what precedes it. */
inline void reseal(std::string &f, int ver, const std::string &key) {
    const size_t tail = ver == 34 ? 32U : 4U;
    const size_t at = f.size() - 4U - tail;
    f.replace(at, tail, seal(ver, key, f.substr(0, at)));
}

/**
 * Frame damage. A stream reader takes only the length the header announces, so `stream` leaves
 * out trailing bytes and a length below the frame's.
 */
inline void damage(Random &rng, Made &m, int ver, const std::string &key, bool stream) {
    std::string &f = m.frame;
    m.opens = false;
    uint32_t kind = rng.below(stream ? 7U : 9U);
    if (stream && kind == 6U) kind = 7U;
    switch (kind) {
    case 0: f[rng.below(static_cast<uint32_t>(f.size()))] ^= static_cast<char>(1U + rng.below(255)); break;
    case 1: f[rng.below(4)] ^= 0x10; break;                                      // the prefix
    case 2: f[f.size() - 1U - rng.below(4)] ^= 0x01; break;                      // the suffix
    case 3: f.replace(12U, 4U, be32(be32(f, 12U) + (rng.chance(2) ? 1U : -1U))); break; // the length
    case 4: f.resize(f.size() - 1U - rng.below(10)); break;                      // cut short
    case 5: { // checked with another key (3.4) or a wrong CRC (3.3)
        const size_t tail = ver == 34 ? 32U : 4U;
        const size_t at = f.size() - 4U - tail;
        std::string other = key;
        other[rng.below(16)] ^= 0x40;
        f.replace(at, tail, ver == 34 ? seal(34, other, f.substr(0, at)) : be32(be32(f, at) + 1U));
        break;
    }
    case 6: f += letters(rng, 1U + rng.below(5)); break; // longer than it says
    case 7: // a wrong prefix under a valid check
        f.replace(0U, 4U, be32(rng.chance(2) ? 0x55ABU : static_cast<uint32_t>(rng.next())));
        reseal(f, ver, key);
        break;
    default: // longer than it says, under a valid check
        f.replace(12U, 4U, be32(be32(f, 12U) - 1U - rng.below(8)));
        reseal(f, ver, key);
        break;
    }
}

/** A device frame of `text` with return code `rc`; `mutate` also damages padding or framing. */
inline Made device(Random &rng, int ver, const std::string &key, const std::string &body, uint32_t rc, bool mutate,
                   bool stream = false) {
    Made m;
    m.rc = rc;
    std::string plain;
    switch (rng.below(10)) {
    case 0: plain = header('3'); break;
    case 1: plain = header('4'); break;
    case 2: plain = header('5'); break; // not a version header: it stays
    case 3: plain = "3.3"; break;       // a version header only when 15 bytes follow
    default: break;
    }
    plain += body;
    m.payload = plain;
    if (m.payload.size() >= 15U && m.payload.compare(0, 2, "3.") == 0 && (m.payload[2] == '3' || m.payload[2] == '4'))
        m.payload.erase(0, 15U);
    const size_t pad = 16U - plain.size() % 16U;
    plain.append(pad, static_cast<char>(pad));
    if (mutate && rng.chance(8)) {
        m.opens = false;
        switch (rng.below(4)) {
        case 0: plain.back() = 0; break;
        case 1: plain.back() = 17; break;
        case 2: { // 17 bytes of 17: a pad longer than a block
            plain.resize(plain.size() - pad);
            plain.append((plain.size() + 17U + 15U) / 16U * 16U - plain.size(), '\x11');
            break;
        }
        default: plain[plain.size() - 1U - (pad >= 2U ? 1U + rng.below(static_cast<uint32_t>(pad - 1U)) : 0U)] ^= 0x01;
        }
    }
    std::string cipher = aes(true, key, plain);
    if (mutate && rng.chance(12)) { // a frame without ciphertext opens empty
        cipher.clear();
        m.opens = true;
        m.sealed = false;
        m.payload.clear();
    } else if (mutate && rng.chance(14)) {
        cipher += letters(rng, 1U + rng.below(15)); // not whole blocks
        m.opens = false;
    }
    std::string clear;
    if (ver == 33 && rng.chance(3)) {
        clear = "3.3";
    } else if (mutate && rng.chance(16)) {
        clear = ver == 34 ? "3.3" : (rng.chance(2) ? "3.4" : "3.5"); // not skipped: not whole blocks
        m.opens = false;
    } else if (ver == 33 && cipher.size() >= 15U && cipher.compare(0, 3, "3.3") == 0) {
        m.opens = false; // ciphertext that reads as a clear header is skipped, and what is left is not whole blocks
    }
    for (size_t i = 0; !clear.empty() && i < 12U; ++i) clear += rng.chance(2) ? '\0' : rng.byte();
    m.cipher = cipher.size();
    std::string rest = be32(rc) + clear + cipher;
    if (mutate && rng.chance(40)) { // no room for the return code
        rest.resize(rng.below(4));
        m.opens = false;
    }
    const size_t tail = ver == 34 ? 32U : 4U;
    const std::string head = be32(0x55AAU) + be32(rng.chance(2) ? 1U : static_cast<uint32_t>(rng.next())) +
                             be32(rng.chance(2) ? 0x0aU : static_cast<uint32_t>(rng.below(0x20))) +
                             be32(static_cast<uint32_t>(rest.size() + tail + 4U)) + rest;
    m.frame = head + seal(ver, key, head) + be32(0xAA55U);
    if (mutate && rng.chance(4)) damage(rng, m, ver, key, stream);
    return m;
}

inline haus_tuya_ver_t version(int v) { return static_cast<haus_tuya_ver_t>(v); }

/** A version that is not 3.3 or 3.4, within the enumeration's range. */
inline int unknown(Random &rng) {
    constexpr std::array<int, 4> pool{0, 32, 35, 63};
    return pool[rng.below(4)];
}

inline void crcOp(Random &rng) {
    const std::string data = letters(rng, rng.below(300), std::string_view{"\x00\x01\xff\x7f" "abc", 7U});
    check(haus_tuya_crc32(u8(data), data.size()) == ref_tuya_crc32(u8(data), data.size()), "the CRC-32");
    ++gStats.crcs;
}

/** Framing: both sides write the same bytes, which open to the payload with the test's AES. */
inline void encodeOp(Random &rng) {
    const int ver = rng.chance(6) ? unknown(rng) : (rng.chance(2) ? 33 : 34);
    constexpr std::array<uint32_t, 4> cmds{0x07U, 0x0aU, 0x0dU, 0x10U};
    const uint32_t cmd = rng.chance(5) ? static_cast<uint32_t>(rng.next()) : cmds[rng.below(4)];
    const uint32_t seq = static_cast<uint32_t>(rng.next());
    size_t len = rng.below(120);
    if (rng.chance(6)) len = 760U + rng.below(16); // around the 768-byte cap
    std::string payload(len, '\0');
    for (char &c : payload) c = rng.byte();
    const std::string k = key(rng);
    const bool clearHead = ver == 33 && (cmd == 0x07U || cmd == 0x0dU);
    const size_t inner = (ver == 34 ? 15U : 0U) + len;
    const size_t size = 16U + (clearHead ? 15U : 0U) + inner + 16U - inner % 16U + (ver == 34 ? 32U : 4U) + 4U;
    size_t cap = rng.chance(3) ? size - 2U + rng.below(5) : size + rng.below(64);
    if (rng.chance(8)) cap = rng.below(64);
    if (rng.chance(8)) cap = 2048U;
    const int nulls = rng.chance(30) ? 1 + static_cast<int>(rng.below(3)) : 0;
    std::string mine(2048U, '\x5a'), ref(2048U, '\x5a');
    const uint8_t *p = nulls == 1 ? nullptr : u8(payload);
    const uint8_t *kk = nulls == 2 ? nullptr : u8(k);
    const size_t n = haus_tuya_lan_encode_frame(version(ver), seq, cmd, p, len, kk,
                                                nulls == 3 ? nullptr : reinterpret_cast<uint8_t *>(mine.data()), cap);
    const size_t r = ref_tuya_lan_encode_frame(version(ver), seq, cmd, p, len, kk,
                                               nulls == 3 ? nullptr : reinterpret_cast<uint8_t *>(ref.data()), cap);
    ++gStats.encodes;
    if (ver != 33 && ver != 34) {
        check(n == 0U, "encode: an unknown version is refused");
        if (r != 0U) ++gStats.versions;
        return;
    }
    check(n == r && mine == ref, "encode: the same frame from both sides");
    check((n == 0U) == (nulls != 0 || len > 768U || cap < size), "encode: refused only without room or arguments");
    if (n == 0U) return;
    check(n == size, "encode: the frame's length");
    ++gStats.framed;
    const std::string f = mine.substr(0, n);
    check(be32(f, 0U) == 0x55AAU && be32(f, 4U) == seq && be32(f, 8U) == cmd && be32(f, 12U) == n - 16U &&
              be32(f, n - 4U) == 0xAA55U,
          "encode: the header and the suffix");
    const size_t tail = ver == 34 ? 32U : 4U;
    check(f.substr(n - 4U - tail, tail) == seal(ver, k, f.substr(0, n - 4U - tail)), "encode: the CRC or HMAC");
    const size_t from = 16U + (clearHead ? 15U : 0U);
    if (clearHead) check(f.substr(16U, 15U) == header('3'), "encode: the clear 3.3 header");
    std::string plain = aes(false, k, f.substr(from, n - 4U - tail - from));
    const size_t pad = static_cast<uint8_t>(plain.back());
    check(pad >= 1U && pad <= 16U && plain.substr(plain.size() - pad) == std::string(pad, static_cast<char>(pad)),
          "encode: PKCS#7 padding");
    plain.resize(plain.size() - pad);
    if (ver == 34) {
        check(plain.compare(0, 15, header('4')) == 0, "encode: the 3.4 header inside the ciphertext");
        plain.erase(0, 15U);
    }
    check(plain == payload, "encode: the payload");
}

/** Opening a device frame: both sides agree with each other and with the frame's model. */
inline void decodeOp(Random &rng) {
    const int ver = rng.chance(2) ? 33 : 34;
    const std::string k = key(rng);
    const uint32_t rc = rng.chance(4) ? static_cast<uint32_t>(rng.next()) : 0U;
    Made m = device(rng, ver, k, text(rng), rc, true);
    int as = ver;
    bool known = true; // whether the model predicts the outcome
    if (rng.chance(12)) {
        as = ver == 33 ? 34 : 33; // the check moves: refused
        m.opens = false;
    } else if (rng.chance(20)) {
        as = unknown(rng);
    }
    std::string with = k;
    if (rng.chance(20)) {
        with[rng.below(16)] ^= 0x01;
        known = ver == 34; // the HMAC refuses it; a CRC does not cover the key
        m.opens = false;
    }
    size_t cap = m.payload.size() + 1U;
    switch (rng.below(8)) {
    case 0: cap = rng.below(3); break;
    case 1: cap = 2048U; break;
    case 2: cap = cap - 1U + rng.below(3); break;
    default: break;
    }
    const int nulls = rng.chance(30) ? 1 + static_cast<int>(rng.below(4)) : 0;
    const bool noRc = rng.chance(10);
    std::string mine(2048U, '\x5a'), ref(2048U, '\x5a');
    uint32_t rcMine = 0xDEADBEEFU, rcRef = 0xDEADBEEFU;
    size_t lenMine = 12345U, lenRef = 12345U;
    const auto run = [&](auto decode, std::string &plain, uint32_t &code, size_t &len) {
        return decode(version(as), nulls == 1 ? nullptr : u8(m.frame), m.frame.size(), nulls == 2 ? nullptr : u8(with),
                      noRc ? nullptr : &code, nulls == 3 ? nullptr : reinterpret_cast<uint8_t *>(plain.data()), cap,
                      nulls == 4 ? nullptr : &len);
    };
    const bool a = run(haus_tuya_lan_decode_frame, mine, rcMine, lenMine);
    const bool b = run(ref_tuya_lan_decode_frame, ref, rcRef, lenRef);
    ++gStats.decodes;
    if (as != 33 && as != 34) {
        check(!a, "decode: an unknown version is refused");
        if (b) ++gStats.versions;
        return;
    }
    const bool fits = !m.sealed || m.payload.size() < cap;
    if (known) check(a == (nulls == 0 && m.opens && m.frame.size() <= 1024U && fits), "decode: the frame's model");
    if (a != b) {
        check(a && !b && m.cipher > 816U, "decode: the sides differ only on ciphertext past 816 bytes");
        ++gStats.longFrames;
    }
    if (!a) {
        check(mine == std::string(2048U, '\x5a') && rcMine == 0xDEADBEEFU && lenMine == 12345U,
              "decode: a refused frame writes nothing");
        return;
    }
    ++gStats.opened;
    if (known) {
        check(lenMine == m.payload.size() && mine.compare(0, lenMine, m.payload) == 0, "decode: the payload");
        check(noRc || rcMine == m.rc, "decode: the return code");
    }
    check(m.sealed ? mine[lenMine] == '\0' : mine[0] == '\x5a', "decode: the terminator, only after a payload");
    if (b) check(mine == ref && rcMine == rcRef && lenMine == lenRef, "decode: both sides open the same");
}

} // namespace tuyatest
