/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * A HAP accessory on loopback for the HAP test: Pair Setup, Pair Verify, the encrypted session,
 * the accessory database, characteristics with notifications, and pairing management, with the
 * departures from the plain path real accessories show (a short B, HTTP 470, notifications
 * between answers, chunked or many-framed answers, 207 statuses) switched on by the cases.
 */

#pragma once

#include "../net/accept.hpp"

#include "link.hpp"

#include <poll.h>

#include <atomic>
#include <chrono>
#include <map>
#include <thread>
#include <utility>

namespace hapt {

struct Options {
    std::string id = "11:22:33:44:55:66";
    std::string code = "031-45-154";
    std::string answerId;        // the identifier M6 gives, when not `id`
    bool shortB = false;         // B sent without its leading zero byte
    bool with470 = false;        // pairing errors with HTTP 470 rather than 200
    bool eventFirst = false;     // a notification before each session answer
    bool chunked = false;        // answers chunked
    std::size_t frameMax = 1024U;
    bool oversize = false;       // the answer to a read comes in a frame claiming 1025 bytes
    bool status207 = false;      // writes refused per item with -70402
    std::size_t bridged = 1U;    // accessories in the database
    bool includeCamera = true;   // include HAP service 0x110 (Camera RTP Stream Management)
};

struct Pairing {
    std::string id;
    Bytes pub;
    bool admin = false;
};

class Accessory {
public:
    explicit Accessory(Options o) : opt(std::move(o)) {
        need(haus_hap_ed25519_keygen(ltsk.data(), ltpk.data()), "accessory key");
        values[{1U, 10U}] = "false";
        values[{1U, 11U}] = "50";
        values[{1U, 12U}] = "\"Lamp\"";
    }
    Accessory(const Accessory &) = delete;
    Accessory &operator=(const Accessory &) = delete;
    ~Accessory() { join(); }

    std::uint16_t port() const { return listener_.port; }

    /**
     * Serves up to `connections` connections (concurrently via poll) on a thread; `idle` ends it. A test
     * that leaves an accessory alone while others pair gives it longer, and ends it with finish().
     */
    void start(int connections, std::chrono::milliseconds idle = std::chrono::seconds(3)) {
        thread_ = std::thread([this, connections, idle] {
            struct Slot {
                Conn conn;
                haus_hap_srp_server_t srp{};
                Bytes key, shared, eph, peerEph;
                std::string peerId;
                explicit Slot(int fd, std::size_t frameMax) : conn(fd) { conn.frameMax = frameMax; }
            };
            std::vector<Slot> active;
            int accepted = 0;
            auto heard = std::chrono::steady_clock::now();
            while (!finish_.load() && (accepted < connections || !active.empty())) {
                std::vector<pollfd> fds;
                const bool listening = accepted < connections;
                if (listening) fds.push_back({listener_.fd, POLLIN, 0});
                for (const auto &s : active) fds.push_back({s.conn.fd, POLLIN, 0});
                const int ready = poll(fds.data(), static_cast<nfds_t>(fds.size()), 50);
                if (ready < 0) break;
                const auto now = std::chrono::steady_clock::now();
                if (ready == 0) {
                    if (now - heard >= idle) break;
                    continue;
                }
                heard = now;
                std::size_t idx = 0U;
                if (listening) {
                    if ((fds[0].revents & POLLIN) != 0) {
                        const int fd = acceptAtOnce(listener_.fd);
                        need(fd >= 0, "accept");
                        active.emplace_back(fd, opt.frameMax);
                        ++accepted;
                    }
                    idx = 1U;
                }
                for (std::size_t i = 0U; i < active.size() && idx < fds.size(); ++idx) {
                    if ((fds[idx].revents & (POLLIN | POLLHUP | POLLERR)) == 0) {
                        ++i;
                        continue;
                    }
                    auto &s = active[i];
                    if (!s.conn.pull()) {
                        close(s.conn.fd);
                        active.erase(active.begin() + static_cast<std::ptrdiff_t>(i));
                        continue;
                    }
                    while (auto r = takeRequest(s.conn.in)) {
                        if (r->path == "/pair-setup") setup(s.conn, *r, s.srp, s.key);
                        else if (r->path == "/pair-verify")
                            verify(s.conn, *r, s.shared, s.eph, s.peerEph, s.peerId);
                        else if (s.conn.secure) session(s.conn, *r, s.peerId);
                        else die("a session request before Pair Verify");
                    }
                    ++i;
                }
            }
            for (const auto &s : active) close(s.conn.fd);
        });
    }
    void join() {
        if (thread_.joinable()) thread_.join();
    }
    void finish() {
        finish_.store(true);
        join();
    }

