/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The HAP test's plain paths: both clients pair, verify and use an accessory and must agree on
 * what they read; then what only the core does (the database, notifications, pairing management,
 * records, advertisements and the network policy), checked against the accessory's own state.
 */

#pragma once

#include "ref.hpp"

#include "haus/net/hap/record.hpp"

namespace hapt {

inline const Got *find(const std::vector<Got> &items, std::uint64_t aid, std::uint64_t iid) {
    for (const auto &g : items)
        if (g.aid == aid && g.iid == iid) return &g;
    return nullptr;
}

/** Pair, verify, read, write and subscribe with both clients; the same values come back. */
inline void plainPath(Tally &t) {
    Accessory acc({});
    acc.start(4);
    Client n(acc.port());
    check(n.setup("031-45-154") && std::string(n.peer.id) == "11:22:33:44:55:66" &&
              std::memcmp(n.peer.pub, acc.ltpk.data(), 32U) == 0,
          "the core pairs and keeps the accessory's identifier and key");
    check(n.verify() && haus_hap_session_alive(&n.session), "the core opens a session");
    bool ok = false;
    const auto first = n.read({{1U, 10U}, {1U, 11U}, {1U, 12U}}, ok);
    const Got *on = find(first, 1U, 10U), *level = find(first, 1U, 11U), *name = find(first, 1U, 12U);
    check(ok && on && level && name && on->kind == HAUS_HAP_VALUE_BOOL && !on->flag &&
              level->kind == HAUS_HAP_VALUE_INT && level->integer == 50 && name->kind == HAUS_HAP_VALUE_STRING &&
              name->text == "Lamp",
          "the core reads typed values");
    const haus_hap_value_t yes{HAUS_HAP_VALUE_BOOL, true, 0, nullptr, 0U};
    check(haus_hap_write(&n.session, 1U, 10U, &yes, &n.err), "the core writes");
    const std::string tricky = "Lamp \"A\"\\\n\x01";
    const haus_hap_value_t text{HAUS_HAP_VALUE_STRING, false, 0, tricky.data(), tricky.size()};
    check(haus_hap_write(&n.session, 1U, 12U, &text, &n.err), "the core writes a string");
    const auto back = n.read({{1U, 10U}, {1U, 12U}}, ok);
    check(ok && find(back, 1U, 10U)->flag && find(back, 1U, 12U)->text == tricky,
          "a string with quotes, a backslash and control characters comes back as written");
    check(haus_hap_subscribe(&n.session, 1U, 10U, true, &n.err) &&
              haus_hap_poll_event(&n.session, 2000U, &n.err) && n.events.size() == 1U &&
              n.events[0].aid == 1U && n.events[0].iid == 10U && n.events[0].flag,
          "a notification reaches the session's handler");
    check(!haus_hap_poll_event(&n.session, 50U, &n.err) && n.err.fault == HAUS_HAP_IDLE &&
              haus_hap_session_alive(&n.session),
          "a quiet session times out as idle and stays open");
    haus_hap_session_close(&n.session);
    check(!haus_hap_session_alive(&n.session), "a closed session is gone");

    Old o(acc.port());
    check(o.setup("031-45-154") && o.verify(), "the old client pairs and verifies");
    const std::string oldOn = o.read(1U, 10U, ok);
    check(ok && oldOn == "{\"characteristics\":[{\"aid\":1,\"iid\":10,\"value\":true}]}",
          "the old client reads the value the core wrote");
    check(ref_hap_write_characteristic(&o.session, 1U, 10U, "false"), "the old client writes");
    acc.join();
    check(acc.values.at({1U, 10U}) == "false" && acc.pairings.size() == 2U && acc.verified == 2,
          "the accessory holds both pairings and the old client's write");
    t.agree += 4U;
}

/** /accessories of a bridge, far larger than any buffer, streamed into a bounded table. */
inline void database(Tally &t) {
    Options opt;
    opt.bridged = 60U;
    Accessory acc(opt);
    acc.start(2);
    Client n(acc.port());
    check(n.setup("031-45-154") && n.verify(), "the bridge pairs");
    std::vector<haus_hap_characteristic_t> table(64U);
    std::size_t count = 0U;
    haus_hap_census_t census{};
    check(haus_hap_accessories(&n.session, table.data(), table.size(), &count, &census, &n.err),
          "a 60-accessory database is read");
    check(census.accessories == 60U && census.services == 121U && census.characteristics == 241U &&
              census.camera_services == 1U && count == 64U && census.dropped == 172U,
          "the census counts what the table could not hold and the camera accessory it left out");
    check(table[0].aid == 2U && table[0].iid == 2U && table[0].service == 0x3eU && table[1].iid == 10U &&
              table[1].type == 0x25U && table[1].service == 0x43U && table[1].service_iid == 9U &&
              table[1].format == 1U && table[1].perms == 7U && table[2].format == 6U && table[3].format == 8U &&
              table[4].aid == 3U,
          "the table excludes the entire camera accessory and keeps non-camera bridged accessories");
    for (std::size_t i = 0; i < count; ++i)
        check(table[i].service != 0x110U && table[i].aid != 1U, "no camera accessory or service in the table");
    haus_hap_session_close(&n.session);
    acc.join();
    ++t.features;
}

/** An admin lists, adds and removes pairings; a non-admin is refused. */
inline void pairingsAdmin(Tally &t) {
    Options opt;
    opt.with470 = true;
    Accessory acc(opt);
    acc.start(4);
    Client admin(acc.port());
    check(admin.setup("031-45-154") && admin.verify(), "the admin pairs");
    std::array<haus_hap_peer_t, 4> list{};
    std::size_t n = 0U;
    check(haus_hap_pairing_list(&admin.session, list.data(), list.size(), &n, &admin.err) && n == 1U &&
              std::string(list[0].id) == "haus-test-controller" && list[0].admin &&
              std::memcmp(list[0].pub, admin.me.pub, 32U) == 0,
          "the list holds the admin");
    Client guest(acc.port(), "haus-test-guest");
    haus_hap_peer_t g{};
    std::memcpy(g.id, guest.me.id, sizeof g.id);
    std::memcpy(g.pub, guest.me.pub, 32U);
    check(haus_hap_pairing_add(&admin.session, &g, &admin.err), "the admin adds a guest");
    check(haus_hap_pairing_list(&admin.session, list.data(), list.size(), &n, &admin.err) && n == 2U &&
              !list[1].admin,
          "the guest is listed without admin rights");
    check(!haus_hap_pairing_list(&admin.session, list.data(), 1U, &n, &admin.err) &&
              admin.err.fault == HAUS_HAP_INPUT,
          "a list longer than the caller's room is refused");
    guest.peer = admin.peer;
    check(guest.verify(), "the guest verifies");
    check(!haus_hap_pairing_list(&guest.session, list.data(), list.size(), &n, &guest.err) &&
              guest.err.fault == HAUS_HAP_ACCESSORY && guest.err.tlv_error == 2U && guest.err.http_status == 470U,
          "a guest's pairing request is refused with the accessory's code and status");
    haus_hap_session_close(&guest.session);
    check(haus_hap_pairing_remove(&admin.session, "haus-test-guest", &admin.err) &&
              haus_hap_pairing_list(&admin.session, list.data(), list.size(), &n, &admin.err) && n == 1U,
          "the admin removes the guest");
    haus_hap_session_close(&admin.session);
    check(!guest.verify() && guest.err.fault == HAUS_HAP_ACCESSORY && guest.err.tlv_error == 2U,
          "a removed controller cannot verify");
    acc.join();
    t.features += 2U;
}

/** Records round-trip and refuse other kinds, versions, shapes and keys. */
inline void records(Tally &t) {
    haus_hap_identity_t me{}, back{};
    check(haus_hap_identity_create("haus-records", &me), "identity");
    std::array<std::uint8_t, HAUS_HAP_RECORD_MAX> rec{}, peerRec{};
    const std::size_t n = haus_hap_identity_encode(&me, rec.data(), rec.size());
    check(n > 0U && haus_hap_identity_decode(rec.data(), n, &back) && std::memcmp(&me, &back, sizeof me) == 0,
          "an identity round-trips");
    auto bad = rec;
    bad[5] = 2U; // the version
    check(!haus_hap_identity_decode(bad.data(), n, &back), "another version is refused");
    bad = rec;
    bad[n - 1U] ^= 1U; // the public key no longer the seed's
    check(!haus_hap_identity_decode(bad.data(), n, &back), "a key that is not the seed's is refused");
    check(!haus_hap_identity_decode(rec.data(), n - 1U, &back), "a cut record is refused");
    std::vector<std::uint8_t> extra(rec.begin(), rec.begin() + static_cast<std::ptrdiff_t>(n));
    extra.insert(extra.end(), {0x09U, 0x01U, 0x00U});
    check(!haus_hap_identity_decode(extra.data(), extra.size(), &back), "an unknown item is refused");
    haus_hap_peer_t p{}, q{};
    std::memcpy(p.id, "11:22:33:44:55:66", 17U);
    p.pub[0] = 9U;
    p.admin = true;
    const std::size_t m = haus_hap_peer_encode(&p, peerRec.data(), peerRec.size());
    check(m > 0U && haus_hap_peer_decode(peerRec.data(), m, &q) && std::memcmp(&p, &q, sizeof p) == 0,
          "a peer round-trips");
    check(!haus_hap_peer_decode(rec.data(), n, &q) && !haus_hap_identity_decode(peerRec.data(), m, &back),
          "neither kind is read as the other");
    peerRec[m - 1U] = 2U; // admin must be 0 or 1
    check(!haus_hap_peer_decode(peerRec.data(), m, &q), "a flag other than 0 or 1 is refused");
    haus_hap_identity_t wrong = me;
    wrong.id[0] = ' ';
    check(haus_hap_identity_encode(&wrong, rec.data(), rec.size()) == 0U, "an identifier with a space is refused");
    t.features += 2U;
}

} // namespace hapt
