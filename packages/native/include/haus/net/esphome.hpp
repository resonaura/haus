/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Compact Protobuf varint codec, entity/state decoders, and Noise_NNpsk0_25519_ChaChaPoly_SHA256
 * helpers for the ESPHome Native API (haus/net/esphome.h). Zero exceptions/RTTI; zeroizes keys.
 */

#pragma once

#include "haus/crypto/pairing.h"
#include "haus/crypto/secure.hpp"
#include "haus/crypto/sha256.hpp"
#include "haus/matter/caps.hpp"
#include "haus/net/esphome.h"
#include "haus/wire/le.hpp"

#include <array>
#include <cmath>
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
    void fieldFloat(std::uint32_t field, float fv) {
        std::uint32_t bits = 0U;
        std::memcpy(&bits, &fv, sizeof bits);
        fieldFixed32(field, bits);
    }
    void fieldBytes(std::uint32_t field, std::span<const std::uint8_t> data) {
        varint((static_cast<std::uint64_t>(field) << 3U) | 2U);
        varint(data.size());
        if (pos <= out.size() && data.size() <= out.size() - pos) {
            if (!data.empty()) std::memcpy(out.data() + pos, data.data(), data.size());
            pos += data.size();
        } else overflow = true;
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

inline void copyPbStr(char *dst, std::size_t cap, std::span<const std::uint8_t> src) {
    std::memset(dst, 0, cap);
    if (cap < 2U) return;
    const std::size_t n = src.size() < cap - 1U ? src.size() : cap - 1U;
    if (n > 0U) std::memcpy(dst, src.data(), n);
}

inline float bitsToFloat(std::uint32_t u) {
    float f = 0.0F;
    std::memcpy(&f, &u, sizeof f);
    return f;
}

inline std::int32_t clampFloatToI32(float v, float lo, float hi) {
    if (!std::isfinite(v)) return 0;
    if (v < lo) v = lo;
    if (v > hi) v = hi;
    return static_cast<std::int32_t>(v >= 0.0F ? v + 0.5F : v - 0.5F);
}

inline bool decodeListEntity(std::uint32_t msgType, std::span<const std::uint8_t> pb, haus_esphome_entity_t &ent) {
    std::memset(&ent, 0, sizeof ent);
    switch (msgType) {
    case HAUS_ESPHOME_MSG_LIST_BINARY_SENSOR: ent.kind = HAUS_ESPHOME_ENT_BINARY_SENSOR; ent.cap_mask = matter::kCapContact; break;
    case HAUS_ESPHOME_MSG_LIST_COVER: ent.kind = HAUS_ESPHOME_ENT_COVER; ent.cap_mask = matter::kCapCover; break;
    case HAUS_ESPHOME_MSG_LIST_FAN: ent.kind = HAUS_ESPHOME_ENT_FAN; ent.cap_mask = matter::kCapOnOff | matter::kCapFan; break;
    case HAUS_ESPHOME_MSG_LIST_LIGHT: ent.kind = HAUS_ESPHOME_ENT_LIGHT; ent.cap_mask = matter::kCapOnOff | matter::kCapLevel; break;
    case HAUS_ESPHOME_MSG_LIST_SENSOR: ent.kind = HAUS_ESPHOME_ENT_SENSOR; ent.cap_mask = matter::kCapTemp; break;
    case HAUS_ESPHOME_MSG_LIST_SWITCH: ent.kind = HAUS_ESPHOME_ENT_SWITCH; ent.cap_mask = matter::kCapOnOff; break;
    case HAUS_ESPHOME_MSG_LIST_TEXT_SENSOR: ent.kind = HAUS_ESPHOME_ENT_TEXT_SENSOR; break;
    case HAUS_ESPHOME_MSG_LIST_CLIMATE: ent.kind = HAUS_ESPHOME_ENT_CLIMATE; ent.cap_mask = matter::kCapThermostat; break;
    case HAUS_ESPHOME_MSG_LIST_LOCK: ent.kind = HAUS_ESPHOME_ENT_LOCK; ent.cap_mask = matter::kCapLock; break;
    case HAUS_ESPHOME_MSG_LIST_BUTTON: ent.kind = HAUS_ESPHOME_ENT_BUTTON; break;
    case HAUS_ESPHOME_MSG_LIST_TEXT: ent.kind = HAUS_ESPHOME_ENT_TEXT; break;
    case HAUS_ESPHOME_MSG_LIST_CAMERA: ent.kind = HAUS_ESPHOME_ENT_CAMERA; return true;
    default: return false;
    }
    std::size_t pos = 0U;
    while (pos < pb.size()) {
        std::uint64_t tag = 0U;
        if (!readVarint(pb, pos, tag)) break;
        const std::uint32_t f = static_cast<std::uint32_t>(tag >> 3U), w = static_cast<std::uint32_t>(tag & 7U);
        if (w == 0U) {
            std::uint64_t v = 0U;
            if (!readVarint(pb, pos, v)) break;
            if (msgType == HAUS_ESPHOME_MSG_LIST_LIGHT && f == 12U && (v & 0x0CU) != 0U)
                ent.cap_mask |= matter::kCapColorTemp;
        } else if (w == 5U && pos + 4U <= pb.size()) {
            const std::uint32_t v = wire::get32(pb, pos);
            pos += 4U;
            if (f == 2U) ent.key = v;
        } else if (w == 2U) {
            std::uint64_t len = 0U;
            if (!readVarint(pb, pos, len) || len > pb.size() - pos) break;
            const auto sl = pb.subspan(pos, static_cast<std::size_t>(len));
            pos += static_cast<std::size_t>(len);
            if (f == 1U) copyPbStr(ent.object_id, sizeof ent.object_id, sl);
            else if (f == 3U) copyPbStr(ent.name, sizeof ent.name, sl);
        } else if (w == 1U && pos + 8U <= pb.size()) pos += 8U;
        else break;
    }
    return ent.key != 0U;
}

inline bool decodeStateEvent(std::uint32_t msgType, std::span<const std::uint8_t> pb, haus_esphome_event_t &out) {
    std::memset(&out, 0, sizeof out);
    out.msg_type = msgType;
    std::size_t pos = 0U;
    while (pos < pb.size()) {
        std::uint64_t tag = 0U;
        if (!readVarint(pb, pos, tag)) break;
        const std::uint32_t f = static_cast<std::uint32_t>(tag >> 3U), w = static_cast<std::uint32_t>(tag & 7U);
        if (w == 5U && pos + 4U <= pb.size()) {
            const std::uint32_t v = wire::get32(pb, pos);
            pos += 4U;
            if (f == 1U) out.entity_key = v;
            else if (msgType == HAUS_ESPHOME_MSG_LIGHT_STATE && f == 3U) {
                out.value_i32 = clampFloatToI32(bitsToFloat(v) * 255.0F, 0.0F, 255.0F); out.has_value = true;
            } else if (msgType == HAUS_ESPHOME_MSG_LIGHT_STATE && f == 7U) {
                const float mir = bitsToFloat(v);
                if (std::isfinite(mir) && mir >= 100.0F && mir <= 1000.0F) {
                    out.value2_i32 = clampFloatToI32(1000000.0F / mir, 1500.0F, 9000.0F); out.has_value2 = true;
                }
            } else if (msgType == HAUS_ESPHOME_MSG_COVER_STATE && f == 3U) {
                out.value_i32 = clampFloatToI32(bitsToFloat(v) * 100.0F, 0.0F, 100.0F); out.has_value = true;
            } else if (msgType == HAUS_ESPHOME_MSG_SENSOR_STATE && f == 2U) {
                out.value_i32 = clampFloatToI32(bitsToFloat(v) * 100.0F, -1000000.0F, 1000000.0F); out.has_value = true;
            } else if (msgType == HAUS_ESPHOME_MSG_CLIMATE_STATE && f == 3U) {
                out.value_i32 = clampFloatToI32(bitsToFloat(v) * 100.0F, -4000.0F, 10000.0F); out.has_value = true;
            } else if (msgType == HAUS_ESPHOME_MSG_CLIMATE_STATE && f == 4U) {
                out.value2_i32 = clampFloatToI32(bitsToFloat(v) * 100.0F, 500.0F, 3500.0F); out.has_value2 = true;
            }
        } else if (w == 0U) {
            std::uint64_t v = 0U;
            if (!readVarint(pb, pos, v)) break;
            if (f == 2U && (msgType == HAUS_ESPHOME_MSG_SWITCH_STATE || msgType == HAUS_ESPHOME_MSG_LIGHT_STATE ||
                            msgType == HAUS_ESPHOME_MSG_BINARY_SENSOR_STATE || msgType == HAUS_ESPHOME_MSG_FAN_STATE))
                out.state_bool = v != 0U;
            else if (msgType == HAUS_ESPHOME_MSG_LOCK_STATE && f == 2U) { out.value_i32 = static_cast<std::int32_t>(v); out.state_bool = v == 1U; out.has_value = true; }
            else if (msgType == HAUS_ESPHOME_MSG_CLIMATE_STATE && f == 2U) out.mode_i32 = static_cast<std::int32_t>(v);
            else if (msgType == HAUS_ESPHOME_MSG_FAN_STATE && f == 6U) { out.value_i32 = static_cast<std::int32_t>(v); out.has_value = true; }
            else if (f == 3U && (msgType == HAUS_ESPHOME_MSG_SENSOR_STATE || msgType == HAUS_ESPHOME_MSG_TEXT_SENSOR_STATE ||
                                 msgType == HAUS_ESPHOME_MSG_BINARY_SENSOR_STATE || msgType == HAUS_ESPHOME_MSG_TEXT_STATE))
                out.missing_state = v != 0U;
        } else if (w == 2U) {
            std::uint64_t len = 0U;
            if (!readVarint(pb, pos, len) || len > pb.size() - pos) break;
            if (f == 2U && (msgType == HAUS_ESPHOME_MSG_TEXT_SENSOR_STATE || msgType == HAUS_ESPHOME_MSG_TEXT_STATE))
                copyPbStr(out.text, sizeof out.text, pb.subspan(pos, static_cast<std::size_t>(len)));
            pos += static_cast<std::size_t>(len);
        } else if (w == 1U && pos + 8U <= pb.size()) pos += 8U;
        else break;
    }
    switch (msgType) {
    case HAUS_ESPHOME_MSG_BINARY_SENSOR_STATE:
    case HAUS_ESPHOME_MSG_COVER_STATE:
    case HAUS_ESPHOME_MSG_FAN_STATE:
    case HAUS_ESPHOME_MSG_LIGHT_STATE:
    case HAUS_ESPHOME_MSG_SENSOR_STATE:
    case HAUS_ESPHOME_MSG_SWITCH_STATE:
    case HAUS_ESPHOME_MSG_TEXT_SENSOR_STATE:
    case HAUS_ESPHOME_MSG_CLIMATE_STATE:
    case HAUS_ESPHOME_MSG_LOCK_STATE:
    case HAUS_ESPHOME_MSG_TEXT_STATE: return !out.missing_state;
    default: return false;
    }
}

/* Noise_NNpsk0_25519_ChaChaPoly_SHA256 symmetric state (auto-zeroizes on scope exit). */
struct NoiseState {
    std::array<std::uint8_t, 32> ck{}, h{}, k{};
    std::uint64_t n = 0U;
    bool hasKey = false;
    ~NoiseState() { crypto::zeroize(ck); crypto::zeroize(h); crypto::zeroize(k); }

    void init(std::span<const std::uint8_t> prologue) {
        static constexpr char kProto[] = "Noise_NNpsk0_25519_ChaChaPoly_SHA256";
        crypto::sha256(std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(kProto), sizeof(kProto) - 1U), h);
        ck = h; hasKey = false; n = 0U;
        mixHash(prologue);
    }
    void mixHash(std::span<const std::uint8_t> data) {
        haus_sha256_ctx_t ctx{};
        crypto::init(ctx); crypto::update(ctx, h); crypto::update(ctx, data); crypto::finish(ctx, h);
    }
    static void hmac256(std::span<const std::uint8_t> key, std::span<const std::uint8_t> data, std::array<std::uint8_t, 32> &out) {
        haus_hmac_sha256_ctx_t ctx{};
        crypto::init(ctx, key); crypto::update(ctx, data); crypto::finish(ctx, out);
    }
    void hkdf2(std::span<const std::uint8_t> ikm, std::array<std::uint8_t, 32> &t1, std::array<std::uint8_t, 32> &t2) {
        std::array<std::uint8_t, 32> temp{};
        hmac256(ck, ikm, temp);
        const std::uint8_t one = 1U;
        hmac256(temp, std::span<const std::uint8_t>(&one, 1U), t1);
        std::array<std::uint8_t, 33> b2{};
        std::memcpy(b2.data(), t1.data(), 32U); b2[32] = 2U;
        hmac256(temp, b2, t2);
        crypto::zeroize(temp); crypto::zeroize(b2);
    }
    void mixKeyAndHash(std::span<const std::uint8_t> ikm) {
        std::array<std::uint8_t, 32> temp{}, t1{}, t2{}, t3{};
        hmac256(ck, ikm, temp);
        const std::uint8_t one = 1U;
        hmac256(temp, std::span<const std::uint8_t>(&one, 1U), t1);
        std::array<std::uint8_t, 33> b{};
        std::memcpy(b.data(), t1.data(), 32U); b[32] = 2U; hmac256(temp, b, t2);
        std::memcpy(b.data(), t2.data(), 32U); b[32] = 3U; hmac256(temp, b, t3);
        ck = t1; mixHash(t2); k = t3; n = 0U; hasKey = true;
        crypto::zeroize(temp); crypto::zeroize(t1); crypto::zeroize(t2); crypto::zeroize(t3); crypto::zeroize(b);
    }
    void mixKey(std::span<const std::uint8_t> ikm) {
        std::array<std::uint8_t, 32> t1{}, t2{};
        hkdf2(ikm, t1, t2);
        ck = t1; k = t2; n = 0U; hasKey = true;
        crypto::zeroize(t1); crypto::zeroize(t2);
    }
    static void makeNonce(std::uint64_t counter, std::uint8_t out[12]) {
        std::memset(out, 0, 12U);
        wire::put64(std::span<std::uint8_t>(out, 12U), 4U, counter);
    }
    bool encryptAndHash(std::span<const std::uint8_t> pt, std::uint8_t *outCtTag) {
        if (!hasKey) { if (!pt.empty()) std::memcpy(outCtTag, pt.data(), pt.size()); mixHash(pt); return true; }
        std::uint8_t nonce[12]{}; makeNonce(n++, nonce);
        if (!haus_hap_aead_encrypt(k.data(), nonce, h.data(), h.size(), pt.data(), pt.size(), outCtTag, outCtTag + pt.size()))
            return false;
        mixHash(std::span<const std::uint8_t>(outCtTag, pt.size() + 16U));
        return true;
    }
    bool decryptAndHash(std::span<const std::uint8_t> ctTag, std::uint8_t *outPt) {
        if (!hasKey) { if (!ctTag.empty()) std::memcpy(outPt, ctTag.data(), ctTag.size()); mixHash(ctTag); return true; }
        if (ctTag.size() < 16U) return false;
        const std::size_t ptLen = ctTag.size() - 16U;
        std::uint8_t nonce[12]{}; makeNonce(n++, nonce);
        if (!haus_hap_aead_decrypt(k.data(), nonce, h.data(), h.size(), ctTag.data(), ptLen, ctTag.data() + ptLen, outPt))
            return false;
        mixHash(ctTag);
        return true;
    }
    void split(std::uint8_t outTx[32], std::uint8_t outRx[32]) {
        std::array<std::uint8_t, 32> t1{}, t2{};
        hkdf2({}, t1, t2);
        std::memcpy(outTx, t1.data(), 32U); std::memcpy(outRx, t2.data(), 32U);
        crypto::zeroize(t1); crypto::zeroize(t2);
    }
};

} // namespace haus::esphome
