/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of HBus v2 (haus/bus/hbus.h) over haus/bus/hbus.hpp. */

#include "haus/bus/hbus.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <initializer_list>
#include <span>

namespace {

namespace hbus = haus::hbus;
using hbus::Bytes;

static_assert([] {
    constexpr std::array<std::uint8_t, 9> check = {'1', '2', '3', '4', '5', '6', '7', '8', '9'};
    return hbus::crc16(check) == 0x29b1U && hbus::crc16({}) == 0xffffU;
}(), "CRC-16/CCITT-FALSE check value");

template <std::size_t N, std::size_t M> constexpr bool encodes(const std::array<std::uint8_t, N> &in,
                                                               const std::array<std::uint8_t, M> &want) {
    std::array<std::uint8_t, M + 4U> out{};
    if (hbus::cobsEncode(in, out) != M) return false;
    for (std::size_t i = 0; i < M; ++i)
        if (out[i] != want[i]) return false;
    std::array<std::uint8_t, N + 4U> back{};
    if (hbus::cobsDecode(Bytes{out}.first(M), back) != N) return false;
    for (std::size_t i = 0; i < N; ++i)
        if (back[i] != in[i]) return false;
    return true;
}

static_assert(encodes(std::array<std::uint8_t, 1>{0x00}, std::array<std::uint8_t, 2>{0x01, 0x01}));
static_assert(encodes(std::array<std::uint8_t, 2>{0x00, 0x00}, std::array<std::uint8_t, 3>{0x01, 0x01, 0x01}));
static_assert(encodes(std::array<std::uint8_t, 4>{0x11, 0x22, 0x00, 0x33},
                      std::array<std::uint8_t, 5>{0x03, 0x11, 0x22, 0x02, 0x33}));
static_assert(encodes(std::array<std::uint8_t, 4>{0x11, 0x00, 0x00, 0x00},
                      std::array<std::uint8_t, 5>{0x02, 0x11, 0x01, 0x01, 0x01}));

static_assert([] {
    std::array<std::uint8_t, 254> run{};
    for (std::size_t i = 0; i < run.size(); ++i) run[i] = static_cast<std::uint8_t>(i + 1U);
    std::array<std::uint8_t, 260> out{};
    // A full 254-byte block is followed by an empty one, which decodes to nothing.
    if (hbus::cobsEncode(run, out) != 256U || out[0] != 0xffU || out[255] != 0x01U) return false;
    if (hbus::cobsEncode(run, std::span{out}.first(255U)) != 0U) return false;
    std::array<std::uint8_t, 254> back{};
    return hbus::cobsDecode(Bytes{out}.first(256U), back) == 254U && back == run &&
           hbus::cobsDecode(Bytes{out}.first(256U), std::span{back}.first(253U)) == 0U;
}(), "COBS block boundary, and outputs one byte too small are refused");

static_assert([] {
    std::array<std::uint8_t, 8> out{};
    const std::array<std::uint8_t, 3> zeroInData = {0x03, 0x11, 0x00};
    const std::array<std::uint8_t, 2> truncated = {0x04, 0x11};
    const std::array<std::uint8_t, 2> zeroCode = {0x00, 0x11};
    const std::array<std::uint8_t, 1> one = {0x01};
    return hbus::cobsDecode(zeroInData, out) == 0U && hbus::cobsDecode(truncated, out) == 0U &&
           hbus::cobsDecode(zeroCode, out) == 0U && hbus::cobsDecode(one, out) == 0U && hbus::cobsDecode({}, out) == 0U;
}(), "malformed COBS is refused");

constexpr std::array<std::uint8_t, 32> kRoot = [] {
    std::array<std::uint8_t, 32> k{};
    for (std::size_t i = 0; i < k.size(); ++i) k[i] = static_cast<std::uint8_t>(0x40U + i);
    return k;
}();
constexpr std::array<std::uint8_t, 16> kHostNonce = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16};
constexpr std::array<std::uint8_t, 16> kCpNonce = {16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1};

