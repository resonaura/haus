/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * MQTT differential test: the C ABI and the C++ host session against the retired C11 client
 * (tests/reference/net/mqtt.c) over seeded broker sessions (mqtt/script.hpp). Each session runs
 * over a scripted TLS peer and, now and then, over a plain loopback socket. Where the new
 * client corrects the C code the session says what it must do instead, and the C client reads
 * the stream it would have needed to agree. Host sessions with large limits carry messages the
 * embedded record drops.
 */

#include "haus/host/mqtt.hpp"
#include "haus/net/mqtt.h"
#include "haus/platform/net.h"
#include "haus/policy.h"
#include "mqtt/peer.hpp"
#include "mqtt/script.hpp"
#include "net/tls.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <optional>
#include <cstring>
#include <string>
#include <unistd.h>
#include <vector>

extern "C" {
void ref_mqtt_init(haus_mqtt_client_t *c, uint16_t keepalive_s);
bool ref_mqtt_connect(haus_mqtt_client_t *c, const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                      const char *client_id, const char *username, const char *password, const haus_tls_ops_t *tls,
                      uint32_t timeout_ms);
bool ref_mqtt_publish(haus_mqtt_client_t *c, const char *topic, const uint8_t *payload, size_t payload_len, uint8_t qos,
                      bool retain);
bool ref_mqtt_subscribe(haus_mqtt_client_t *c, const char *topic_filter, uint8_t qos);
bool ref_mqtt_ping(haus_mqtt_client_t *c);
bool ref_mqtt_poll(haus_mqtt_client_t *c, haus_mqtt_message_t *out_msg);
void ref_mqtt_disconnect(haus_mqtt_client_t *c);
}

namespace {

using namespace mqtttest;
namespace mqtt = haus::mqtt;
using nettest::Listener;
using nettest::Tls;

uint64_t gSeed = 0;

void check(bool ok, const char *what) {
    if (ok) return;
    std::fprintf(stderr, "mqtt differential FAILED: seed=%llu %s\n", static_cast<unsigned long long>(gSeed), what);
    std::exit(1);
}

struct Stats {
    unsigned sessions = 0, calls = 0, messages = 0, refusedConnects = 0, failures = 0, plain = 0, host = 0, large = 0,
             wraps = 0;
    std::array<unsigned, static_cast<size_t>(Part::kCount)> parts{};
} gStats;

/** The broker's chunking: one byte at a time, a few bytes, or whole reads. */
void chunking(Random &rng, std::vector<int> &steps, int &after) {
    const uint32_t k = rng.below(3U);
    after = k == 0U ? 1 : k == 1U ? 7 : 4096;
    if (k == 1U)
        for (int i = 0; i < 64; ++i) steps.push_back(1 + static_cast<int>(rng.below(7U)));
}

struct Outcome {
    bool result = false;
    std::optional<Message> message;
    bool operator==(const Outcome &) const = default;
};

/** The new client or the C client, through `tls` or a plain socket. */
class Client {
  public:
    Client(bool ref, const Session &s) : ref_(ref), c_(std::make_unique<haus_mqtt_client_t>()) {
        (ref_ ? ref_mqtt_init : haus_mqtt_init)(c_.get(), s.keepalive);
        c_->next_pkt_id = s.firstId;
    }
    haus_mqtt_client_t &record() { return *c_; }

    bool connect(uint16_t port, const Session &s, const haus_tls_ops_t *tls) {
        haus_net_policy_t policy;
        haus_net_policy_default(&policy);
        policy.allow_loopback = true;
        const uint32_t cap = tls != nullptr ? HAUS_NET_CAP_MQTTS : HAUS_NET_CAP_MQTT;
        if (s.denied) policy.allowed_caps &= ~cap;
        const haus_net_addr_t addr = haus_addr_ipv4(127, 0, 0, 1, port);
        const char *user = s.user.empty() ? (s.keepalive % 2U == 0U ? nullptr : "") : s.user.c_str();
        const char *pass = s.pass.empty() ? (s.keepalive % 3U == 0U ? nullptr : "") : s.pass.c_str();
        return (ref_ ? ref_mqtt_connect : haus_mqtt_connect)(c_.get(), &policy, &addr, s.id.c_str(), user, pass, tls, 2000U);
    }

