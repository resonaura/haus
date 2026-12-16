/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* The Tuya LAN C ABI over haus/net/tuya.hpp, the platform's AES and the policy-checked TCP. */

#include "haus/net/tuya.h"
#include "haus/net/http.h"
#include "haus/net/tuya.hpp"
#include "haus/platform/crypto.h"
#include "haus/platform/net.h"

#include <array>
#include <cstring>
#include <optional>
#include <span>
#include <string_view>

namespace {

using namespace haus;

/** The firmware contract's caps: a payload to frame and a device frame to open. */
constexpr std::size_t kPayloadMax = 768U, kFrameMax = 1024U;
/** The most ciphertext a frame of kFrameMax carries: 1,024 less 28 bytes, in whole blocks. */
constexpr std::size_t kSealedMax = 992U;
/** Request bodies: the control body and the query body, with their terminators. */
constexpr std::size_t kControlBody = 512U, kQueryBody = 256U;

struct Aes {
    bool operator()(bool encrypt, tuya::Key key, tuya::Bytes in, std::span<std::uint8_t> out) const {
        return in.size() == out.size() && haus_platform_aes128_ecb(encrypt, key.data(), in.data(), in.size(), out.data());
    }
};

std::optional<tuya::Version> version(haus_tuya_ver_t v) {
    if (v == HAUS_TUYA_V33) return tuya::Version::k33;
    if (v == HAUS_TUYA_V34) return tuya::Version::k34;
    return std::nullopt;
}

tuya::Key key(const uint8_t *key16) { return tuya::Key{key16, 16U}; }

tuya::Bytes bytes(std::span<const char> text) {
    return {reinterpret_cast<const std::uint8_t *>(text.data()), text.size()};
}

/**
 * Frames `body` as `cmd` with sequence 1, sends it, and opens the device's first answer frame;
 * true when it opens with return code 0 and its payload fits `answer` with a terminator. One
 * buffer holds the request, then the answer.
 */
bool roundtrip(const haus_net_policy_t *policy, const haus_net_addr_t *addr, tuya::Key k, tuya::Version v,
               std::uint32_t cmd, std::span<const char> body, std::uint32_t timeoutMs, std::span<char> answer) {
    std::array<std::uint8_t, kFrameMax> frame{};
    const std::size_t len = tuya::encode(v, 1U, cmd, bytes(body), k, frame, Aes{});
    if (len == 0U) return false;
    const haus_socket_t fd = haus_net_tcp_connect(policy, addr, HAUS_NET_CAP_HTTP, timeoutMs);
    if (!haus_socket_valid(fd)) return false;
    bool ok = false;
    if (haus_net_send_all(fd, nullptr, frame.data(), len)) {
        std::size_t got = 0U;
        std::uint64_t expected = 0U;
        while (got < frame.size() && (expected == 0U || got < expected)) {
            const int n = haus_net_recv_some(fd, nullptr, frame.data() + got, frame.size() - got);
            if (n <= 0) break;
            got += static_cast<std::size_t>(n);
            if (expected == 0U) expected = tuya::expected(std::span{frame}.first(got));
        }
        if (expected > 0U && got >= expected) {
            std::array<std::uint8_t, kSealedMax> scratch{};
            const auto opened =
                tuya::open(v, std::span{frame}.first(static_cast<std::size_t>(expected)), k, scratch, Aes{});
            ok = opened && opened->retcode == 0U && (answer.empty() || opened->payload.size() < answer.size());
            if (ok && !answer.empty()) {
                if (!opened->payload.empty()) std::memcpy(answer.data(), opened->payload.data(), opened->payload.size());
                answer[opened->payload.size()] = '\0';
            }
            crypto::zeroize(scratch);
        }
    }
    haus_platform_close(fd);
    return ok;
}

// Compile-time proofs of the codec, with XOR by the key standing in for AES.

constexpr auto kXor = [](bool, tuya::Key k, tuya::Bytes in, std::span<std::uint8_t> out) {
    for (std::size_t i = 0; i < in.size(); ++i) out[i] = static_cast<std::uint8_t>(in[i] ^ k[i % 16U]);
    return true;
};
constexpr std::array<std::uint8_t, 16> kKey{'0', '1', '2', '3', '4', '5', '6', '7',
                                            '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'};

/** A device frame of `json`: return code `rc`, and what `mutate` does to the finished frame. */
template <class Mutate>
constexpr std::optional<std::size_t> deviceOpens(tuya::Version v, std::string_view json, std::uint32_t rc,
                                                 std::string_view want, Mutate mutate) {
    std::array<std::uint8_t, 160> f{};
    std::size_t at = 20U;
    for (const char c : json) f[at++] = static_cast<std::uint8_t>(c);
    const auto pad = static_cast<std::uint8_t>(16U - json.size() % 16U);
    for (std::size_t i = 0; i < pad; ++i) f[at++] = pad;
    (void)kXor(true, kKey, std::span{f}.subspan(20U, at - 20U), std::span{f}.subspan(20U, at - 20U));
    const std::size_t tail = v == tuya::Version::k34 ? 32U : 4U;
    tuya::detail::be32(std::span{f}.subspan(0U, 4U), tuya::kPrefix);
    tuya::detail::be32(std::span{f}.subspan(12U, 4U), static_cast<std::uint32_t>(at + tail + 4U - 16U));
    tuya::detail::be32(std::span{f}.subspan(16U, 4U), rc);
    if (v == tuya::Version::k34) crypto::hmac(kKey, std::span{f}.first(at), std::span{f}.subspan(at).first<32>());
    else tuya::detail::be32(std::span{f}.subspan(at, 4U), tuya::crc32(std::span{f}.first(at)));
    at += tail;
    tuya::detail::be32(std::span{f}.subspan(at, 4U), tuya::kSuffix);
    at += 4U;
    mutate(std::span{f}.first(at));
    std::array<std::uint8_t, 128> scratch{};
    const auto opened = tuya::open(v, std::span{f}.first(at), kKey, scratch, kXor);
    if (!opened || opened->retcode != rc || opened->payload.size() != want.size()) return std::nullopt;
    for (std::size_t i = 0; i < want.size(); ++i)
        if (opened->payload[i] != static_cast<std::uint8_t>(want[i])) return std::nullopt;
    return opened->payload.size();
}

constexpr auto kKeep = [](std::span<std::uint8_t>) {};

/** A client frame of `json` decrypted back: header fields, clear header and padded payload. */
constexpr bool encodes(tuya::Version v, std::uint32_t cmd, std::string_view json) {
    std::array<std::uint8_t, 160> f{};
    std::array<std::uint8_t, 64> payload{};
    for (std::size_t i = 0; i < json.size(); ++i) payload[i] = static_cast<std::uint8_t>(json[i]);
    const std::size_t n = tuya::encode(v, 7U, cmd, std::span{payload}.first(json.size()), kKey, f, kXor);
    if (n != tuya::frameSize(v, cmd, json.size()) || tuya::detail::be32(std::span{f}.first(4U)) != tuya::kPrefix ||
        tuya::detail::be32(std::span{f}.subspan(4U, 4U)) != 7U || tuya::detail::be32(std::span{f}.subspan(8U, 4U)) != cmd ||
        tuya::detail::be32(std::span{f}.subspan(12U, 4U)) != n - 16U ||
        tuya::detail::be32(std::span{f}.subspan(n - 4U, 4U)) != tuya::kSuffix)
        return false;
    std::size_t at = 16U;
    if (tuya::clearHeader(v, cmd)) {
        if (f[at] != '3' || f[at + 1U] != '.' || f[at + 2U] != '3') return false;
        at += tuya::kHeader;
    }
    const std::size_t tail = v == tuya::Version::k34 ? 32U : 4U;
    std::array<std::uint8_t, 160> plain{}; // opened beside the frame: the CRC and HMAC cover the ciphertext
    const auto sealed = std::span{plain}.first(n - 4U - tail - at);
    (void)kXor(false, kKey, std::span{f}.subspan(at, sealed.size()), sealed);
    std::size_t p = v == tuya::Version::k34 ? tuya::kHeader : 0U;
    if (v == tuya::Version::k34 && (sealed[0] != '3' || sealed[2] != '4' || sealed[14] != 0U)) return false;
    for (const char c : json)
        if (sealed[p++] != static_cast<std::uint8_t>(c)) return false;
    const std::size_t pad = sealed.size() - p;
    for (; p < sealed.size(); ++p)
        if (sealed[p] != pad) return false;
    if (v == tuya::Version::k34) {
        const crypto::Digest mac = crypto::hmac(kKey, std::span{f}.first(n - 36U));
        return crypto::equal(mac, std::span{f}.subspan(n - 36U, 32U));
    }
    return tuya::detail::be32(std::span{f}.subspan(n - 8U, 4U)) == tuya::crc32(std::span{f}.first(n - 8U));
}

template <std::size_t Cap, class Build> constexpr bool refuses(Build build) {
    std::array<char, Cap> out{};
    return build(std::span<char>{out}) == 0U;
}

template <std::size_t Cap, class Build> constexpr bool builds(Build build, std::string_view want) {
    std::array<char, Cap> out{};
    const std::size_t n = build(std::span<char>{out});
    if (n != want.size() || out[n] != '\0') return false;
    for (std::size_t i = 0; i < n; ++i)
        if (out[i] != want[i]) return false;
    return true;
}

constexpr std::array<std::uint8_t, 9> kCheck{'1', '2', '3', '4', '5', '6', '7', '8', '9'};
static_assert(tuya::crc32(kCheck) == 0xCBF43926U); // the CRC-32 check value
static_assert(tuya::frameSize(tuya::Version::k33, tuya::kDpQuery, 0U) == 40U);
static_assert(tuya::frameSize(tuya::Version::k33, tuya::kControl, 16U) == 71U);
static_assert(tuya::frameSize(tuya::Version::k34, tuya::kControlNew, 1U) == 84U);
static_assert(encodes(tuya::Version::k33, tuya::kDpQuery, R"({"gwId":"a"})"));
static_assert(encodes(tuya::Version::k33, tuya::kControl, R"({"dps":{"1":true}})"));
static_assert(encodes(tuya::Version::k34, tuya::kControlNew, "0123456789"));
static_assert(encodes(tuya::Version::k34, tuya::kDpQueryNew, ""));
static_assert(deviceOpens(tuya::Version::k33, R"({"dps":{"1":true}})", 0U, R"({"dps":{"1":true}})", kKeep) == 18U);
static_assert(deviceOpens(tuya::Version::k34, R"({"dps":{"1":true}})", 1U, R"({"dps":{"1":true}})", kKeep) == 18U);
// A version header inside the ciphertext is dropped.
static_assert(deviceOpens(tuya::Version::k34, std::string_view{"3.4\0\0\0\0\0\0\0\0\0\0\0\0{}", 17U}, 0U, "{}", kKeep) == 2U);
// Any changed byte fails the CRC-32 or the HMAC; the markers and the length are checked too.
static_assert(!deviceOpens(tuya::Version::k33, "{}", 0U, "{}", [](std::span<std::uint8_t> f) { f[21] ^= 1U; }));
static_assert(!deviceOpens(tuya::Version::k34, "{}", 0U, "{}", [](std::span<std::uint8_t> f) { f[18] ^= 1U; }));
static_assert(!deviceOpens(tuya::Version::k34, "{}", 0U, "{}", [](std::span<std::uint8_t> f) { f[f.size() - 1U] = 0U; }));
static_assert(!deviceOpens(tuya::Version::k33, "{}", 0U, "{}", [](std::span<std::uint8_t> f) { f[15] += 1U; }));
static_assert(builds<128>([](std::span<char> o) { return tuya::queryBody(o, "bf01"); },
                          R"({"gwId":"bf01","devId":"bf01","uid":"bf01","t":"1"})"));
static_assert(builds<128>([](std::span<char> o) { return tuya::controlBody(o, tuya::Version::k33, "bf01", R"({"1":true})"); },
                          R"({"devId":"bf01","uid":"bf01","t":"1","dps":{"1":true}})"));
static_assert(builds<128>([](std::span<char> o) { return tuya::controlBody(o, tuya::Version::k34, "a\"b", R"({"1":1})"); },
                          R"({"protocol":5,"t":1,"data":{"dps":{"1":1}}})"));
// An id that would change the body is refused; so is a body that does not fit.
static_assert(refuses<128>([](std::span<char> o) { return tuya::queryBody(o, "a\",\"x"); }));
static_assert(refuses<128>([](std::span<char> o) { return tuya::controlBody(o, tuya::Version::k33, "a\\", "{}"); }));
static_assert(refuses<128>([](std::span<char> o) { return tuya::queryBody(o, "a\x1f"); }));
static_assert(refuses<16>([](std::span<char> o) { return tuya::queryBody(o, "bf01"); }));
static_assert(refuses<51>([](std::span<char> o) { return tuya::queryBody(o, "bf01"); })); // 51 bytes and the NUL
static_assert(builds<52>([](std::span<char> o) { return tuya::queryBody(o, "bf01"); },
                         R"({"gwId":"bf01","devId":"bf01","uid":"bf01","t":"1"})"));

} // namespace