static_assert([] {
    std::array<std::uint8_t, 32> a{};
    std::array<std::uint8_t, 32> b{};
    const std::array<std::uint8_t, 32> zero{};
    if (hbus::deriveSessionKey(HAUS_DOMAIN_DEV, zero, kHostNonce, kCpNonce, 1U, 1U, 1U, a) || a != zero)
        return false;
    if (hbus::deriveSessionKey(static_cast<haus_trust_domain_t>(3), kRoot, kHostNonce, kCpNonce, 1U, 1U, 1U, a))
        return false;
    if (!hbus::deriveSessionKey(HAUS_DOMAIN_DEV, kRoot, kHostNonce, kCpNonce, 1U, 1U, 1U, a)) return false;
    for (const auto change : {0, 1, 2, 3}) {
        const haus_trust_domain_t domain = change == 0 ? HAUS_DOMAIN_PROD : HAUS_DOMAIN_DEV;
        if (!hbus::deriveSessionKey(domain, kRoot, kHostNonce, kCpNonce, change == 1 ? 2U : 1U,
                                    change == 2 ? 2U : 1U, change == 3 ? 2U : 1U, b) ||
            a == b)
            return false;
    }
    return a != zero;
}(), "session keys refuse a zero root or unknown domain and change with domain, epochs and session");

constexpr haus_hbus_frame_t frame(std::uint16_t payload, std::uint16_t flags) {
    haus_hbus_frame_t f{};
    f.abi_version = 2U;
    f.msg_type = HAUS_HBUS_MSG_HEARTBEAT;
    f.flags = flags;
    f.session_id = 0x01020304U;
    f.seq = 7U;
    f.payload_len = payload;
    for (std::size_t i = 0; i < payload && i < HAUS_HBUS_MAX_PAYLOAD; ++i) f.payload[i] = static_cast<std::uint8_t>(i);
    return f;
}

static_assert([] {
    std::array<std::uint8_t, 32> key{};
    hbus::deriveSessionKey(HAUS_DOMAIN_PROD, kRoot, kHostNonce, kCpNonce, 5U, 9U, 0x01020304U, key);
    const hbus::Session session{key, HAUS_DOMAIN_PROD, 5U, 9U};
    const hbus::Session otherEpoch{key, HAUS_DOMAIN_PROD, 5U, 10U};
    const hbus::Session otherDomain{key, HAUS_DOMAIN_DEV, 5U, 9U};
    const haus_hbus_frame_t f = frame(HAUS_HBUS_MAX_PAYLOAD, 0U);
    std::array<std::uint8_t, HAUS_HBUS_MAX_ENCODED> wire{};
    const std::size_t n = hbus::pack(f, &session, wire);
    if (n == 0U || hbus::pack(f, &session, std::span{wire}.first(n - 1U)) != 0U) return false;
    haus_hbus_frame_t got{};
    if (!hbus::unpack(Bytes{wire}.first(n), &session, got) || !got.authenticated || got.flags != HAUS_HBUS_FLAG_AUTH ||
        got.payload_len != HAUS_HBUS_MAX_PAYLOAD || got.payload[255] != 255U || got.seq != 7U)
        return false;
    haus_hbus_frame_t untouched{};
    if (hbus::unpack(Bytes{wire}.first(n), &otherEpoch, untouched) ||
        hbus::unpack(Bytes{wire}.first(n), &otherDomain, untouched) || untouched.seq != 0U)
        return false;
    haus_hbus_frame_t open{};
    if (!hbus::unpack(Bytes{wire}.first(n), nullptr, open) || open.authenticated || open.mac[0] != got.mac[0])
        return false;
    const std::size_t plain = hbus::pack(frame(4U, 0U), nullptr, wire);
    return plain != 0U && !hbus::unpack(Bytes{wire}.first(plain), &session, untouched) &&
           hbus::unpack(Bytes{wire}.first(plain), nullptr, open) && open.payload_len == 4U && !open.authenticated;
}(), "authenticated frames round-trip; another epoch, domain or a missing tag is refused");

