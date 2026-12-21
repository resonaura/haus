/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The HAP test's departures: each case gives both clients the same accessory behaviour and
 * counts where the core's answer is the corrected one, as the comments say why.
 */

#pragma once

#include "flows.hpp"

namespace hapt {

inline haus_hap_advert_t advertOf(const char *id, bool hardware, std::uint32_t category = 5U) {
    haus_hap_advert_t a{};
    std::snprintf(a.id, sizeof a.id, "%s", id);
    a.config_number = 1U;
    a.category = category;
    a.hardware_auth = hardware;
    a.camera = category == 17U || category == 18U;
    return a;
}

/** Pair Setup's departures: a short B, hardware authentication, another or a NUL-cut identifier. */
inline void setupFaults(Tally &t) {
    {
        Options opt;
        opt.shortB = true; // a 383-byte B: its top byte was zero
        Accessory acc(opt);
        acc.start(2);
        Client n(acc.port());
        Old o(acc.port());
        check(n.setup("031-45-154"), "the core pads a short B");
        check(!o.setup("031-45-154"), "the old client refused a B shorter than 384 bytes");
        acc.join();
        ++t.corrections.shortB;
    }
    {
        Accessory acc({});
        acc.start(3);
        Client n(acc.port());
        Old o(acc.port());
        const auto ad = advertOf("11:22:33:44:55:66", true), plain = advertOf("11:22:33:44:55:66", false);
        check(n.setup("031-45-154", &ad) && n.setup("031-45-154", &plain) && o.setup("031-45-154"),
              "both clients pair");
        acc.join();
        check(acc.methods == std::vector<int>{1, 0, 0},
              "the core asks for hardware authentication where the advertisement offers it, the old client never");
        ++t.corrections.method;
    }
    {
        Options opt;
        opt.answerId = "AA:BB:CC:DD:EE:FF";
        Accessory acc(opt);
        acc.start(3);
        Client n(acc.port());
        Old o(acc.port());
        const auto ad = advertOf("11:22:33:44:55:66", false);
        check(!n.setup("031-45-154", &ad) && n.err.fault == HAUS_HAP_AUTHENTICATION,
              "the core refuses an accessory answering for another identifier");
        check(n.setup("031-45-154") && std::string(n.peer.id) == "AA:BB:CC:DD:EE:FF",
              "without an advertisement it keeps the identifier given");
        check(o.setup("031-45-154") && std::string(o.pairing.accessory_id) == "AA:BB:CC:DD:EE:FF",
              "the old client paired with whatever identifier came back");
        acc.join();
        ++t.corrections.otherId;
    }
    {
        Options opt;
        opt.answerId = std::string("11:22:33:44:55:66\0zz", 20U);
        Accessory acc(opt);
        acc.start(2);
        Client n(acc.port());
        Old o(acc.port());
        check(!n.setup("031-45-154") && n.err.fault == HAUS_HAP_MALFORMED, "the core refuses a NUL in an identifier");
        check(o.setup("031-45-154") && std::string(o.pairing.accessory_id) == "11:22:33:44:55:66",
              "the old client kept the identifier cut at the NUL");
        acc.join();
        ++t.corrections.nulId;
    }
    for (const bool with470 : {false, true}) { // a wrong code: both fail, the core says why
        Options opt;
        opt.with470 = with470;
        Accessory acc(opt);
        acc.start(2);
        Client n(acc.port());
        Old o(acc.port());
        check(!n.setup("111-11-111") && n.err.fault == HAUS_HAP_INPUT, "banned weak PIN rejected locally");
        check(!n.setup("031-45-999") && n.err.fault == HAUS_HAP_ACCESSORY && n.err.tlv_error == 2U &&
                  n.err.http_status == (with470 ? 470U : 0U),
              "the core reports the accessory's authentication error");
        check(!o.setup("031-45-999"), "the old client fails a wrong code");
        acc.join();
        ++t.agree;
    }
}

/** An accessory with `opt`, paired and verified by both clients (4 connections). */
struct Both {
    Accessory acc;
    Client n;
    Old o;
    explicit Both(const Options &opt) : acc(opt), n(acc.port()), o(acc.port()) {
        acc.start(4);
        check(n.setup("031-45-154") && n.verify(), "the core pairs and verifies");
        check(o.setup("031-45-154") && o.verify(), "the old client pairs and verifies");
    }
    void end() {
        haus_hap_session_close(&n.session);
        ref_hap_session_close(&o.session);
        acc.join();
    }
};

/** The session's departures: notifications, chunks, frames, 207 statuses, injection, oversize. */
inline void sessionFaults(Tally &t) {
    bool ok = false;
    {
        Options opt;
        opt.eventFirst = true;
        Both b(opt);
        const auto got = b.n.read({{1U, 11U}}, ok);
        check(ok && got.size() == 1U && got[0].integer == 50 && b.n.events.size() == 1U && b.n.events[0].iid == 10U,
              "the core answers the read and hands the notification before it to the handler");
        const std::string old = b.o.read(1U, 11U, ok);
        check(ok && old.find("\"iid\":10") != std::string::npos,
              "the old client took the notification for the answer");
        b.end();
        ++t.corrections.eventFirst;
    }
    {
        Options opt;
        opt.chunked = true;
        Both b(opt);
        const auto got = b.n.read({{1U, 12U}}, ok);
        check(ok && got.size() == 1U && got[0].text == "Lamp", "the core reads a chunked answer");
        const std::string old = b.o.read(1U, 12U, ok);
        check(old.rfind("7\r\n", 0) == 0, "the old client returned the chunk sizes as the body");
        b.end();
        ++t.corrections.chunked;
    }
    {
        Options opt;
        opt.frameMax = 64U;
        Both b(opt);
        const auto got = b.n.read({{1U, 10U}, {1U, 11U}, {1U, 12U}}, ok);
        check(ok && got.size() == 3U, "the core reads an answer across frames");
        (void)b.o.read(1U, 10U, ok);
        check(!ok, "the old client read one frame only");
        b.end();
        ++t.corrections.frames;
    }
    {
        Options opt;
        opt.status207 = true;
        Both b(opt);
        const haus_hap_value_t yes{HAUS_HAP_VALUE_BOOL, true, 0, nullptr, 0U};
        check(!haus_hap_write(&b.n.session, 1U, 10U, &yes, &b.n.err) && b.n.err.fault == HAUS_HAP_ACCESSORY &&
                  b.n.err.hap_status == -70402 && b.n.err.http_status == 207U,
              "the core reports the item's status from a 207");
        check(ref_hap_write_characteristic(&b.o.session, 1U, 10U, "true"), "the old client took 207 for success");
        b.end();
        check(b.acc.values.at({1U, 10U}) == "false", "and the accessory did not apply it");
        ++t.corrections.status207;
    }
    {
        Both b({});
        const std::string sneaky = "true\",\"ev\":true,\"x\":\"";
        const haus_hap_value_t text{HAUS_HAP_VALUE_STRING, false, 0, sneaky.data(), sneaky.size()};
        check(haus_hap_write(&b.n.session, 1U, 12U, &text, &b.n.err), "the core writes the string");
        check(ref_hap_write_characteristic(&b.o.session, 1U, 10U, "true,\"ev\":true"), "the old client writes");
        b.end();
        const auto core = putItems(b.acc.puts.at(0)), old = putItems(b.acc.puts.at(1));
        check(core.size() == 1U && !core[0].ev && old.size() == 1U && old[0].ev.value_or(false),
              "a value cannot turn into a subscription through the core; the old client's could");
        ++t.corrections.injection;
    }
    {
        Options opt;
        opt.oversize = true;
        Both b(opt);
        (void)b.n.read({{1U, 10U}}, ok);
        check(!ok && b.n.err.fault == HAUS_HAP_TRANSPORT && !haus_hap_session_alive(&b.n.session),
              "the core ends the session at a frame over 1024 bytes");
        (void)b.o.read(1U, 10U, ok);
        check(!ok && b.o.session.verified, "the old client kept reading the broken stream");
        b.end();
        ++t.corrections.oversize;
    }
}

/** Advertisements, cameras and the network policy, refused before any connection. */
inline void refusals(Tally &t) {
    haus_mdns_service_t svc{};
    const auto txt = [&](const char *k, const char *v) {
        auto &kv = svc.txt[svc.txt_count++];
        std::snprintf(kv.key, sizeof kv.key, "%s", k);
        std::snprintf(kv.value, sizeof kv.value, "%s", v);
    };
    txt("c#", "2");
    txt("ff", "1");
    txt("id", "11:22:33:44:55:66");
    txt("md", "Lamp");
    txt("s#", "1");
    txt("sf", "1");
    txt("ci", "5");
    haus_hap_advert_t ad{};
    check(haus_hap_advert_read(&svc, &ad) && ad.config_number == 2U && !ad.paired && ad.hardware_auth &&
              !ad.camera && std::string(ad.id) == "11:22:33:44:55:66",
          "an advertisement is read");
    std::snprintf(svc.txt[6].value, sizeof svc.txt[6].value, "17");
    check(haus_hap_advert_read(&svc, &ad) && ad.camera, "category 17 is a camera");
    std::snprintf(svc.txt[2].value, sizeof svc.txt[2].value, "11:22:33:44:55");
    check(!haus_hap_advert_read(&svc, &ad), "a malformed identifier is refused");
    std::snprintf(svc.txt[2].value, sizeof svc.txt[2].value, "11:22:33:44:55:66");
    std::snprintf(svc.txt[0].value, sizeof svc.txt[0].value, "0");
    check(!haus_hap_advert_read(&svc, &ad), "a configuration number of 0 is refused");

    std::uint16_t closed = 0U;
    {
        Listener gone;
        closed = gone.port;
    }
    Client n(closed);
    const auto camera = advertOf("11:22:33:44:55:66", false, 18U);
    check(!n.setup("031-45-154", &camera) && n.err.fault == HAUS_HAP_CAMERA,
          "a video doorbell is refused before connecting");
    check(!n.setup("031-45-154") && n.err.fault == HAUS_HAP_TRANSPORT, "nothing listens there");
    haus_net_policy_default(&n.policy);
    check(!n.setup("031-45-154") && n.err.fault == HAUS_HAP_POLICY, "the default policy refuses loopback");
    check(!n.setup("031-45-15") && n.err.fault == HAUS_HAP_INPUT, "a code of seven digits is refused");
    t.features += 2U;
}

} // namespace hapt