    Outcome call(const Op &op) {
        Outcome o;
        switch (op.kind) {
        case Kind::kPublish: {
            const auto *data = reinterpret_cast<const uint8_t *>(op.payload.data());
            const uint8_t *payload = op.null || (op.payload.empty() && op.retain) ? nullptr : data;
            o.result = (ref_ ? ref_mqtt_publish : haus_mqtt_publish)(c_.get(), op.topic.c_str(), payload, op.payload.size(),
                                                                    static_cast<uint8_t>(op.qos), op.retain);
            break;
        }
        case Kind::kSubscribe:
            o.result = (ref_ ? ref_mqtt_subscribe : haus_mqtt_subscribe)(c_.get(), op.topic.c_str(),
                                                                         static_cast<uint8_t>(op.qos));
            break;
        case Kind::kPing: o.result = (ref_ ? ref_mqtt_ping : haus_mqtt_ping)(c_.get()); break;
        case Kind::kPoll: {
            auto m = std::make_unique<haus_mqtt_message_t>();
            o.result = (ref_ ? ref_mqtt_poll : haus_mqtt_poll)(c_.get(), m.get());
            if (o.result) {
                const std::string topic(m->topic, strnlen(m->topic, sizeof m->topic));
                o.message = Message{topic, std::string(reinterpret_cast<const char *>(m->payload), m->payload_len), m->qos,
                                    m->retain, m->packet_id};
            }
            break;
        }
        }
        return o;
    }

    void disconnect() { (ref_ ? ref_mqtt_disconnect : haus_mqtt_disconnect)(c_.get()); }

