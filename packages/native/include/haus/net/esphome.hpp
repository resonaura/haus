/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Compact Protobuf varint codec and Noise_NNpsk0_25519_ChaChaPoly_SHA256 helpers for the
 * ESPHome Native API (haus/net/esphome.h). No heap, no exceptions, no RTTI.
 */

#pragma once

#include "haus/crypto/pairing.h"
#include "haus/crypto/sha256.hpp"
#include "haus/wire/le.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::esphome {

struct PbWriter {
    std::span<std::uint8_t> out;
    std::size_t pos = 0U;
    bool overflow = false;

    void byte(std::uint8_t b) {
        if (pos < out.size()) out[pos++] = b;
        else overflow = true;
    }
    void varint(std::uint64_t v) {
        do {
            auto b = static_cast<std::uint8_t>(v & 0x7fU);
            v >>= 7U;
            if (v != 0U) b |= 0x80U;
            byte(b);
        } while (v != 0U);
    }
    void fieldVarint(std::uint32_t field, std::uint64_t v) {
        varint((static_cast<std::uint64_t>(field) << 3U) | 0U);
        varint(v);
    }
    void fieldFixed32(std::uint32_t field, std::uint32_t v) {
        varint((static_cast<std::uint64_t>(field) << 3U) | 5U);
        byte(static_cast<std::uint8_t>(v & 0xffU));
        byte(static_cast<std::uint8_t>((v >> 8U) & 0xffU));
        byte(static_cast<std::uint8_t>((v >> 16U) & 0xffU));
        byte(static_cast<std::uint8_t>((v >> 24U) & 0xffU));
    }
    void fieldBytes(std::uint32_t field, std::span<const std::uint8_t> data) {
        varint((static_cast<std::uint64_t>(field) << 3U) | 2U);
        varint(data.size());
        if (pos <= out.size() && data.size() <= out.size() - pos) {
            if (!data.empty()) std::memcpy(out.data() + pos, data.data(), data.size());
            pos += data.size();
        } else {
            overflow = true;
        }
    }
    void fieldStr(std::uint32_t field, std::string_view s) {
        fieldBytes(field, std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(s.data()), s.size()));
    }
};

inline bool readVarint(std::span<const std::uint8_t> in, std::size_t &pos, std::uint64_t &out) {
    out = 0U;
    std::uint32_t shift = 0U;
    while (pos < in.size() && shift < 64U) {
        const std::uint8_t b = in[pos++];
        out |= static_cast<std::uint64_t>(b & 0x7fU) << shift;
        if ((b & 0x80U) == 0U) return true;
        shift += 7U;
    }
    return false;
}

/* Noise_NNpsk0_25519_ChaChaPoly_SHA256 symmetric state (Protocol Name = 35 bytes > 32 -> hashed). */
struct NoiseState {
    std::array<std::uint8_t, 32> ck{};
    std::array<std::uint8_t, 32> h{};
    std::array<std::uint8_t, 32> k{};
    std::uint64_t n = 0U;
    bool hasKey = false;

