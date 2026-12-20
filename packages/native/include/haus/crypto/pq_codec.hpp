/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * SPKI DER/PEM codec, Base64, transcript field hashing, and streaming JSON string scanner
 * for HAUS hybrid post-quantum pairing (`haus-pq-v1`, Phase 78 A16).
 */

#pragma once

#include "haus/crypto/secure.hpp"
#include "haus/crypto/sha256.h"

#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::pq_codec {

inline constexpr std::string_view kSuiteId = "haus-pq-v1:x25519+mlkem768:ed25519+mldsa65";

// Exact ASN.1 SPKI DER prefixes matching Node.js / OpenSSL 3.5+ / RFC 9881.
inline constexpr std::uint8_t kSpkiX25519[12] = {0x30, 0x2a, 0x30, 0x05, 0x06, 0x03,
                                                 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00};
inline constexpr std::uint8_t kSpkiEd25519[12] = {0x30, 0x2a, 0x30, 0x05, 0x06, 0x03,
                                                  0x2b, 0x65, 0x70, 0x03, 0x21, 0x00};
inline constexpr std::uint8_t kSpkiMlkem768[22] = {0x30, 0x82, 0x04, 0xb2, 0x30, 0x0b, 0x06, 0x09,
                                                   0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x04,
                                                   0x02, 0x03, 0x82, 0x04, 0xa1, 0x00};
inline constexpr std::uint8_t kSpkiMldsa65[22] = {0x30, 0x82, 0x07, 0xb2, 0x30, 0x0b, 0x06, 0x09,
                                                  0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03,
                                                  0x12, 0x03, 0x82, 0x07, 0xa1, 0x00};

