/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Log-structured authenticated & encrypted embedded domain record store (C++23).
 *
 * Crash-safe AEAD design (Wave 1 §5.1):
 * Every encrypted record draws a fresh 128-bit CSPRNG salt (`haus_platform_entropy`), stored in
 * the record payload, and derives a unique per-record ChaCha20-Poly1305 (key, nonce) pair via
 * HKDF-SHA256 bound to `(enc_key, trust_domain, kind, seq, salt)`. Both the 24-byte record
 * header and key bytes are bound into Poly1305 AAD. Consequently, interrupted flash writes,
 * reboots, compactions, rollbacks, restores, or delete/recreate cycles never reuse a (key, nonce)
 * pair.
 */

#pragma once

#include "haus/crypto/pairing.h"
#include "haus/crypto/secure.hpp"
#include "haus/crypto/sha256.hpp"
#include "haus/platform/entropy.h"
#include "haus/storage/domain.h"
#include "haus/wire/le.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::storage::domain {

struct ScratchBuf {
    std::uint8_t *ptr = nullptr;
    std::size_t len = 0U;
    explicit ScratchBuf(std::size_t n) : ptr(static_cast<std::uint8_t *>(std::calloc(1U, n))), len(ptr ? n : 0U) {}
    ~ScratchBuf() {
        if (ptr != nullptr) {
            haus::crypto::zeroize(std::span<std::uint8_t>(ptr, len));
            std::free(ptr);
        }
    }
    ScratchBuf(const ScratchBuf &) = delete;
    ScratchBuf &operator=(const ScratchBuf &) = delete;
    std::uint8_t *data() const { return ptr; }
    std::size_t size() const { return len; }
    explicit operator bool() const { return ptr != nullptr; }
};

/** Uses stack storage for <= 256 B records and exact-sized heap only for larger ones; always zeroizes. */
struct RecordScratch {
    static constexpr std::size_t kInlineMax = 256U;
    std::array<std::uint8_t, kInlineMax> small{};
    std::uint8_t *heap = nullptr;
    std::size_t len = 0U;
    explicit RecordScratch(std::size_t n, decltype(&std::calloc) allocate = &std::calloc) : len(n) {
        if (n > kInlineMax) heap = static_cast<std::uint8_t *>(allocate(1U, n));
    }
    ~RecordScratch() {
        if (heap != nullptr) {
            haus::crypto::zeroize(std::span<std::uint8_t>(heap, len));
            std::free(heap);
        } else if (len > 0U && len <= kInlineMax) {
            haus::crypto::zeroize(std::span<std::uint8_t>(small.data(), len));
        }
    }
    RecordScratch(const RecordScratch &) = delete;
    RecordScratch &operator=(const RecordScratch &) = delete;
    std::uint8_t *data() { return len > kInlineMax ? heap : small.data(); }
    std::size_t size() const { return *this ? len : 0U; }
    explicit operator bool() const { return len <= kInlineMax || heap != nullptr; }
};

inline constexpr std::uint8_t kFlagTombstone = 1U << 0;
inline constexpr std::uint8_t kFlagEncrypted = 1U << 1;
inline constexpr std::uint8_t kFlagProd = 1U << 2;
inline constexpr std::size_t kBackupHeaderBytes = 11U;
inline constexpr std::size_t kBackupOverhead = kBackupHeaderBytes + HAUS_DOMAIN_SALT_BYTES + 16U;

struct Header {
    std::uint32_t magic = HAUS_DOMAIN_MAGIC;
    std::uint16_t schema = HAUS_DOMAIN_SCHEMA_VERSION;
    std::uint16_t flags = 0U;
    std::uint64_t seq = 0U;
    std::uint8_t kind = 0U;
    std::uint8_t keyLen = 0U;
    std::uint16_t wireLen = 0U;
    std::uint32_t reserved = 0U;
};

constexpr std::uint32_t fnv1a(std::uint8_t kind, std::string_view key) {
    std::uint32_t h = 2166136261U ^ static_cast<std::uint32_t>(kind);
    h *= 16777619U;
    for (const char c : key) {
        h ^= static_cast<std::uint8_t>(c);
        h *= 16777619U;
    }
    return h;
}