    void init(std::span<const std::uint8_t> prologue) {
        static constexpr char kProto[] = "Noise_NNpsk0_25519_ChaChaPoly_SHA256";
        crypto::sha256(std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(kProto), sizeof(kProto) - 1U),
                       h);
        ck = h;
        hasKey = false;
        n = 0U;
        mixHash(prologue);
    }

    void mixHash(std::span<const std::uint8_t> data) {
        haus_sha256_ctx_t ctx{};
        crypto::init(ctx);
        crypto::update(ctx, h);
        crypto::update(ctx, data);
        crypto::finish(ctx, h);
    }

    static void hmac256(std::span<const std::uint8_t> key, std::span<const std::uint8_t> data,
                        std::array<std::uint8_t, 32> &out) {
        haus_hmac_sha256_ctx_t ctx{};
        crypto::init(ctx, key);
        crypto::update(ctx, data);
        crypto::finish(ctx, out);
    }

    void hkdf2(std::span<const std::uint8_t> ikm, std::array<std::uint8_t, 32> &t1, std::array<std::uint8_t, 32> &t2) {
        std::array<std::uint8_t, 32> temp{};
        hmac256(ck, ikm, temp);
        const std::uint8_t one = 1U;
        hmac256(temp, std::span<const std::uint8_t>(&one, 1U), t1);
        std::array<std::uint8_t, 33> b2{};
        std::memcpy(b2.data(), t1.data(), 32U);
        b2[32] = 2U;
        hmac256(temp, b2, t2);
        crypto::zeroize(temp);
        crypto::zeroize(b2);
    }

    void mixKeyAndHash(std::span<const std::uint8_t> ikm) {
        std::array<std::uint8_t, 32> temp{}, t1{}, t2{}, t3{};
        hmac256(ck, ikm, temp);
        const std::uint8_t one = 1U;
        hmac256(temp, std::span<const std::uint8_t>(&one, 1U), t1);
        std::array<std::uint8_t, 33> b{};
        std::memcpy(b.data(), t1.data(), 32U);
        b[32] = 2U;
        hmac256(temp, b, t2);
        std::memcpy(b.data(), t2.data(), 32U);
        b[32] = 3U;
        hmac256(temp, b, t3);
        ck = t1;
        mixHash(t2);
        k = t3;
        n = 0U;
        hasKey = true;
        crypto::zeroize(temp);
        crypto::zeroize(t1);
        crypto::zeroize(t2);
        crypto::zeroize(t3);
        crypto::zeroize(b);
    }

    void mixKey(std::span<const std::uint8_t> ikm) {
        std::array<std::uint8_t, 32> t1{}, t2{};
        hkdf2(ikm, t1, t2);
        ck = t1;
        k = t2;
        n = 0U;
        hasKey = true;
        crypto::zeroize(t1);
        crypto::zeroize(t2);
    }

    static void makeNonce(std::uint64_t counter, std::uint8_t out[12]) {
        std::memset(out, 0, 12U);
        wire::put64(std::span<std::uint8_t>(out, 12U), 4U, counter);
    }

    bool encryptAndHash(std::span<const std::uint8_t> pt, std::uint8_t *outCtTag) {
        if (!hasKey) {
            if (!pt.empty()) std::memcpy(outCtTag, pt.data(), pt.size());
            mixHash(pt);
            return true;
        }
        std::uint8_t nonce[12]{};
        makeNonce(n++, nonce);
        if (!haus_hap_aead_encrypt(k.data(), nonce, h.data(), h.size(), pt.data(), pt.size(), outCtTag,
                                   outCtTag + pt.size()))
            return false;
        mixHash(std::span<const std::uint8_t>(outCtTag, pt.size() + 16U));
        return true;
    }

    bool decryptAndHash(std::span<const std::uint8_t> ctTag, std::uint8_t *outPt) {
        if (!hasKey) {
            if (!ctTag.empty()) std::memcpy(outPt, ctTag.data(), ctTag.size());
            mixHash(ctTag);
            return true;
        }
        if (ctTag.size() < 16U) return false;
        const std::size_t ptLen = ctTag.size() - 16U;
        std::uint8_t nonce[12]{};
        makeNonce(n++, nonce);
        if (!haus_hap_aead_decrypt(k.data(), nonce, h.data(), h.size(), ctTag.data(), ptLen, ctTag.data() + ptLen, outPt))
            return false;
        mixHash(ctTag);
        return true;
    }

    void split(std::uint8_t outTx[32], std::uint8_t outRx[32]) {
        std::array<std::uint8_t, 32> t1{}, t2{};
        hkdf2({}, t1, t2);
        std::memcpy(outTx, t1.data(), 32U);
        std::memcpy(outRx, t2.data(), 32U);
        crypto::zeroize(t1);
        crypto::zeroize(t2);
    }
};

} // namespace haus::esphome