extern "C" {

uint32_t haus_tuya_crc32(const uint8_t *data, size_t len) { return data == nullptr ? 0U : tuya::crc32({data, len}); }

size_t haus_tuya_lan_encode_frame(haus_tuya_ver_t ver, uint32_t seqno, uint32_t cmd, const uint8_t *payload,
                                  size_t payload_len, const uint8_t key16[16], uint8_t *out, size_t out_cap) {
    const auto v = version(ver);
    if (!v || payload == nullptr || key16 == nullptr || out == nullptr || payload_len > kPayloadMax) return 0U;
    return tuya::encode(*v, seqno, cmd, {payload, payload_len}, key(key16), {out, out_cap}, Aes{});
}

bool haus_tuya_lan_decode_frame(haus_tuya_ver_t ver, const uint8_t *frame, size_t frame_len, const uint8_t key16[16],
                                uint32_t *out_retcode, uint8_t *out_plain, size_t plain_cap, size_t *out_plain_len) {
    const auto v = version(ver);
    if (!v || frame == nullptr || key16 == nullptr || out_plain == nullptr || out_plain_len == nullptr ||
        frame_len > kFrameMax)
        return false;
    std::array<std::uint8_t, kSealedMax> scratch{};
    const auto opened = tuya::open(*v, {frame, frame_len}, key(key16), scratch, Aes{});
    const bool ok = opened && (!opened->sealed || opened->payload.size() < plain_cap);
    if (ok) {
        if (opened->sealed) {
            if (!opened->payload.empty()) std::memcpy(out_plain, opened->payload.data(), opened->payload.size());
            out_plain[opened->payload.size()] = 0U;
        }
        if (out_retcode != nullptr) *out_retcode = opened->retcode;
        *out_plain_len = opened->payload.size();
    }
    crypto::zeroize(scratch);
    return ok;
}

bool haus_tuya_lan_send_dps(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *dev_id,
                            const uint8_t key16[16], haus_tuya_ver_t ver, const char *dps_json, uint32_t timeout_ms) {
    const auto v = version(ver);
    if (!v || dev_id == nullptr || dps_json == nullptr || key16 == nullptr) return false;
    std::array<char, kControlBody> body{};
    const std::size_t n = tuya::controlBody(body, *v, dev_id, dps_json);
    if (n == 0U) return false;
    const std::uint32_t cmd = *v == tuya::Version::k34 ? tuya::kControlNew : tuya::kControl;
    return roundtrip(policy, addr, key(key16), *v, cmd, std::span{body}.first(n), timeout_ms, {});
}

bool haus_tuya_lan_query_dps(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const char *dev_id,
                             const uint8_t key16[16], haus_tuya_ver_t ver, uint32_t timeout_ms, char *out_json,
                             size_t out_cap) {
    const auto v = version(ver);
    if (!v || dev_id == nullptr || key16 == nullptr || out_json == nullptr || out_cap == 0U) return false;
    std::array<char, kQueryBody> body{};
    const std::size_t n = tuya::queryBody(body, dev_id);
    if (n == 0U) return false;
    const std::uint32_t cmd = *v == tuya::Version::k34 ? tuya::kDpQueryNew : tuya::kDpQuery;
    return roundtrip(policy, addr, key(key16), *v, cmd, std::span{body}.first(n), timeout_ms, {out_json, out_cap});
}

} // extern "C"