static_assert([] {
    // 272 payload bytes without a tag: the C11 code accepted this and overflowed into the tag.
    std::array<std::uint8_t, HAUS_HBUS_MAX_RAW> raw{};
    raw[0] = 2U;
    const std::size_t body = HAUS_HBUS_MAX_RAW - HAUS_HBUS_CRC_BYTES;
    for (std::size_t i = HAUS_HBUS_HEADER_BYTES; i < body; ++i) raw[i] = 0x5aU;
    const std::uint16_t crc = hbus::crc16(Bytes{raw}.first(body));
    raw[body] = static_cast<std::uint8_t>(crc & 0xffU);
    raw[body + 1U] = static_cast<std::uint8_t>(crc >> 8);
    std::array<std::uint8_t, HAUS_HBUS_MAX_ENCODED> wire{};
    const std::size_t n = hbus::cobsEncode(raw, wire);
    haus_hbus_frame_t got{};
    return n != 0U && !hbus::unpack(Bytes{wire}.first(n), nullptr, got) && got.payload_len == 0U &&
           hbus::pack(frame(HAUS_HBUS_MAX_PAYLOAD + 1U, 0U), nullptr, wire) == 0U;
}(), "no frame carries more than the maximum payload");

static_assert([] {
    haus_cp_supervisor_t sup{};
    hbus::init(sup, 0U, 0U, 0U);
    if (sup.session_id != 1U || sup.heartbeat_timeout_ms != 15000U || sup.max_resets != 3U) return false;
    std::uint64_t now = 0U;
    for (int stall = 1; stall <= 3; ++stall) {
        if (!hbus::negotiate(sup, 1U, 2U, 0U, now)) return false;
        now += 15001U;
        if (!hbus::watchdogTick(sup, now, 0U) || sup.state != HAUS_CP_STATE_STUCK_RESETTING ||
            sup.consecutive_resets != stall)
            return false;
    }
    if (!hbus::negotiate(sup, 1U, 2U, 0U, now)) return false;
    haus_hbus_frame_t beat = frame(0U, 0U);
    beat.session_id = sup.session_id;
    if (!hbus::accept(sup, beat, now + 10U) || sup.consecutive_resets != 0U) return false;
    for (int stall = 1; stall <= 4; ++stall) {
        hbus::negotiate(sup, 1U, 2U, 0U, now);
        now += 15001U;
        const bool reset = hbus::watchdogTick(sup, now, 0U);
        if (reset != (stall <= 3)) return false;
    }
    return sup.state == HAUS_CP_STATE_FAULTED && sup.consecutive_resets == 4U &&
           !hbus::negotiate(sup, 3U, 4U, 0U, now) && !hbus::watchdogTick(sup, now + 99999U, 0U);
}(), "the watchdog gives up after max_resets resets without a heartbeat; a heartbeat clears the count");

static_assert([] {
    haus_cp_supervisor_t sup{};
    hbus::init(sup, 1U, 1000U, 255U);
    hbus::negotiate(sup, 1U, 2U, 0U, 5000U);
    if (hbus::watchdogTick(sup, 6000U, 0U) || hbus::watchdogTick(sup, 4999U, 0U)) return false;
    if (!hbus::watchdogTick(sup, 6001U, 0U) || sup.consecutive_resets != 1U) return false;
    sup.consecutive_resets = 255U;
    hbus::negotiate(sup, 1U, 2U, 0U, 7000U);
    return hbus::watchdogTick(sup, 8001U, 0U) && sup.consecutive_resets == 255U &&
           sup.state == HAUS_CP_STATE_STUCK_RESETTING;
}(), "the timeout is exclusive, a clock behind the last heartbeat never fires, and the count saturates");

