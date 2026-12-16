/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Between haus/net/hap.h and the C++ HAP headers: the C records as identities and peers, the
 * errors as the C ABI reports them, and the Host header of an address.
 */

#pragma once

#include "haus/crypto/secure.hpp"
#include "haus/net/hap.h"
#include "haus/net/hap/types.hpp"
#include "haus/platform/crypto.h"
#include "haus/policy.hpp"
#include "haus/wire/text.hpp"

#include <array>
#include <cstring>
#include <optional>
#include <string_view>

namespace haus::hap::abi {

struct Host {
    std::array<char, 72> text{};
    std::size_t size = 0U;
    std::string_view view() const { return {text.data(), size}; }
};

/** "a.b.c.d:port" or "[v6%scope]:port", as the Host header. */
inline std::optional<Host> hostOf(const haus_net_addr_t &addr) {
    std::array<char, 56> ip{};
    const int n = haus::net::format(addr, ip);
    if (n < 0 || static_cast<std::size_t>(n) >= ip.size()) return std::nullopt;
    Host h{};
    haus::wire::Text w{h.text};
    const bool v6 = addr.family == HAUS_ADDR_IPV6;
    if (v6) w.put('[');
    w.text(std::string_view(ip.data(), static_cast<std::size_t>(n)));
    if (v6) w.put(']');
    w.put(':');
    w.decimal(addr.port);
    h.size = w.finish();
    if (h.size == 0U) return std::nullopt;
    return h;
}

inline void report(haus_hap_error_t *err, haus_hap_fault_t fault, const Error *e = nullptr) {
    if (err == nullptr) return;
    *err = haus_hap_error_t{};
    err->fault = fault;
    if (e != nullptr) {
        err->tlv_error = e->tlvError;
        err->http_status = e->status;
        err->retry_delay_s = e->retryDelay;
        err->hap_status = e->hapStatus;
    }
}

inline void report(haus_hap_error_t *err, const Error &e) {
    static constexpr haus_hap_fault_t kFaults[] = {HAUS_HAP_TRANSPORT, HAUS_HAP_MALFORMED,      HAUS_HAP_HTTP,
                                                   HAUS_HAP_ACCESSORY, HAUS_HAP_AUTHENTICATION, HAUS_HAP_CRYPTO,
                                                   HAUS_HAP_INPUT};
    report(err, kFaults[static_cast<std::size_t>(e.fault)], &e);
}

/** A NUL-terminated identifier of at most 64 bytes. */
inline std::optional<Id> idOf(const char (&text)[HAUS_HAP_ID_MAX + 1U]) {
    const std::size_t n = strnlen(text, sizeof text);
    if (n == sizeof text) return std::nullopt;
    return Id::from(std::string_view(text, n));
}

inline void copyId(const Id &id, char (&out)[HAUS_HAP_ID_MAX + 1U]) {
    std::memset(out, 0, sizeof out);
    std::memcpy(out, id.bytes.data(), id.size);
}

/** The controller's identity; its public key must be its seed's. */
inline std::optional<Identity> identityOf(const haus_hap_identity_t &in) {
    const auto id = idOf(in.id);
    std::array<std::uint8_t, 32> pub{};
    if (!id || !haus_platform_ed25519_public(pub.data(), in.seed) || !haus::crypto::equal(pub, in.pub))
        return std::nullopt;
    Identity me{};
    me.id = *id;
    std::memcpy(me.seed.data(), in.seed, 32U);
    me.pub = pub;
    return me;
}

inline std::optional<Peer> peerOf(const haus_hap_peer_t &in) {
    const auto id = idOf(in.id);
    if (!id) return std::nullopt;
    Peer p{};
    p.id = *id;
    std::memcpy(p.pub.data(), in.pub, 32U);
    p.admin = in.admin;
    return p;
}

inline void peerOut(const Peer &p, haus_hap_peer_t &out) {
    out = haus_hap_peer_t{};
    copyId(p.id, out.id);
    std::memcpy(out.pub, p.pub.data(), 32U);
    out.admin = p.admin;
}

/** A Result's error, reported; true for success. */
template <class T> bool done(const Result<T> &r, haus_hap_error_t *err) {
    if (r) {
        report(err, HAUS_HAP_OK);
        return true;
    }
    report(err, r.error());
    return false;
}

} // namespace haus::hap::abi
