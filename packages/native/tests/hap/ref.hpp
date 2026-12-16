/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The HAP test's two clients: the retired C11 controller (tests/reference/net/hap.c, renamed
 * ref_hap_*) and the native core's C ABI, with the tallies and helpers the cases share.
 */

#pragma once

#include "haus/net/hap.h"

#include "accessory.hpp"

// The retired controller's header, under the names rename.h gives its definitions.
#define haus_hap_pairing_t ref_hap_pairing_t
#define haus_hap_session_t ref_hap_session_t
#define haus_hap_tlv_append ref_hap_tlv_append
#define haus_hap_tlv_read ref_hap_tlv_read
#define haus_hap_session_send ref_hap_session_send
#define haus_hap_session_recv ref_hap_session_recv
#define haus_hap_session_close ref_hap_session_close
#define haus_hap_pair_setup ref_hap_pair_setup
#define haus_hap_pair_verify ref_hap_pair_verify
#define haus_hap_read_characteristic ref_hap_read_characteristic
#define haus_hap_write_characteristic ref_hap_write_characteristic
#define haus_hap_subscribe_events ref_hap_subscribe_events
#define haus_hap_recv_event ref_hap_recv_event
#define haus_hap_pairing_serialize ref_hap_pairing_serialize
#define haus_hap_pairing_deserialize ref_hap_pairing_deserialize
extern "C" {
#include "../reference/net/hap.h"
}
#undef haus_hap_pairing_t
#undef haus_hap_session_t
#undef haus_hap_tlv_append
#undef haus_hap_tlv_read
#undef haus_hap_session_send
#undef haus_hap_session_recv
#undef haus_hap_session_close
#undef haus_hap_pair_setup
#undef haus_hap_pair_verify
#undef haus_hap_read_characteristic
#undef haus_hap_write_characteristic
#undef haus_hap_subscribe_events
#undef haus_hap_recv_event
#undef haus_hap_pairing_serialize
#undef haus_hap_pairing_deserialize

namespace hapt {

inline void check(bool ok, const char *what) {
    if (ok) return;
    std::fprintf(stderr, "hap differential FAILED: %s\n", what);
    std::exit(1);
}

struct Tally {
    unsigned agree = 0;   // the same outcome from both clients
    unsigned features = 0; // what only the core does, checked against the accessory
    struct {
        unsigned shortB = 0, method = 0, otherId = 0, nulId = 0, eventFirst = 0, chunked = 0, frames = 0,
                 status207 = 0, injection = 0, oversize = 0;
    } corrections;
};

inline haus_net_policy_t loopback() {
    haus_net_policy_t p{};
    haus_net_policy_default(&p);
    p.allow_loopback = true;
    return p;
}

/** A value the core's client reported, copied out of its callback. */
struct Got {
    std::uint64_t aid = 0U, iid = 0U;
    std::int32_t status = 0;
    bool has = false;
    haus_hap_value_kind_t kind = HAUS_HAP_VALUE_NULL;
    bool flag = false;
    std::int64_t integer = 0;
    std::string text;
};

inline void collect(void *ctx, const haus_hap_item_t *item) {
    auto &out = *static_cast<std::vector<Got> *>(ctx);
    out.push_back({item->aid, item->iid, item->status, item->has_value, item->value.kind, item->value.flag,
                   item->value.integer,
                   item->value.text != nullptr ? std::string(item->value.text, item->value.text_len) : std::string()});
}

/** The core's controller against one accessory. */
struct Client {
    haus_net_policy_t policy = loopback();
    haus_net_addr_t addr{};
    haus_hap_identity_t me{};
    haus_hap_peer_t peer{};
    haus_hap_session_t session{};
    haus_hap_error_t err{};
    std::vector<std::uint8_t> work = std::vector<std::uint8_t>(HAUS_HAP_WORK_BYTES);
    std::vector<Got> events;

    explicit Client(std::uint16_t port, const char *id = "haus-test-controller") {
        addr = haus_addr_ipv4(127, 0, 0, 1, port);
        check(haus_hap_identity_create(id, &me), "an identity is created");
    }
    Client(const Client &) = delete;
    Client &operator=(const Client &) = delete;
    ~Client() { haus_hap_session_close(&session); }

    bool setup(const char *code, const haus_hap_advert_t *advert = nullptr) {
        return haus_hap_pair_setup(&policy, &addr, &me, code, advert, work.data(), work.size(), &peer, &err);
    }
    bool verify() {
        return haus_hap_pair_verify(&policy, &addr, &me, &peer, work.data(), work.size(), collect, &events, &session,
                                    &err);
    }
    std::vector<Got> read(std::initializer_list<std::pair<std::uint64_t, std::uint64_t>> ids, bool &ok) {
        std::uint64_t raw[8][2] = {};
        std::size_t n = 0U;
        for (const auto &[a, i] : ids) {
            check(n < 8U, "at most 8 ids a read here");
            raw[n][0] = a;
            raw[n++][1] = i;
        }
        std::vector<Got> out;
        ok = haus_hap_read(&session, raw, n, collect, &out, &err);
        return out;
    }
};

/** The retired controller against one accessory. */
struct Old {
    haus_net_policy_t policy = loopback();
    haus_net_addr_t addr{};
    ref_hap_pairing_t pairing{};
    ref_hap_session_t session{};

    explicit Old(std::uint16_t port) {
        addr = haus_addr_ipv4(127, 0, 0, 1, port);
        session.fd = -1;
    }
    Old(const Old &) = delete;
    Old &operator=(const Old &) = delete;
    ~Old() { ref_hap_session_close(&session); }

    bool setup(const char *code) { return ref_hap_pair_setup(&policy, &addr, "haus-test-old", code, &pairing); }
    bool verify() { return ref_hap_pair_verify(&policy, &addr, &pairing, &session); }
    std::string read(std::uint32_t aid, std::uint32_t iid, bool &ok) {
        char body[2048] = {};
        ok = ref_hap_read_characteristic(&session, aid, iid, body, sizeof body);
        return body;
    }
};

} // namespace hapt