static_assert([] {
    haus_cp_supervisor_t sup{};
    hbus::init(sup, 9U, 100U, 2U);
    if (!hbus::establish(sup, HAUS_DOMAIN_DEV, kRoot, kHostNonce, kCpNonce, 3U, 4U, 1U, 7U, 5U, 0U) ||
        sup.negotiated_abi != 2U || !sup.session_authenticated || sup.state != HAUS_CP_STATE_ONLINE)
        return false;
    haus_hbus_frame_t f = frame(0U, 0U);
    f.session_id = 9U;
    if (hbus::accept(sup, f, 1U)) return false; // unauthenticated frame on an authenticated session
    f.authenticated = true;
    if (!hbus::accept(sup, f, 1U) || hbus::accept(sup, f, 2U)) return false; // replay of seq 7
    sup.signed_ota_armed = true;
    if (!hbus::allowOta(sup, true) || hbus::allowOta(sup, false) || sup.blocked_ota_attempts != 1U) return false;
    hbus::onReboot(sup, true, 0U);
    return sup.host_boot_epoch == 4U && sup.session_id == 10U && !sup.session_authenticated &&
           sup.session_key[0] == 0U && !sup.signed_ota_armed && !hbus::allowOta(sup, true);
}(), "authenticated sessions: replay defense, OTA guard and key invalidation on reboot");

// C ABI.

Bytes view(const std::uint8_t *data, std::size_t len) { return data != nullptr ? Bytes{data, len} : Bytes{}; }

hbus::Key key(const std::uint8_t *k) { return hbus::Key{k, 32U}; }

hbus::Nonce nonce(const std::uint8_t *n) { return hbus::Nonce{n, 16U}; }

} // namespace