constexpr void packHeader(const Header &h, std::span<std::uint8_t, HAUS_DOMAIN_HEADER_BYTES> out) {
    wire::put32(out, 0U, h.magic);
    wire::put16(out, 4U, h.schema);
    wire::put16(out, 6U, h.flags);
    wire::put64(out, 8U, h.seq);
    out[16] = h.kind;
    out[17] = h.keyLen;
    wire::put16(out, 18U, h.wireLen);
    wire::put32(out, 20U, h.reserved);
}

constexpr bool unpackHeaderAnySchema(std::span<const std::uint8_t, HAUS_DOMAIN_HEADER_BYTES> in, Header &out) {
    out.magic = wire::get32(in, 0U);
    out.schema = wire::get16(in, 4U);
    out.flags = wire::get16(in, 6U);
    out.seq = wire::get64(in, 8U);
    out.kind = in[16];
    out.keyLen = in[17];
    out.wireLen = wire::get16(in, 18U);
    out.reserved = wire::get32(in, 20U);
    return out.magic == HAUS_DOMAIN_MAGIC && out.schema >= 1U && out.keyLen >= 1U &&
           out.keyLen <= HAUS_DOMAIN_MAX_KEY && out.wireLen <= HAUS_DOMAIN_MAX_VAL + HAUS_DOMAIN_AEAD_OVERHEAD &&
           out.seq >= 1U;
}

constexpr bool unpackHeader(std::span<const std::uint8_t, HAUS_DOMAIN_HEADER_BYTES> in, Header &out) {
    return unpackHeaderAnySchema(in, out) && out.schema == HAUS_DOMAIN_SCHEMA_VERSION;
}

constexpr std::size_t align4(std::size_t n) { return (n + 3U) & ~std::size_t{3U}; }

constexpr std::size_t recordWireSize(std::size_t keyLen, std::size_t wireValLen) {
    return align4(HAUS_DOMAIN_HEADER_BYTES + keyLen + wireValLen + HAUS_DOMAIN_TRAILER_BYTES);
}

constexpr bool validKey(std::string_view key) {
    if (key.empty() || key.size() > HAUS_DOMAIN_MAX_KEY) return false;
    for (const char c : key)
        if (static_cast<unsigned char>(c) < 0x20U || c == 0x7f) return false;
    return true;
}

inline void deriveKeys(haus_trust_domain_t domain, const std::uint8_t master[HAUS_TRUST_KEY_BYTES],
                       std::uint8_t authOut[HAUS_TRUST_KEY_BYTES], std::uint8_t encOut[HAUS_TRUST_KEY_BYTES]) {
    const std::uint8_t dom[1] = {static_cast<std::uint8_t>(domain)};
    constexpr char kAuthInfo[] = "haus.domain.auth.v2";
    constexpr char kEncInfo[] = "haus.domain.enc.v2";
    haus_hkdf_sha256(dom, 1U, master, HAUS_TRUST_KEY_BYTES, reinterpret_cast<const std::uint8_t *>(kAuthInfo),
                     sizeof(kAuthInfo) - 1U, authOut, HAUS_TRUST_KEY_BYTES);
    haus_hkdf_sha256(dom, 1U, master, HAUS_TRUST_KEY_BYTES, reinterpret_cast<const std::uint8_t *>(kEncInfo),
                     sizeof(kEncInfo) - 1U, encOut, HAUS_TRUST_KEY_BYTES);
}

/** Derives a unique per-record (32B key, 12B nonce) from a 16B CSPRNG salt + header context. */
inline void deriveRecordCipher(const std::uint8_t encKey[HAUS_TRUST_KEY_BYTES], haus_trust_domain_t domain,
                               std::uint8_t kind, std::uint64_t seq, const std::uint8_t salt[HAUS_DOMAIN_SALT_BYTES],
                               std::uint8_t recKeyOut[32], std::uint8_t recNonceOut[12]) {
    std::array<std::uint8_t, 28> info{};
    constexpr char kTag[] = "haus.domain.rec.v2";
    std::memcpy(info.data(), kTag, 18U);
    info[18] = static_cast<std::uint8_t>(domain);
    info[19] = kind;
    wire::put64(info, 20U, seq);
    std::array<std::uint8_t, 44> okm{};
    haus_hkdf_sha256(salt, HAUS_DOMAIN_SALT_BYTES, encKey, HAUS_TRUST_KEY_BYTES, info.data(), info.size(), okm.data(),
                     okm.size());
    std::memcpy(recKeyOut, okm.data(), 32U);
    std::memcpy(recNonceOut, okm.data() + 32U, 12U);
    haus::crypto::zeroize(okm);
}