    Options opt;
    std::array<std::uint8_t, 32> ltsk{}, ltpk{};
    std::vector<Pairing> pairings;
    std::map<std::pair<std::uint64_t, std::uint64_t>, std::string> values; // JSON text
    std::vector<std::string> puts;      // session request bodies, as sent
    std::vector<int> methods;           // the method each M1 asked for
    int verified = 0;                   // sessions opened

private:
    static Bytes hkdf(const Bytes &ikm, const char *salt, const char *info) {
        Bytes out(32U);
        need(haus_hap_hkdf_sha512(reinterpret_cast<const std::uint8_t *>(salt), std::strlen(salt), ikm.data(),
                                  ikm.size(), reinterpret_cast<const std::uint8_t *>(info), std::strlen(info),
                                  out.data(), 32U),
             "hkdf");
        return out;
    }

    static std::array<std::uint8_t, 12> label(const char *l) {
        std::array<std::uint8_t, 12> n{};
        std::memcpy(n.data() + 4, l, 8U);
        return n;
    }

    static Bytes seal(const Bytes &key, const char *l, const Bytes &plain) {
        Bytes out(plain.size() + 16U);
        const auto n = label(l);
        need(haus_hap_aead_encrypt(key.data(), n.data(), nullptr, 0U, plain.data(), plain.size(), out.data(),
                                   out.data() + plain.size()),
             "seal");
        return out;
    }

    static std::optional<Bytes> open(const Bytes &key, const char *l, const Bytes &sealed) {
        if (sealed.size() < 16U) return std::nullopt;
        Bytes out(sealed.size() - 16U);
        const auto n = label(l);
        if (!haus_hap_aead_decrypt(key.data(), n.data(), nullptr, 0U, sealed.data(), out.size(),
                                   sealed.data() + out.size(), out.data()))
            return std::nullopt;
        return out;
    }

    void tlvAnswer(Conn &c, const Bytes &tlv) {
        c.put(message("HTTP/1.1 200 OK", "application/pairing+tlv8", tlv, false));
    }

    void tlvError(Conn &c, std::uint8_t state, std::uint8_t code) {
        Bytes t;
        tlvByte(t, 6U, state);
        tlvByte(t, 7U, code);
        c.put(message(opt.with470 ? "HTTP/1.1 470 Connection Authorization Required" : "HTTP/1.1 200 OK",
                      "application/pairing+tlv8", t, false));
    }

    void setup(Conn &c, const Request &r, haus_hap_srp_server_t &srp, Bytes &key) {
        const auto state = tlvGet(r.body, 6U);
        need(state && state->size() == 1U, "setup state");
        if ((*state)[0] == 1U) {
            const auto method = tlvGet(r.body, 0U);
            methods.push_back(method && method->size() == 1U ? (*method)[0] : -1);
            do need(haus_hap_srp_server_start(opt.code.c_str(), &srp), "srp start");
            while (opt.shortB && srp.server_pub[0] != 0U);
            Bytes t;
            tlvByte(t, 6U, 2U);
            tlvAdd(t, 2U, srp.salt, 16U);
            const std::size_t skip = opt.shortB ? 1U : 0U;
            tlvAdd(t, 3U, srp.server_pub + skip, sizeof srp.server_pub - skip);
            tlvAnswer(c, t);
        } else if ((*state)[0] == 3U) {
            const auto a = tlvGet(r.body, 3U), m1 = tlvGet(r.body, 4U);
            need(a && a->size() == HAUS_HAP_SRP_BYTES && m1 && m1->size() == 64U, "M3");
            if (!haus_hap_srp_server_verify(&srp, a->data(), m1->data())) return tlvError(c, 4U, 2U);
            key.assign(srp.session_key, srp.session_key + 64);
            Bytes t;
            tlvByte(t, 6U, 4U);
            tlvAdd(t, 4U, srp.server_proof, 64U);
            tlvAnswer(c, t);
        } else if ((*state)[0] == 5U) {
            const Bytes enc = hkdf(key, "Pair-Setup-Encrypt-Salt", "Pair-Setup-Encrypt-Info");
            const auto sealed = tlvGet(r.body, 5U);
            const auto plain = sealed ? open(enc, "PS-Msg05", *sealed) : std::nullopt;
            if (!plain) return tlvError(c, 6U, 2U);
            const auto id = tlvGet(*plain, 1U), pub = tlvGet(*plain, 3U), sig = tlvGet(*plain, 10U);
            need(id && pub && pub->size() == 32U && sig && sig->size() == 64U, "M5 items");
            Bytes info = hkdf(key, "Pair-Setup-Controller-Sign-Salt", "Pair-Setup-Controller-Sign-Info");
            info.insert(info.end(), id->begin(), id->end());
            info.insert(info.end(), pub->begin(), pub->end());
            if (!haus_hap_ed25519_verify(pub->data(), info.data(), info.size(), sig->data()))
                return tlvError(c, 6U, 2U);
            pairings.push_back({text(*id), *pub, true});
            const std::string answer = opt.answerId.empty() ? opt.id : opt.answerId;
            Bytes mine = hkdf(key, "Pair-Setup-Accessory-Sign-Salt", "Pair-Setup-Accessory-Sign-Info");
            mine.insert(mine.end(), answer.begin(), answer.end());
            mine.insert(mine.end(), ltpk.begin(), ltpk.end());
            std::array<std::uint8_t, 64> mySig{};
            need(haus_hap_ed25519_sign(ltsk.data(), mine.data(), mine.size(), mySig.data()), "M6 sign");
            Bytes sub;
            tlvAdd(sub, 1U, answer);
            tlvAdd(sub, 3U, ltpk.data(), 32U);
            tlvAdd(sub, 10U, mySig.data(), 64U);
            Bytes t;
            tlvByte(t, 6U, 6U);
            tlvAdd(t, 5U, seal(enc, "PS-Msg06", sub));
            tlvAnswer(c, t);
        } else {
            die("setup state");
        }
    }