inline constexpr char kB64Alpha[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

inline int b64Val(char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return 26 + (c - 'a');
    if (c >= '0' && c <= '9') return 52 + (c - '0');
    return c == '+' ? 62 : c == '/' ? 63 : -1;
}

inline bool b64Encode(std::span<const std::uint8_t> in, char *out, std::size_t cap, std::size_t &outLen, bool wrap64) {
    if (out == nullptr || cap == 0U) return false;
    std::size_t w = 0U, col = 0U;
    auto emit = [&](char ch) -> bool {
        if (w + 1U >= cap) return false;
        out[w++] = ch;
        if (wrap64 && ++col == 64U) {
            if (w + 1U >= cap) return false;
            out[w++] = '\n';
            col = 0U;
        }
        return true;
    };
    for (std::size_t i = 0U; i < in.size(); i += 3U) {
        const std::uint32_t b0 = in[i];
        const bool has1 = (i + 1U) < in.size(), has2 = (i + 2U) < in.size();
        const std::uint32_t v = (b0 << 16U) | ((has1 ? static_cast<std::uint32_t>(in[i + 1U]) : 0U) << 8U) |
                                (has2 ? static_cast<std::uint32_t>(in[i + 2U]) : 0U);
        if (!emit(kB64Alpha[(v >> 18U) & 63U]) || !emit(kB64Alpha[(v >> 12U) & 63U]) ||
            !emit(has1 ? kB64Alpha[(v >> 6U) & 63U] : '=') || !emit(has2 ? kB64Alpha[v & 63U] : '='))
            return false;
    }
    if (wrap64 && col != 0U) {
        if (w + 1U >= cap) return false;
        out[w++] = '\n';
    }
    out[w] = '\0';
    outLen = w;
    return true;
}

inline bool b64Decode(std::string_view in, std::uint8_t *out, std::size_t cap, std::size_t &outLen, bool allowWs) {
    std::size_t w = 0U;
    int vals[4]{}, count = 0, pad = 0;
    bool done = false;
    for (const char c : in) {
        if (allowWs && (c == '\n' || c == '\r' || c == ' ' || c == '\t')) continue;
        if (done) return false;
        if (c == '=') {
            if (count < 2) return false;
            vals[count++] = 0;
            ++pad;
        } else {
            if (pad != 0) return false;
            const int v = b64Val(c);
            if (v < 0) return false;
            vals[count++] = v;
        }
        if (count == 4) {
            if ((pad == 1 && (vals[2] & 3) != 0) || (pad == 2 && (vals[1] & 15) != 0)) return false;
            const std::uint32_t t = (static_cast<std::uint32_t>(vals[0]) << 18U) |
                                    (static_cast<std::uint32_t>(vals[1]) << 12U) |
                                    (static_cast<std::uint32_t>(vals[2]) << 6U) | static_cast<std::uint32_t>(vals[3]);
            if (w >= cap) return false;
            out[w++] = static_cast<std::uint8_t>((t >> 16U) & 0xffU);
            if (pad < 2) {
                if (w >= cap) return false;
                out[w++] = static_cast<std::uint8_t>((t >> 8U) & 0xffU);
            }
            if (pad == 0) {
                if (w >= cap) return false;
                out[w++] = static_cast<std::uint8_t>(t & 0xffU);
            }
            count = 0;
            if (pad != 0) done = true;
        }
    }
    if (count != 0) return false;
    outLen = w;
    return true;
}

inline bool encodeSpkiPem(std::span<const std::uint8_t> prefix, std::span<const std::uint8_t> raw, char *out,
                          std::size_t cap, std::size_t &outLen) {
    constexpr std::string_view kHead = "-----BEGIN PUBLIC KEY-----\n";
    constexpr std::string_view kFoot = "-----END PUBLIC KEY-----\n";
    const std::size_t derLen = prefix.size() + raw.size();
    auto *der = static_cast<std::uint8_t *>(std::malloc(derLen));
    if (der == nullptr) return false;
    std::memcpy(der, prefix.data(), prefix.size());
    std::memcpy(der + prefix.size(), raw.data(), raw.size());
    bool ok = cap > kHead.size() + kFoot.size() + 4U;
    std::size_t bodyLen = 0U;
    if (ok) {
        std::memcpy(out, kHead.data(), kHead.size());
        ok = b64Encode(std::span<const std::uint8_t>(der, derLen), out + kHead.size(),
                       cap - kHead.size() - kFoot.size(), bodyLen, true);
        if (ok) {
            std::memcpy(out + kHead.size() + bodyLen, kFoot.data(), kFoot.size());
            outLen = kHead.size() + bodyLen + kFoot.size();
            out[outLen] = '\0';
        }
    }
    haus::crypto::zeroize(std::span<std::uint8_t>(der, derLen));
    std::free(der);
    return ok;
}

inline bool decodeSpkiPem(std::string_view pem, std::span<const std::uint8_t> expectedPrefix,
                          std::span<std::uint8_t> rawOut) {
    constexpr std::string_view kHead = "-----BEGIN PUBLIC KEY-----";
    constexpr std::string_view kFoot = "-----END PUBLIC KEY-----";
    const auto isWs = [](char c) { return c == ' ' || c == '\t' || c == '\r' || c == '\n'; };
    while (!pem.empty() && isWs(pem.front())) pem.remove_prefix(1U);
    while (!pem.empty() && isWs(pem.back())) pem.remove_suffix(1U);
    if (pem.size() <= kHead.size() + kFoot.size() || pem.substr(0U, kHead.size()) != kHead ||
        pem.substr(pem.size() - kFoot.size()) != kFoot)
        return false;
    const std::string_view inner = pem.substr(kHead.size(), pem.size() - kHead.size() - kFoot.size());
    const std::size_t derLen = expectedPrefix.size() + rawOut.size();
    auto *der = static_cast<std::uint8_t *>(std::malloc(derLen + 4U));
    if (der == nullptr) return false;
    std::size_t got = 0U;
    const bool ok = b64Decode(inner, der, derLen + 4U, got, true) && got == derLen &&
                    std::memcmp(der, expectedPrefix.data(), expectedPrefix.size()) == 0;
    if (ok) std::memcpy(rawOut.data(), der + expectedPrefix.size(), rawOut.size());
    haus::crypto::zeroize(std::span<std::uint8_t>(der, derLen + 4U));
    std::free(der);
    return ok;
}

inline void hashField(haus_sha256_ctx_t &ctx, std::string_view field) {
    const std::uint8_t be[4]{static_cast<std::uint8_t>((field.size() >> 24U) & 0xffU),
                             static_cast<std::uint8_t>((field.size() >> 16U) & 0xffU),
                             static_cast<std::uint8_t>((field.size() >> 8U) & 0xffU),
                             static_cast<std::uint8_t>(field.size() & 0xffU)};
    haus_sha256_update(&ctx, be, sizeof be);
    if (!field.empty()) haus_sha256_update(&ctx, reinterpret_cast<const std::uint8_t *>(field.data()), field.size());
}

inline void bytesToHex(std::span<const std::uint8_t> in, char *out) {
    static constexpr char kHex[] = "0123456789abcdef";
    for (std::size_t i = 0U; i < in.size(); ++i) {
        out[i * 2U] = kHex[in[i] >> 4U];
        out[i * 2U + 1U] = kHex[in[i] & 0x0fU];
    }
    out[in.size() * 2U] = '\0';
}

inline bool isHex64(std::string_view s) {
    if (s.size() != 64U) return false;
    for (const char c : s)
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    return true;
}

// Strict top-level JSON string scanner supporting large PQ fields without growing FlatJson.
inline bool scanJsonString(std::string_view body, std::string_view targetKey, char *out, std::size_t cap,
                           std::size_t &outLen, bool &found) {
    found = false;
    outLen = 0U;
    if (out == nullptr || cap == 0U) return false;
    std::size_t i = 0U;
    const auto skipWs = [&]() {
        while (i < body.size() && (body[i] == ' ' || body[i] == '\t' || body[i] == '\r' || body[i] == '\n')) ++i;
    };
    skipWs();
    if (i >= body.size() || body[i++] != '{') return false;
    while (i < body.size()) {
        skipWs();
        if (i < body.size() && body[i] == '}') return true;
        if (i >= body.size() || body[i++] != '"') return false;
        const std::size_t ks = i;
        while (i < body.size() && body[i] != '"') {
            if (body[i] == '\\') return false;
            ++i;
        }
        if (i >= body.size()) return false;
        const std::string_view key = body.substr(ks, i - ks);
        ++i;
        skipWs();
        if (i >= body.size() || body[i++] != ':') return false;
        skipWs();
        if (i >= body.size()) return false;
        const bool match = (key == targetKey);
        if (match && found) return false;
        if (body[i] == '"') {
            ++i;
            std::size_t w = 0U;
            while (i < body.size() && body[i] != '"') {
                char c = body[i++];
                if (c == '\\') {
                    if (i >= body.size()) return false;
                    const char esc = body[i++];
                    if (esc == 'n') c = '\n';
                    else if (esc == 'r') c = '\r';
                    else if (esc == 't') c = '\t';
                    else if (esc == '"' || esc == '\\' || esc == '/') c = esc;
                    else if (esc == 'u' && i + 4U <= body.size()) {
                        auto hval = [](char ch) -> int {
                            if (ch >= '0' && ch <= '9') return ch - '0';
                            if (ch >= 'a' && ch <= 'f') return 10 + (ch - 'a');
                            if (ch >= 'A' && ch <= 'F') return 10 + (ch - 'A');
                            return -1;
                        };
                        const int d0 = hval(body[i]), d1 = hval(body[i + 1U]), d2 = hval(body[i + 2U]),
                                  d3 = hval(body[i + 3U]);
                        if (d0 != 0 || d1 != 0 || d2 < 0 || d3 < 0 || (d2 == 0 && d3 == 0)) return false;
                        c = static_cast<char>((d2 << 4) | d3);
                        i += 4U;
                    } else return false;
                }
                if (match) {
                    if (w + 1U >= cap) return false;
                    out[w++] = c;
                }
            }
            if (i >= body.size()) return false;
            ++i;
            if (match) {
                out[w] = '\0';
                outLen = w;
                found = true;
            }
        } else {
            if (match) return false;
            int depth = 0;
            while (i < body.size()) {
                const char c = body[i];
                if (c == '"') {
                    ++i;
                    while (i < body.size() && body[i] != '"') {
                        if (body[i] == '\\') ++i;
                        ++i;
                    }
                    if (i >= body.size()) return false;
                } else if (c == '{' || c == '[') ++depth;
                else if (c == '}' || c == ']') {
                    if (depth == 0) break;
                    --depth;
                } else if (c == ',' && depth == 0) break;
                ++i;
            }
        }
        skipWs();
        if (i < body.size() && body[i] == ',') ++i;
    }
    return false;
}

} // namespace haus::pq_codec