/** Derives a unique per-backup (32B key, 12B nonce) from a 16B CSPRNG salt + trust domain. */
inline void deriveBackupCipher(const std::uint8_t encKey[HAUS_TRUST_KEY_BYTES], haus_trust_domain_t domain,
                               const std::uint8_t salt[HAUS_DOMAIN_SALT_BYTES], std::uint8_t keyOut[32],
                               std::uint8_t nonceOut[12]) {
    std::array<std::uint8_t, 22> info{};
    constexpr char kTag[] = "haus.domain.backup.v2";
    std::memcpy(info.data(), kTag, 21U);
    info[21] = static_cast<std::uint8_t>(domain);
    std::array<std::uint8_t, 44> okm{};
    haus_hkdf_sha256(salt, HAUS_DOMAIN_SALT_BYTES, encKey, HAUS_TRUST_KEY_BYTES, info.data(), info.size(), okm.data(),
                     okm.size());
    std::memcpy(keyOut, okm.data(), 32U);
    std::memcpy(nonceOut, okm.data() + 32U, 12U);
    haus::crypto::zeroize(okm);
}

inline void computeMac(const std::uint8_t authKey[HAUS_TRUST_KEY_BYTES], haus_trust_domain_t domain,
                       std::span<const std::uint8_t, HAUS_DOMAIN_HEADER_BYTES> hdr,
                       std::span<const std::uint8_t> key, std::span<const std::uint8_t> wireVal,
                       std::span<std::uint8_t, HAUS_SHA256_BYTES> out) {
    const std::uint8_t dom[1] = {static_cast<std::uint8_t>(domain)};
    haus_hmac_sha256_ctx_t ctx{};
    haus::crypto::init(ctx, std::span<const std::uint8_t>(authKey, HAUS_TRUST_KEY_BYTES));
    haus::crypto::update(ctx, dom);
    haus::crypto::update(ctx, hdr);
    haus::crypto::update(ctx, key);
    haus::crypto::update(ctx, wireVal);
    haus::crypto::finish(ctx, out);
}