  private:
    bool ref_;
    std::unique_ptr<haus_mqtt_client_t> c_;
};

/** What one run of a session did, call by call. */
struct Run {
    bool connected = false;
    std::vector<Outcome> outcomes; // the new client's, or the C client's for the calls it ran
};

/** The C++ host session with the record's limits over the same stream as the C ABI. */
void hostRun(const Session &s, const std::vector<int> &steps, int after, const Run &mine) {
    mqtt::HostSession host(mqtt::Limits{}, mqtt::Receive{HAUS_MQTT_BUF_SIZE, HAUS_MQTT_MAX_TOPIC - 1U, HAUS_MQTT_MAX_PAYLOAD});
    Memory m;
    m.in = s.mine;
    m.steps = steps;
    m.after = after;
    const uint16_t keepalive = s.keepalive == 0U ? 30U : s.keepalive;
    check(host.open(m, s.id, s.user, s.pass, keepalive) == mine.connected && m.sent == s.connectSent, "host: open");
    if (!mine.connected) return;
    ++gStats.host;
    unsigned dropped = 0U;
    for (size_t i = 0; i < s.ops.size() && i < mine.outcomes.size(); ++i) {
        const Op &op = s.ops[i];
        if (op.kind == Kind::kPublish && op.null) continue; // a span has no length without data
        const size_t before = m.sent.size();
        Outcome o;
        bool broken = false;
        const mqtt::Bytes payload{reinterpret_cast<const uint8_t *>(op.payload.data()), op.payload.size()};
        if (op.kind == Kind::kPoll) {
            mqtt::HostMessage got;
            const mqtt::Polled p = host.poll(m, got);
            broken = p == mqtt::Polled::kBroken;
            o.result = p == mqtt::Polled::kMessage;
            const std::string payloadText(got.payload.begin(), got.payload.end());
            if (o.result) o.message = Message{got.topic, payloadText, got.qos, got.retain, got.id};
        } else {
            const auto qos = static_cast<uint8_t>(op.qos);
            const mqtt::Outcome r = op.kind == Kind::kPublish     ? host.publish(m, op.topic, payload, qos, op.retain)
                                    : op.kind == Kind::kSubscribe ? host.subscribe(m, op.topic, qos)
                                                                  : host.ping(m);
            broken = r == mqtt::Outcome::kBroken;
            o.result = r == mqtt::Outcome::kDone;
        }
        dropped += op.dropped;
        check(o == mine.outcomes[i] && m.sent.substr(before) == op.sent, "host: the call equals the C ABI's");
        check(host.dropped() == dropped, "host: dropped messages counted");
        check(broken == op.ends, "host: only a broken stream ends the session");
        if (broken) return;
    }
}

/** The calls up to `failed`, as the session planned them, and what `failed` returned instead. */
void describe(const Session &s, size_t failed, bool got) {
    std::fprintf(stderr, "session (send failures %d): call %zu returned %d\n", s.failures, failed, got);
    for (size_t i = 0; i <= failed && i < s.ops.size(); ++i) {
        const Op &op = s.ops[i];
        std::fprintf(stderr, "  %zu: kind %d qos %u topic %zu payload %zu -> %d, part %d, dropped %u\n", i,
                     static_cast<int>(op.kind), op.qos, op.topic.size(), op.payload.size(), op.result,
                     static_cast<int>(op.part), op.dropped);
    }
}

/** Runs the session's calls on one client; the C client skips the calls it would part on. */
Run calls(Client &client, const Session &s, bool ref, const Tls *tls, size_t &sentBeforeEnd) {
    Run run;
    run.connected = client.record().connected;
    unsigned dropped = 0U;
    for (const Op &op : s.ops) {
        if (ref && (op.refused || op.ends)) {
            run.outcomes.push_back({});
            continue;
        }
        const size_t before = tls != nullptr ? tls->sent.size() : 0U;
        run.outcomes.push_back(client.call(op));
        if (ref || s.failures) continue;
        const Outcome &o = run.outcomes.back();
        dropped += op.dropped;
        if (!(o.result == op.result && o.message == op.message)) describe(s, run.outcomes.size() - 1U, o.result);
        check(o.result == op.result && o.message == op.message, "call: the session's result and message");
        check(tls == nullptr || tls->sent.substr(before) == op.sent, "call: the session's bytes sent");
        check(client.record().dropped == dropped, "call: dropped messages counted");
        if (!op.ends) continue;
        check(!client.record().connected && client.record().fd < 0, "a broken stream ends the connection");
        check(tls == nullptr || tls->closes == 1, "the ended connection closed its TLS session");
        sentBeforeEnd = before;
        break;
    }
    return run;
}

void compare(const Session &s, const Run &mine, const Run &ref) {
    for (size_t i = 0; i < mine.outcomes.size(); ++i) {
        const Op &op = s.ops[i];
        if (op.part != Part::kNone) ++gStats.parts[static_cast<size_t>(op.part)];
        if (mine.outcomes[i].message) ++gStats.messages;
        if (op.refused || op.ends) continue;
        if (!(mine.outcomes[i] == ref.outcomes[i])) describe(s, i, ref.outcomes[i].result);
        check(mine.outcomes[i] == ref.outcomes[i], "call: the C client agrees");
    }
    gStats.calls += static_cast<unsigned>(mine.outcomes.size());
}

/** The lowest descriptor number free now: a socket a session leaves open takes it. */
int lowestFree() {
    const int fd = dup(STDERR_FILENO);
    close(fd);
    return fd;
}

void play(Random &rng, const Listener &v4) {
    const bool failures = rng.chance(8);
    const Session s = Writer(rng, failures).make();
    std::vector<int> steps;
    int after = 1;
    chunking(rng, steps, after);
    Tls mineTls;
    mineTls.handshake = s.handshake;
    mineTls.reply = s.mine;
    mineTls.steps = steps;
    mineTls.after = after;
    mineTls.listener = &v4;
    if (failures) mineTls.failAt = s.connectSent.size() + rng.below(200U);
    mineTls.sticky = true; // a send that failed leaves the socket broken
    Tls refTls = mineTls.fresh();
    refTls.reply = s.ref;
    const haus_tls_ops_t mo = mineTls.ops(), ro = refTls.ops();
    Client mine(false, s), ref(true, s);
    ++gStats.sessions;

    // A failure on record before connecting, so that connecting is seen to reset the backoff.
    haus_backoff_record_failure(&mine.record().backoff, 5000U);
    haus_backoff_record_failure(&ref.record().backoff, 5000U);
    const bool om = mine.connect(v4.port, s, &mo);
    if (s.refused) {
        ++gStats.refusedConnects;
        check(!om && mineTls.handshakes == 0 && mineTls.sent.empty(),
              "a CONNECT the C code sent wrong is refused before connecting");
        check(s.denied || ref.connect(v4.port, s, &ro) || refTls.handshakes == 1, "the C code connected for it");
        ref.disconnect();
        return;
    }
    const bool orr = ref.connect(v4.port, s, &ro);
    const haus_backoff_t &mb = mine.record().backoff, &rb = ref.record().backoff;
    check(mb.base_ms == rb.base_ms && mb.max_ms == rb.max_ms && mb.failures == rb.failures &&
              mb.next_retry_mono_ms == rb.next_retry_mono_ms && mine.record().keepalive_s == ref.record().keepalive_s,
          "connect: backoff and keepalive");
    check(om == orr && om == s.connected, "connect: result");
    check(mineTls.sent == refTls.sent && mineTls.sent == s.connectSent, "connect: CONNECT bytes");
    check(mineTls.handshakes == refTls.handshakes && mineTls.closes == refTls.closes && mineTls.sni == refTls.sni,
          "connect: TLS calls");
    if (failures) ++gStats.failures;

    size_t mineBefore = 0U, refBefore = 0U;
    const Run m = calls(mine, s, false, &mineTls, mineBefore);
    const Run r = calls(ref, s, true, &refTls, refBefore);
    compare(s, m, r);
    const bool ended = !s.ops.empty() && s.ops.back().ends;
    if (ended) check(mineBefore == refTls.sent.size() && mineTls.sent.compare(0, mineBefore, refTls.sent) == 0,
                     "bytes sent before the connection ended");
    check(ended || mine.record().next_pkt_id == ref.record().next_pkt_id, "packet ids");
    mine.disconnect();
    ref.disconnect();
    if (!ended) check(mineTls.sent == refTls.sent && mineTls.closes == refTls.closes, "bytes sent and TLS closes in all");
    if (!failures && s.handshake == 0 && !s.denied && s.firstId == 1U) hostRun(s, steps, after, m);

    // Now and then the same session over a plain socket: it must do what it did over TLS.
    if (s.firstId != 1U) ++gStats.wraps;
    if (failures || !s.connected || s.unread || !rng.chance(12)) return;
    ++gStats.plain;
    for (const bool isRef : {false, true}) {
        Broker broker(isRef ? s.ref : s.mine);
        Client client(isRef, s);
        check(client.connect(broker.port(), s, nullptr), "plain: connect");
        size_t ignored = 0U;
        const Run p = calls(client, s, isRef, nullptr, ignored);
        check(p.outcomes == (isRef ? r : m).outcomes, "plain: the calls equal those over TLS");
        client.disconnect();
        const std::string got = broker.join();
        check(got == (isRef ? refTls.sent : mineTls.sent), "plain: the broker got the same bytes");
    }
}

void session(Random &rng, const Listener &v4) {
    const int before = lowestFree();
    play(rng, v4);
    check(lowestFree() == before, "no socket is left open");
}

/** A host session with large limits carries what the embedded record drops. */
void largeOp(Random &rng) {
    ++gStats.large;
    mqtt::HostSession host(mqtt::Limits{70000U, 70000U, 70000U, 70000U}, mqtt::Receive{70000U});
    const std::string id = letters(rng, 1U, 20U);
    auto big = [&] {
        Message msg;
        msg.topic = text(rng, size(rng, 1U, 4000U));
        msg.payload = bytes(rng, size(rng, 0U, 60000U));
        msg.qos = rng.below(2U);
        msg.id = static_cast<uint16_t>(rng.next());
        return msg;
    };
    const Message first = big(), held = big();
    const std::string topic = letters(rng, 600U, 5000U), filter = letters(rng, 300U, 3000U) + "/#";
    const std::string payload = bytes(rng, size(rng, 600U, 60000U));
    std::string in = packet(0x20U, std::string("\0\0", 2));
    in += publish(first.qos, false, false, first.topic, first.id, first.payload);
    in += publish(held.qos, false, false, held.topic, held.id, held.payload) + puback(1) + suback(2, 1) + kPingresp;
    std::string out = connect(id, "", "", 60U) + (first.qos == 1U ? puback(first.id) : "");
    out += publish(1U, false, false, topic, 1U, payload) + (held.qos == 1U ? puback(held.id) : "");
    out += subscribe(filter, 1U, 2U) + kPingreq;
    Memory m;
    m.in = in;
    m.after = 1 + static_cast<int>(rng.below(9000U));
    mqtt::HostMessage got;
    const auto same = [](const mqtt::HostMessage &g, const Message &w) {
        return g.topic == w.topic && std::string(g.payload.begin(), g.payload.end()) == w.payload && g.qos == w.qos &&
               g.id == (w.qos == 1U ? w.id : 0U);
    };
    check(host.open(m, id, "", "", 60U), "large: open");
    check(host.poll(m, got) == mqtt::Polled::kMessage && same(got, first), "large: a message over the record's size");
    const mqtt::Bytes body{reinterpret_cast<const uint8_t *>(payload.data()), payload.size()};
    check(host.publish(m, topic, body, 1U, false) == mqtt::Outcome::kDone && host.holding(), "large: publish, holding");
    check(host.poll(m, got) == mqtt::Polled::kMessage && same(got, held), "large: the held message");
    check(host.subscribe(m, filter, 1U) == mqtt::Outcome::kDone && host.ping(m) == mqtt::Outcome::kDone,
          "large: subscribe, ping");
    check(host.poll(m, got) == mqtt::Polled::kNone && host.dropped() == 0U && m.sent == out, "large: bytes sent");
    const std::string nul("a\0b", 3);
    check(host.publish(m, nul, body, 0U, false) == mqtt::Outcome::kFailed && m.sent == out,
          "large: a topic with a NUL is refused");
}

/** A send to a peer that closed fails instead of raising SIGPIPE (left at its default here). */
void sigpipeOp() {
    Listener l(false);
    const haus_net_addr_t addr = haus_addr_ipv4(127, 0, 0, 1, l.port);
    const int fd = haus_platform_tcp_open(&addr, 1000U);
    const int peer = l.next(1000);
    check(fd >= 0 && peer >= 0, "sigpipe: connect");
    close(peer);
    const std::array<uint8_t, 4096> chunk{};
    int last = 0;
    for (int i = 0; i < 64 && last >= 0; ++i) {
        last = haus_platform_send(fd, chunk.data(), chunk.size());
        if (last >= 0) usleep(1000);
    }
    check(last < 0, "sigpipe: the send failed");
    haus_platform_close(fd);
}

} // namespace