    void verify(Conn &c, const Request &r, Bytes &shared, Bytes &eph, Bytes &peerEph, std::string &peerId) {
        const auto state = tlvGet(r.body, 6U);
        need(state && state->size() == 1U, "verify state");
        if ((*state)[0] == 1U) {
            const auto theirs = tlvGet(r.body, 3U);
            need(theirs && theirs->size() == 32U, "PV M1 key");
            peerEph = *theirs;
            Bytes sk(32U);
            eph.assign(32U, 0U);
            shared.assign(32U, 0U);
            need(haus_hap_x25519_keygen(sk.data(), eph.data()) &&
                     haus_hap_x25519_shared(sk.data(), peerEph.data(), shared.data()),
                 "PV x25519");
            Bytes info = eph;
            info.insert(info.end(), opt.id.begin(), opt.id.end());
            info.insert(info.end(), peerEph.begin(), peerEph.end());
            std::array<std::uint8_t, 64> sig{};
            need(haus_hap_ed25519_sign(ltsk.data(), info.data(), info.size(), sig.data()), "PV sign");
            Bytes sub;
            tlvAdd(sub, 1U, opt.id);
            tlvAdd(sub, 10U, sig.data(), 64U);
            Bytes t;
            tlvByte(t, 6U, 2U);
            tlvAdd(t, 3U, eph);
            tlvAdd(t, 5U, seal(hkdf(shared, "Pair-Verify-Encrypt-Salt", "Pair-Verify-Encrypt-Info"), "PV-Msg02", sub));
            tlvAnswer(c, t);
            return;
        }
        need((*state)[0] == 3U, "verify state");
        const auto sealed = tlvGet(r.body, 5U);
        const auto plain =
            sealed ? open(hkdf(shared, "Pair-Verify-Encrypt-Salt", "Pair-Verify-Encrypt-Info"), "PV-Msg03", *sealed)
                   : std::nullopt;
        if (!plain) return tlvError(c, 4U, 2U);
        const auto id = tlvGet(*plain, 1U), sig = tlvGet(*plain, 10U);
        const Pairing *who = nullptr;
        for (const auto &p : pairings)
            if (id && p.id == text(*id)) who = &p;
        Bytes info = peerEph;
        if (id) info.insert(info.end(), id->begin(), id->end());
        info.insert(info.end(), eph.begin(), eph.end());
        if (who == nullptr || !sig || sig->size() != 64U ||
            !haus_hap_ed25519_verify(who->pub.data(), info.data(), info.size(), sig->data()))
            return tlvError(c, 4U, 2U);
        peerId = who->id;
        Bytes t;
        tlvByte(t, 6U, 4U);
        tlvAnswer(c, t);
        const Bytes w = hkdf(shared, "Control-Salt", "Control-Write-Encryption-Key");
        const Bytes rd = hkdf(shared, "Control-Salt", "Control-Read-Encryption-Key");
        std::memcpy(c.readKey.data(), w.data(), 32U);
        std::memcpy(c.writeKey.data(), rd.data(), 32U);
        c.secure = true;
        ++verified;
    }

    void session(Conn &c, const Request &r, const std::string &peerId);
    std::string database() const;
    std::string readAnswer(const std::string &query, bool &partial) const;
    void pairingsRequest(Conn &c, const Request &r, const std::string &peerId);

    Listener listener_;
    std::atomic<bool> finish_{false};
    std::thread thread_;
};

} // namespace hapt

#include "session.hpp"