extern "C" {

std::uint16_t haus_crc16_ccitt(const std::uint8_t *data, std::size_t len) { return hbus::crc16(view(data, len)); }

std::size_t haus_cobs_encode(const std::uint8_t *in, std::size_t len, std::uint8_t *out, std::size_t out_cap) {
    if (in == nullptr || out == nullptr) return 0U;
    return hbus::cobsEncode(Bytes{in, len}, std::span<std::uint8_t>{out, out_cap});
}

std::size_t haus_cobs_decode(const std::uint8_t *in, std::size_t len, std::uint8_t *out, std::size_t out_cap) {
    if (in == nullptr || out == nullptr) return 0U;
    return hbus::cobsDecode(Bytes{in, len}, std::span<std::uint8_t>{out, out_cap});
}

bool haus_hbus_derive_session_key(haus_trust_domain_t domain, const std::uint8_t bus_root_key[32],
                                  const std::uint8_t host_nonce[16], const std::uint8_t cp_nonce[16],
                                  std::uint32_t host_boot_epoch, std::uint32_t cp_boot_epoch, std::uint32_t session_id,
                                  std::uint8_t out_session_key[32]) {
    if (bus_root_key == nullptr || host_nonce == nullptr || cp_nonce == nullptr || out_session_key == nullptr)
        return false;
    return hbus::deriveSessionKey(domain, key(bus_root_key), nonce(host_nonce), nonce(cp_nonce), host_boot_epoch,
                                  cp_boot_epoch, session_id, hbus::KeyOut{out_session_key, 32U});
}

void haus_hbus_compute_mac(const std::uint8_t session_key[32], haus_trust_domain_t domain,
                           std::uint32_t host_boot_epoch, std::uint32_t cp_boot_epoch, const std::uint8_t *body,
                           std::size_t body_len, std::uint8_t out_mac[HAUS_HBUS_MAC_BYTES]) {
    if (session_key == nullptr || out_mac == nullptr) return;
    hbus::computeMac(key(session_key), domain, host_boot_epoch, cp_boot_epoch, view(body, body_len),
                     hbus::MacOut{out_mac, hbus::kMac});
}

std::size_t haus_hbus_pack_auth(const haus_hbus_frame_t *f, const std::uint8_t session_key[32],
                                haus_trust_domain_t domain, std::uint32_t host_boot_epoch,
                                std::uint32_t cp_boot_epoch, std::uint8_t *out, std::size_t out_cap) {
    if (f == nullptr || out == nullptr) return 0U;
    if (session_key == nullptr) return hbus::pack(*f, nullptr, std::span<std::uint8_t>{out, out_cap});
    const hbus::Session session{key(session_key), domain, host_boot_epoch, cp_boot_epoch};
    return hbus::pack(*f, &session, std::span<std::uint8_t>{out, out_cap});
}

std::size_t haus_hbus_pack(const haus_hbus_frame_t *f, std::uint8_t *out, std::size_t out_cap) {
    return haus_hbus_pack_auth(f, nullptr, HAUS_DOMAIN_DEV, 0U, 0U, out, out_cap);
}

bool haus_hbus_unpack_auth(const std::uint8_t *encoded, std::size_t len, const std::uint8_t session_key[32],
                           haus_trust_domain_t domain, std::uint32_t host_boot_epoch, std::uint32_t cp_boot_epoch,
                           haus_hbus_frame_t *out) {
    if (encoded == nullptr || out == nullptr) return false;
    if (session_key == nullptr) return hbus::unpack(Bytes{encoded, len}, nullptr, *out);
    const hbus::Session session{key(session_key), domain, host_boot_epoch, cp_boot_epoch};
    return hbus::unpack(Bytes{encoded, len}, &session, *out);
}

bool haus_hbus_unpack(const std::uint8_t *encoded, std::size_t len, haus_hbus_frame_t *out) {
    return haus_hbus_unpack_auth(encoded, len, nullptr, HAUS_DOMAIN_DEV, 0U, 0U, out);
}

void haus_cp_sup_init(haus_cp_supervisor_t *sup, std::uint32_t session_id, std::uint32_t heartbeat_timeout_ms,
                      std::uint8_t max_resets) {
    if (sup != nullptr) hbus::init(*sup, session_id, heartbeat_timeout_ms, max_resets);
}

bool haus_cp_sup_establish_auth(haus_cp_supervisor_t *sup, haus_trust_domain_t domain,
                                const std::uint8_t bus_root_key[32], const std::uint8_t host_nonce[16],
                                const std::uint8_t cp_nonce[16], std::uint32_t host_boot_epoch,
                                std::uint32_t cp_boot_epoch, std::uint8_t peer_abi_min, std::uint8_t peer_abi_max,
                                std::uint32_t peer_caps, std::uint64_t now_mono_ms) {
    if (sup == nullptr || bus_root_key == nullptr || host_nonce == nullptr || cp_nonce == nullptr) return false;
    return hbus::establish(*sup, domain, key(bus_root_key), nonce(host_nonce), nonce(cp_nonce), host_boot_epoch,
                           cp_boot_epoch, peer_abi_min, peer_abi_max, peer_caps, now_mono_ms);
}

bool haus_cp_sup_negotiate(haus_cp_supervisor_t *sup, std::uint8_t peer_abi_min, std::uint8_t peer_abi_max,
                           std::uint32_t peer_caps, std::uint64_t now_mono_ms) {
    return sup != nullptr && hbus::negotiate(*sup, peer_abi_min, peer_abi_max, peer_caps, now_mono_ms);
}

bool haus_cp_sup_accept_frame(haus_cp_supervisor_t *sup, const haus_hbus_frame_t *f, std::uint64_t now_mono_ms) {
    return sup != nullptr && f != nullptr && hbus::accept(*sup, *f, now_mono_ms);
}

void haus_cp_sup_on_reboot(haus_cp_supervisor_t *sup, bool host_rebooted, std::uint32_t next_session_id) {
    if (sup != nullptr) hbus::onReboot(*sup, host_rebooted, next_session_id);
}

bool haus_cp_sup_watchdog_tick(haus_cp_supervisor_t *sup, std::uint64_t now_mono_ms, std::uint32_t next_session_id) {
    return sup != nullptr && hbus::watchdogTick(*sup, now_mono_ms, next_session_id);
}

bool haus_cp_sup_allow_ota_op(haus_cp_supervisor_t *sup, bool manifest_verified) {
    return sup != nullptr && hbus::allowOta(*sup, manifest_verified);
}

} // extern "C"