int main() {
    sigpipeOp();
    const Listener v4(false);
    check(v4.fd >= 0, "a loopback listener");
    constexpr uint64_t seeds = 300U;
    for (uint64_t seed = 1; seed <= seeds; ++seed) {
        gSeed = seed;
        Random rng{seed * 0x9E3779B97F4A7C15ULL};
        for (int i = 0; i < 30; ++i) session(rng, v4);
        largeOp(rng);
    }
    const auto part = [](Part p) { return gStats.parts[static_cast<size_t>(p)]; };
    std::printf("mqtt differential passed: %u sessions, %u calls, %u messages; C ABI == C++ host == C11 over TLS and "
                "%u plain sockets, %u host runs; %u send-failure sessions; %u large host sessions; %u sessions whose packet ids "
                "wrap. Corrections: %u "
                "CONNECTs refused, %u topics with wildcards or empty, %u NULL payloads, %u packet ids the C code "
                "skipped, %u invalid filters, %u messages held, %u dropped whole, %u connections ended\n",
                gStats.sessions, gStats.calls, gStats.messages, gStats.plain, gStats.host, gStats.failures, gStats.large,
                gStats.wraps,
                gStats.refusedConnects, part(Part::kTopic), part(Part::kNull), part(Part::kId), part(Part::kFilter),
                part(Part::kHeld), part(Part::kDropped), part(Part::kEnds));
    return 0;
}