/** Reads and authenticates one flash record at `offset`; returns aligned wire size or 0 on fault/blank. */
inline std::size_t readAndVerify(const haus_domain_store_t &s, std::uint32_t offset, Header &hdr,
                                 char keyOut[HAUS_DOMAIN_MAX_KEY + 1U], std::uint8_t *valOut, std::size_t valCap,
                                 std::size_t *valLenOut, bool *wasErased, std::uint64_t *tornSeqOut = nullptr,
                                 bool *ioFailure = nullptr, bool *schemaMismatch = nullptr) {
    const auto failed = [&]() -> std::size_t {
        if (ioFailure) *ioFailure = true;
        return 0U;
    };
    if (wasErased != nullptr) *wasErased = false;
    if (tornSeqOut != nullptr) *tornSeqOut = 0U;
    if (schemaMismatch != nullptr) *schemaMismatch = false;
    if (offset + HAUS_DOMAIN_HEADER_BYTES > s.flash.sector_count * s.flash.sector_size) return 0U;
    std::array<std::uint8_t, HAUS_DOMAIN_HEADER_BYTES> rawHdr{};
    if (!s.flash.read(s.flash.ctx, offset, rawHdr.data(), rawHdr.size())) return failed();
    bool allFf = true;
    for (const std::uint8_t b : rawHdr) allFf = allFf && (b == 0xffU);
    if (allFf) {
        if (wasErased != nullptr) *wasErased = true;
        return 0U;
    }
    if (!unpackHeaderAnySchema(rawHdr, hdr)) return 0U;
    if (tornSeqOut != nullptr) *tornSeqOut = hdr.seq;
    const std::size_t need = recordWireSize(hdr.keyLen, hdr.wireLen);
    const std::uint32_t secEnd = ((offset / s.flash.sector_size) + 1U) * s.flash.sector_size;
    if (offset + need > secEnd) return 0U;

    std::array<std::uint8_t, HAUS_DOMAIN_MAX_KEY> keyBuf{};
    RecordScratch wireBuf(hdr.wireLen);
    if (!wireBuf) return failed();
    std::array<std::uint8_t, HAUS_DOMAIN_TRAILER_BYTES> trailer{};
    const std::uint32_t keyOff = offset + HAUS_DOMAIN_HEADER_BYTES;
    const std::uint32_t valOff = keyOff + hdr.keyLen;
    const std::uint32_t trOff = valOff + hdr.wireLen;
    if (!s.flash.read(s.flash.ctx, keyOff, keyBuf.data(), hdr.keyLen) ||
        (hdr.wireLen > 0U && !s.flash.read(s.flash.ctx, valOff, wireBuf.data(), hdr.wireLen)) ||
        !s.flash.read(s.flash.ctx, trOff, trailer.data(), trailer.size())) {
        return failed();
    }
    std::array<std::uint8_t, HAUS_SHA256_BYTES> expected{};
    computeMac(s.auth_key, s.domain, rawHdr, std::span<const std::uint8_t>(keyBuf.data(), hdr.keyLen),
               std::span<const std::uint8_t>(wireBuf.data(), hdr.wireLen), expected);
    if (haus::wire::get32(trailer, 32U) != HAUS_DOMAIN_COMMIT ||
        !haus::crypto::equal(expected, std::span<const std::uint8_t>(trailer.data(), HAUS_SHA256_BYTES)) ||
        !validKey(std::string_view(reinterpret_cast<const char *>(keyBuf.data()), hdr.keyLen))) {
        return 0U;
    }
    // An authenticated record from an incompatible (newer or unsupported) schema must never be
    // silently skipped as corruption; fail closed with HAUS_STORE_ERR_SCHEMA to protect user data.
    if (hdr.schema != HAUS_DOMAIN_SCHEMA_VERSION) {
        if (schemaMismatch != nullptr) *schemaMismatch = true;
        return 0U;
    }
    if (keyOut != nullptr) {
        std::memcpy(keyOut, keyBuf.data(), hdr.keyLen);
        keyOut[hdr.keyLen] = '\0';
    }
    const bool enc = (hdr.flags & kFlagEncrypted) != 0U;
    const bool tomb = (hdr.flags & kFlagTombstone) != 0U;
    std::size_t plainLen = hdr.wireLen;
    if (!tomb && enc) {
        if (hdr.wireLen < HAUS_DOMAIN_AEAD_OVERHEAD) return 0U;
        plainLen = hdr.wireLen - HAUS_DOMAIN_AEAD_OVERHEAD;
        if (valOut != nullptr) {
            std::array<std::uint8_t, HAUS_DOMAIN_HEADER_BYTES + HAUS_DOMAIN_MAX_KEY> aad{};
            std::memcpy(aad.data(), rawHdr.data(), rawHdr.size());
            std::memcpy(aad.data() + rawHdr.size(), keyBuf.data(), hdr.keyLen);
            std::array<std::uint8_t, 32> recKey{};
            std::array<std::uint8_t, 12> recNonce{};
            deriveRecordCipher(s.enc_key, s.domain, hdr.kind, hdr.seq, wireBuf.data(), recKey.data(), recNonce.data());
            const bool ok = plainLen <= valCap &&
                            haus_hap_aead_decrypt(recKey.data(), recNonce.data(), aad.data(),
                                                  rawHdr.size() + hdr.keyLen, wireBuf.data() + HAUS_DOMAIN_SALT_BYTES,
                                                  plainLen, wireBuf.data() + HAUS_DOMAIN_SALT_BYTES + plainLen, valOut);
            haus::crypto::zeroize(recKey);
            haus::crypto::zeroize(recNonce);
            if (!ok) {
                haus::crypto::zeroize(std::span<std::uint8_t>(valOut, valCap));
                return 0U;
            }
        }
    } else if (!tomb && valOut != nullptr) {
        if (plainLen > valCap) return 0U;
        if (plainLen > 0U) std::memcpy(valOut, wireBuf.data(), plainLen);
    }
    if (valLenOut != nullptr) *valLenOut = tomb ? 0U : plainLen;
    return need;
}

} // namespace haus::storage::domain
