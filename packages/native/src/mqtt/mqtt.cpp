/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of the MQTT client (haus/net/mqtt.h) over haus/net/mqtt.hpp and haus/platform/net.h. */

#include "haus/net/mqtt.hpp"
#include "haus/crypto/secure.hpp"
#include "haus/platform/net.h"
#include "haus/policy.hpp"
#include "haus/pool.hpp"

#include <algorithm>
#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <span>
#include <string_view>

namespace {

namespace mqtt = haus::mqtt;
namespace net = haus::net;
namespace pool = haus::pool;

constexpr std::string_view text(const char *s) { return s != nullptr ? std::string_view{s} : std::string_view{}; }

/** Packet bytes for the checks below. */
template <std::size_t N> struct Wire {
    std::array<std::uint8_t, N> b{};
    std::size_t n = 0U;
    constexpr Wire &u8(unsigned v) {
        b[n++] = static_cast<std::uint8_t>(v);
        return *this;
    }
    constexpr Wire &raw(std::string_view s) {
        for (const char c : s) u8(static_cast<unsigned char>(c));
        return *this;
    }
    constexpr Wire &str(std::string_view s) {
        const auto n = static_cast<unsigned>(s.size());
        return u8(n >> 8U).u8(n & 0xFFU).raw(s);
    }
    constexpr Wire &fill(std::size_t count, unsigned v) {
        for (std::size_t i = 0; i < count; ++i) u8(v);
        return *this;
    }
    constexpr mqtt::Bytes view() const { return std::span{b}.first(n); }
};

constexpr bool same(mqtt::Bytes a, mqtt::Bytes b) { return std::ranges::equal(a, b); }

/** A replayed broker, received a few bytes at a time, recording what the client sent. */
struct Script {
    std::array<std::uint8_t, 2048> sent{};
    std::size_t sentLength = 0U;
    mqtt::Bytes reply;
    std::size_t at = 0U;
    std::size_t chunk = 3U;
    std::size_t sendFailsAt = SIZE_MAX; // a send that would pass this many bytes fails

    constexpr bool sendAll(mqtt::Bytes b) {
        if (sentLength + b.size() > sendFailsAt) return false;
        for (const std::uint8_t c : b) sent[sentLength++] = c;
        return true;
    }
    constexpr int recvSome(std::span<std::uint8_t> b) {
        const std::size_t n = std::min({chunk, b.size(), reply.size() - at});
        for (std::size_t i = 0; i < n; ++i) b[i] = reply[at + i];
        at += n;
        return static_cast<int>(n);
    }
    constexpr mqtt::Bytes output() const { return std::span{sent}.first(sentLength); }
};

/** An inbox with the C record's limits that remembers the held message's topic and id. */
struct Box {
    bool held = false;
    unsigned dropped = 0U;
    std::array<std::uint8_t, HAUS_MQTT_MAX_TOPIC> topic{};
    std::size_t topicLength = 0U;
    std::uint16_t id = 0U;
    constexpr bool fits(const mqtt::Publish &p) const {
        return p.topic.size() < HAUS_MQTT_MAX_TOPIC && p.payload.size() <= HAUS_MQTT_MAX_PAYLOAD;
    }
    constexpr bool full() const { return held; }
    constexpr void hold(const mqtt::Publish &p) {
        held = true;
        topicLength = p.topic.size();
        std::ranges::copy(p.topic, topic.begin());
        id = p.id;
    }
    constexpr void drop() { ++dropped; }
    constexpr bool holds(std::string_view t) const {
        return held && same(std::span{topic}.first(topicLength), Wire<128>{}.raw(t).view());
    }
};

constexpr mqtt::Limits kRecord{};

static_assert([] {
    std::array<std::uint8_t, HAUS_MQTT_BUF_SIZE> tx{};
    const std::size_t n = mqtt::connect(tx, kRecord, "haus-nano-1", "u", "p", 30U);
    const auto want = Wire<64>{}.u8(0x10).u8(29).str("MQTT").u8(4).u8(0xC2).u8(0).u8(30).str("haus-nano-1").str("u").str("p");
    std::array<std::uint8_t, 32> small{};
    const std::size_t bare = mqtt::connect(small, kRecord, "id", "", "", 0U);
    const auto anonymous = Wire<32>{}.u8(0x10).u8(14).str("MQTT").u8(4).u8(0x02).u8(0).u8(0).str("id");
    return n == want.n && same(std::span{tx}.first(n), want.view()) && bare == anonymous.n &&
           same(std::span{small}.first(bare), anonymous.view());
}(), "CONNECT: clean session, keepalive, client id, user name and password");

static_assert([] {
    std::array<std::uint8_t, HAUS_MQTT_BUF_SIZE> tx{};
    std::array<char, 600> id{};
    id.fill('c');
    const std::string_view fits{id.data(), 500U}; // 10 + 2 + 500 = 512 body bytes
    const std::string_view over{id.data(), 501U};
    return mqtt::connect(tx, kRecord, "", "u", "p", 1U) == 0U && mqtt::connect(tx, kRecord, "id", "", "p", 1U) == 0U &&
           mqtt::connect(tx, kRecord, std::string_view{"i\0d", 3}, "", "", 1U) == 0U &&
           mqtt::connect(tx, kRecord, "id", std::string_view{"u\0", 2}, "", 1U) == 0U &&
           mqtt::connect(tx, kRecord, fits, "", "", 1U) == 515U && mqtt::connect(tx, kRecord, over, "", "", 1U) == 0U &&
           mqtt::connect(std::span{tx}.first(514), kRecord, fits, "", "", 1U) == 0U;
}(), "CONNECT refuses an empty client id, a password without a user name, NUL and what does not fit");

static_assert([] {
    std::array<std::uint8_t, HAUS_MQTT_BUF_SIZE> tx{};
    const auto on = Wire<2>{}.raw("on");
    const std::size_t one = mqtt::publish(tx, kRecord, "haus/state", on.view(), 1U, false, 7U);
    const auto want1 = Wire<32>{}.u8(0x32).u8(16).str("haus/state").u8(0).u8(7).raw("on");
    if (one != want1.n || !same(std::span{tx}.first(one), want1.view())) return false;
    const std::size_t zero = mqtt::publish(tx, kRecord, "haus/state", on.view(), 0U, true, 7U);
    const auto want0 = Wire<32>{}.u8(0x31).u8(14).str("haus/state").raw("on");
    return zero == want0.n && same(std::span{tx}.first(zero), want0.view()) &&
           mqtt::publish(tx, kRecord, "t", {}, 0U, false, 0U) == 5U;
}(), "PUBLISH: QoS and retain flags, the id at QoS 1 only, an empty payload");

static_assert([] {
    std::array<std::uint8_t, HAUS_MQTT_BUF_SIZE> tx{};
    std::array<std::uint8_t, 600> payload{};
    std::array<char, 1100> topic{};
    topic.fill('t');
    const mqtt::Bytes most{payload.data(), 512U};
    const auto t = [&](std::size_t n) { return std::string_view{topic.data(), n}; };
    // 2 + 500 + 2 + 512 = 1016 body bytes at QoS 1; one more does not fit.
    return mqtt::publish(tx, kRecord, t(500), most, 1U, false, 1U) == 1019U &&
           mqtt::publish(tx, kRecord, t(501), most, 1U, false, 1U) == 0U &&
           mqtt::publish(tx, kRecord, t(1), {payload.data(), 513U}, 0U, false, 0U) == 0U &&
           mqtt::publish(tx, kRecord, "a", {}, 2U, false, 0U) == 0U &&
           mqtt::publish(tx, kRecord, "", {}, 0U, false, 0U) == 0U &&
           mqtt::publish(tx, kRecord, "a/+", {}, 0U, false, 0U) == 0U &&
           mqtt::publish(tx, kRecord, "a/#", {}, 0U, false, 0U) == 0U &&
           mqtt::publish(tx, kRecord, std::string_view{"a\0", 2}, {}, 0U, false, 0U) == 0U;
}(), "PUBLISH refuses QoS 2, an empty topic, wildcards, NUL, a payload over 512 bytes and what does not fit");

static_assert([] {
    std::array<std::uint8_t, HAUS_MQTT_BUF_SIZE> tx{};
    const std::size_t n = mqtt::subscribe(tx, kRecord, "haus/#", 1U, 2U);
    const auto want = Wire<16>{}.u8(0x82).u8(11).u8(0).u8(2).str("haus/#").u8(1);
    std::array<char, 300> f{};
    f.fill('f');
    const auto ok = [&](std::string_view filter) { return mqtt::subscribe(tx, kRecord, filter, 0U, 1U) != 0U; };
    return n == want.n && same(std::span{tx}.first(n), want.view()) && ok("#") && ok("+") && ok("/") && ok("a//b") &&
           ok("+/+") && ok("a/+/b") && ok("sport/tennis/#") && ok("/#") && !ok("") && !ok("a#") && !ok("a/#/b") &&
           !ok("#/") && !ok("a+") && !ok("+a") && !ok("a/b+") && !ok(std::string_view{"a\0", 2}) &&
           ok(std::string_view{f.data(), 251U}) && !ok(std::string_view{f.data(), 252U}) &&
           mqtt::subscribe(tx, kRecord, "a", 2U, 1U) == 0U;
}(), "SUBSCRIBE: one filter, valid by MQTT 3.1.1 §4.7.1, within 256 body bytes");

static_assert(mqtt::nextId(1U) == 2U && mqtt::nextId(0xFFFEU) == 0xFFFFU && mqtt::nextId(0xFFFFU) == 1U,
              "packet ids run 1..65535 and wrap past 0, which MQTT does not allow");

static_assert([] {
    std::array<std::uint8_t, 16400> out{};
    const auto size = [&](std::size_t body) {
        const std::size_t n = mqtt::frame(out, 0x30U, SIZE_MAX, [&](auto &w) {
            for (std::size_t i = 0; i < body; ++i) w.u8(0xAAU);
            return true;
        });
        return n - body;
    };
    const bool two = size(128U) == 3U && out[1] == 0x80U && out[2] == 0x01U;
    const bool edge = size(16383U) == 3U && out[1] == 0xFFU && out[2] == 0x7FU;
    return size(0U) == 2U && size(127U) == 2U && out[1] == 127U && two && edge && size(16384U) == 4U &&
           out[1] == 0x80U && out[2] == 0x80U && out[3] == 0x01U;
}(), "the remaining length is 1 to 4 bytes of 7 bits, least significant first");

static_assert([] {
    // A PUBLISH larger than the buffer, then a PINGRESP: the first is skipped whole.
    const auto wire = Wire<64>{}.u8(0x30).u8(20).str("t").fill(17, 'x').u8(0xD0).u8(0);
    Script s;
    s.reply = wire.view();
    std::array<std::uint8_t, 8> rx{};
    std::uint8_t header = 0U;
    std::size_t length = 0U;
    const bool skipped = mqtt::readPacket(s, rx, header, length) == mqtt::Read::kTooLarge && length == 20U;
    const bool next = mqtt::readPacket(s, rx, header, length) == mqtt::Read::kPacket && header == 0xD0U && length == 0U;
    return skipped && next && mqtt::readPacket(s, rx, header, length) == mqtt::Read::kNothing;
}(), "a packet larger than the buffer is read and discarded, so the stream stays in step");

static_assert([] {
    // A packet as large as the buffer is read into it; one byte more is skipped.
    const auto wire = Wire<32>{}.u8(0xB0).u8(8).fill(8, 'x').u8(0xB0).u8(9).fill(9, 'y');
    Script s;
    s.reply = wire.view();
    std::array<std::uint8_t, 8> rx{};
    std::uint8_t header = 0U;
    std::size_t length = 0U;
    const bool fits = mqtt::readPacket(s, rx, header, length) == mqtt::Read::kPacket && length == 8U && rx[7] == 'x';
    return fits && mqtt::readPacket(s, rx, header, length) == mqtt::Read::kTooLarge && length == 9U;
}(), "a packet that fills the buffer exactly is read, not skipped");

static_assert([] {
    std::array<std::uint8_t, 64> rx{};
    std::uint8_t header = 0U;
    std::size_t length = 0U;
    const auto read = [&](mqtt::Bytes wire) {
        Script s;
        s.reply = wire;
        return mqtt::readPacket(s, rx, header, length);
    };
    const auto cut = Wire<8>{}.u8(0x30).u8(5).u8(0).u8(1);
    // Four bytes that all continue: the fifth would end the number at 0, so a client that read it
    // would see an empty packet.
    const auto five = Wire<8>{}.u8(0xD0).fill(4, 0x80).u8(0x00);
    const auto most = Wire<8>{}.u8(0x30).fill(3, 0xFF).u8(0x7F);
    return read(cut.view()) == mqtt::Read::kBroken && read(Wire<2>{}.u8(0x30).view()) == mqtt::Read::kBroken &&
           read(five.view()) == mqtt::Read::kBroken && read(most.view()) == mqtt::Read::kBroken &&
           length == mqtt::kMaxRemaining && read({}) == mqtt::Read::kNothing;
}(), "a packet cut short or with a fifth length byte breaks the stream; an empty stream is no packet");

static_assert([] {
    mqtt::Publish p;
    const auto qos1 = Wire<32>{}.str("haus/cmd").u8(0x12).u8(0x34).raw("on");
    const bool one = mqtt::parsePublish(0x33U, qos1.view(), p) == mqtt::Parse::kOk && p.qos == 1U && p.retain &&
                     p.id == 0x1234U && same(p.topic, Wire<8>{}.raw("haus/cmd").view()) &&
                     same(p.payload, Wire<2>{}.raw("on").view());
    const auto qos0 = Wire<32>{}.str("t").raw("xy");
    const bool zero = mqtt::parsePublish(0x30U, qos0.view(), p) == mqtt::Parse::kOk && p.id == 0U && p.payload.size() == 2U;
    const auto nul = Wire<8>{}.str(std::string_view{"a\0", 2});
    const auto shortId = Wire<8>{}.str("t").u8(1), zeroId = Wire<8>{}.str("t").u8(0).u8(0);
    return one && zero && mqtt::parsePublish(0x34U, qos0.view(), p) == mqtt::Parse::kQos &&
           mqtt::parsePublish(0x36U, qos0.view(), p) == mqtt::Parse::kQos &&
           mqtt::parsePublish(0x30U, nul.view(), p) == mqtt::Parse::kMalformed &&
           mqtt::parsePublish(0x32U, shortId.view(), p) == mqtt::Parse::kMalformed &&
           mqtt::parsePublish(0x32U, zeroId.view(), p) == mqtt::Parse::kMalformed &&
           mqtt::parsePublish(0x30U, Wire<4>{}.u8(0).view(), p) == mqtt::Parse::kMalformed &&
           mqtt::parsePublish(0x30U, Wire<4>{}.u8(0).u8(3).raw("ab").view(), p) == mqtt::Parse::kMalformed;
}(), "PUBLISH parsing: topic, id at QoS 1, payload; QoS 2 and 3 and malformed bodies are told apart");

constexpr auto kOn = Wire<2>{}.raw("on");

static_assert([] {
    // The broker sends a QoS 1 PUBLISH before the PUBACK: it is held and acknowledged.
    const auto wire = Wire<64>{}.u8(0x32).u8(12).str("haus/cmd").u8(0).u8(9).u8(0x40).u8(2).u8(0).u8(7);
    Script s;
    s.reply = wire.view();
    Box box;
    std::array<std::uint8_t, HAUS_MQTT_BUF_SIZE> tx{}, rx{};
    const std::size_t n = mqtt::publish(tx, kRecord, "haus/state", kOn.view(), 1U, false, 7U);
    const bool done = mqtt::request(s, rx, box, std::span{tx}.first(n), mqtt::kPuback, 7U) == mqtt::Outcome::kDone;
    const auto sent = Wire<64>{}.u8(0x32).u8(16).str("haus/state").u8(0).u8(7).raw("on").u8(0x40).u8(2).u8(0).u8(9);
    return done && box.holds("haus/cmd") && box.id == 9U && box.dropped == 0U && same(s.output(), sent.view());
}(), "a PUBLISH that comes before an acknowledgement is held for the next poll, not lost");

static_assert([] {
    // Two PUBLISH packets and one too large for the record come before the PINGRESP.
    const auto wire = Wire<700>{}.u8(0x30).u8(4).str("a").u8('1').u8(0x32).u8(5).str("b").u8(0).u8(4).u8(0x30).u8(0x84).u8(4)
                          .str("c").fill(513, 'p').u8(0xD0).u8(0);
    Script s;
    s.reply = wire.view();
    s.chunk = 64U;
    Box box;
    std::array<std::uint8_t, HAUS_MQTT_BUF_SIZE> rx{};
    const bool done = mqtt::request(s, rx, box, mqtt::kPing, mqtt::kPingresp, 0U) == mqtt::Outcome::kDone;
    return done && box.holds("a") && box.dropped == 2U && same(s.output(), mqtt::kPing);
}(), "while one message is held, more are dropped, counted and not acknowledged");

static_assert([] {
    std::array<std::uint8_t, HAUS_MQTT_BUF_SIZE> rx{};
    const auto outcome = [&](mqtt::Bytes wire, std::uint8_t want, std::uint16_t id) {
        Script s;
        s.reply = wire;
        Box box;
        return mqtt::request(s, rx, box, mqtt::kPing, want, id);
    };
    const auto suback = [](unsigned id, unsigned code) { return Wire<8>{}.u8(0x90).u8(3).u8(id >> 8U).u8(id).u8(code); };
    Wire<128> flood;
    for (unsigned i = 0; i < mqtt::kMaxInterleaved; ++i) flood.u8(0x30).u8(4).str("a").u8('x');
    flood.u8(0xD0).u8(0);
    return outcome(suback(5, 1).view(), mqtt::kSuback, 5U) == mqtt::Outcome::kDone &&
           outcome(suback(5, 0x80).view(), mqtt::kSuback, 5U) == mqtt::Outcome::kFailed &&
           outcome(suback(6, 0).view(), mqtt::kSuback, 5U) == mqtt::Outcome::kFailed &&
           outcome(Wire<4>{}.u8(0x40).u8(2).u8(0).u8(4).view(), mqtt::kPuback, 5U) == mqtt::Outcome::kFailed &&
           outcome(Wire<4>{}.u8(0xD0).u8(1).u8(0).view(), mqtt::kPingresp, 0U) == mqtt::Outcome::kFailed &&
           outcome({}, mqtt::kPingresp, 0U) == mqtt::Outcome::kFailed &&
           outcome(Wire<4>{}.u8(0xD0).view(), mqtt::kPingresp, 0U) == mqtt::Outcome::kBroken &&
           outcome(Wire<8>{}.u8(0x34).u8(4).str("a").u8('x').view(), mqtt::kPingresp, 0U) == mqtt::Outcome::kBroken &&
           outcome(flood.view(), mqtt::kPingresp, 0U) == mqtt::Outcome::kFailed;
}(), "acknowledgements: id, granted QoS and length checked; a broken stream or QoS 2 ends the connection");

static_assert([] {
    std::array<std::uint8_t, HAUS_MQTT_BUF_SIZE> rx{};
    const auto wire = Wire<32>{}.u8(0x32).u8(7).str("t").u8(0).u8(3).raw("on");
    Script s;
    s.reply = wire.view();
    Box box;
    mqtt::Publish p;
    const bool message = mqtt::poll(s, rx, box, p) == mqtt::Polled::kMessage && p.id == 3U && same(p.payload, kOn.view());
    const auto acked = Wire<4>{}.u8(0x40).u8(2).u8(0).u8(3);
    Script failing;
    failing.reply = wire.view();
    failing.sendFailsAt = 0U;
    const bool unacked = mqtt::poll(failing, rx, box, p) == mqtt::Polled::kNone;
    Script big;
    const auto large = Wire<700>{}.u8(0x30).u8(0x85).u8(4).str("t").fill(514, 'p');
    big.reply = large.view();
    big.chunk = 64U;
    return message && same(s.output(), acked.view()) && unacked && mqtt::poll(big, rx, box, p) == mqtt::Polled::kNone &&
           box.dropped == 1U && big.at == large.n;
}(), "poll: a message is acknowledged at QoS 1; one too large for the record is dropped whole");

/** A connected socket, through TLS when given. */
struct Socket {
    haus_socket_t fd;
    const haus_tls_ops_t *tls;
    bool sendAll(mqtt::Bytes b) const { return haus_net_send_all(fd, tls, b.data(), b.size()); }
    int recvSome(std::span<std::uint8_t> b) const { return haus_net_recv_some(fd, tls, b.data(), b.size()); }
};

void store(const mqtt::Publish &p, haus_mqtt_message_t &m) {
    std::memset(&m, 0, sizeof m);
    std::ranges::copy(p.topic, m.topic);
    std::ranges::copy(p.payload, m.payload);
    m.payload_len = p.payload.size();
    m.qos = p.qos;
    m.retain = p.retain;
    m.dup = p.dup;
    m.packet_id = p.id;
}

/** The C record as the core's inbox. */
struct Record {
    haus_mqtt_client_t &c;
    bool fits(const mqtt::Publish &p) const {
        return p.topic.size() < HAUS_MQTT_MAX_TOPIC && p.payload.size() <= HAUS_MQTT_MAX_PAYLOAD;
    }
    bool full() const { return c.has_held; }
    void hold(const mqtt::Publish &p) {
        store(p, c.held);
        c.has_held = true;
    }
    void drop() {
        if (c.dropped < UINT16_MAX) ++c.dropped;
    }
};

/** Closes the connection without DISCONNECT: it is out of step, or the broker broke the protocol. */
void end(haus_mqtt_client_t &c) {
    if (c.tls != nullptr && haus_socket_valid(c.fd)) c.tls->close_tls(c.tls->tls_ctx);
    if (haus_socket_valid(c.fd)) haus_platform_close(c.fd);
    c.fd = HAUS_INVALID_SOCKET;
    c.tls = nullptr;
    c.connected = false;
}

bool exchange(haus_mqtt_client_t &c, std::size_t n, std::uint8_t want, std::uint16_t id) {
    Socket s{c.fd, c.tls};
    Record r{c};
    const mqtt::Outcome o = mqtt::request(s, c.rx_buf, r, std::span{c.tx_buf}.first(n), want, id);
    if (o == mqtt::Outcome::kBroken) end(c);
    return o == mqtt::Outcome::kDone;
}

bool usable(const haus_tls_ops_t *tls) {
    return tls == nullptr ||
           (tls->connect_tls != nullptr && tls->send_tls != nullptr && tls->recv_tls != nullptr && tls->close_tls != nullptr);
}

void wipeTx(haus_mqtt_client_t &c) { haus::crypto::zeroize(std::span<std::uint8_t>(c.tx_buf)); }

int pollImpl(haus_mqtt_client_t *c, haus_mqtt_message_t *out, bool nonblock) {
    if (!c || !out) return nonblock ? -1 : 0;
    if (c->has_held) { std::memcpy(out, &c->held, sizeof *out); c->has_held = false; return 1; }
    if (!c->connected || !haus_socket_valid(c->fd)) return nonblock ? -1 : 0;
    if (nonblock && !(c->tls && c->tls_pending && c->tls_pending(c->tls->tls_ctx))) {
        const int rdy = haus_platform_wait_readable(c->fd, 0U);
        if (rdy == 0) return 0;
        if (rdy < 0) { end(*c); return -1; }
    }
    Socket s{c->fd, c->tls};
    Record r{*c};
    mqtt::Publish p{};
    const mqtt::Polled got = mqtt::poll(s, c->rx_buf, r, p, nonblock);
    if (got == mqtt::Polled::kBroken) { end(*c); return -1; }
    if (got != mqtt::Polled::kMessage) return 0;
    store(p, *out);
    return 1;
}

} // namespace

extern "C" {

void haus_mqtt_init(haus_mqtt_client_t *c, uint16_t keepalive_s) {
    if (!c) return;
    std::memset(c, 0, sizeof *c);
    c->fd = HAUS_INVALID_SOCKET;
    c->next_pkt_id = 1U;
    c->keepalive_s = keepalive_s != 0U ? keepalive_s : 30U;
    pool::init(c->backoff, 1000U, 60000U);
}

bool haus_mqtt_connect_ex(haus_mqtt_client_t *c, const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                          const char *sni_host, const char *client_id, const char *username, const char *password,
                          const haus_mqtt_will_t *will, bool clean_session, const haus_tls_ops_t *tls,
                          uint32_t timeout_ms) {
    if (!c || !policy || !addr || text(client_id).empty() || !usable(tls)) return false;
    auto *pendingFn = c->tls_pending;
    haus_mqtt_disconnect(c);
    c->tls_pending = pendingFn;
    mqtt::Will w{};
    const mqtt::Will *wp = nullptr;
    if (will && will->topic && will->topic[0]) {
        if (!will->payload && will->payload_len) return false;
        w = {will->topic, will->payload ? mqtt::Bytes{will->payload, will->payload_len} : mqtt::Bytes{}, will->qos, will->retain};
        wp = &w;
    }
    const std::size_t n =
        mqtt::connect(c->tx_buf, mqtt::Limits{}, client_id, text(username), text(password), c->keepalive_s, wp, clean_session);
    if (!n) return false;
    const haus_socket_t fd =
        haus_net_tcp_connect(policy, addr, tls ? HAUS_NET_CAP_MQTTS : HAUS_NET_CAP_MQTT, timeout_ms);
    if (!haus_socket_valid(fd)) { wipeTx(*c); return false; }
    std::array<char, 64> host{};
    const char *sni = (sni_host && sni_host[0]) ? sni_host : (net::format(*addr, host) > 0 ? host.data() : nullptr);
    if (!sni || (tls && tls->connect_tls(tls->tls_ctx, fd, sni) != 0)) {
        wipeTx(*c); haus_platform_close(fd); return false;
    }
    c->fd = fd; c->tls = tls;
    Socket s{fd, tls};
    const bool ok = mqtt::handshake(s, std::span{c->tx_buf}.first(n), c->rx_buf);
    wipeTx(*c);
    if (!ok) { end(*c); return false; }
    c->connected = true;
    pool::reset(c->backoff);
    return true;
}

bool haus_mqtt_connect(haus_mqtt_client_t *c, const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                       const char *client_id, const char *username, const char *password, const haus_tls_ops_t *tls,
                       uint32_t timeout_ms) {
    return haus_mqtt_connect_ex(c, policy, addr, nullptr, client_id, username, password, nullptr, true, tls, timeout_ms);
}

bool haus_mqtt_publish(haus_mqtt_client_t *c, const char *topic, const uint8_t *payload, size_t payload_len, uint8_t qos,
                       bool retain) {
    if (!c || !c->connected || !topic || (!payload && payload_len > 0U)) return false;
    const std::uint16_t id = c->next_pkt_id;
    const mqtt::Bytes body = payload ? mqtt::Bytes{payload, payload_len} : mqtt::Bytes{};
    const std::size_t n = mqtt::publish(c->tx_buf, mqtt::Limits{}, topic, body, qos, retain, id);
    if (!n) return false;
    if (qos == 1U) c->next_pkt_id = mqtt::nextId(id);
    return exchange(*c, n, qos == 1U ? mqtt::kPuback : 0U, id);
}

bool haus_mqtt_subscribe(haus_mqtt_client_t *c, const char *topic_filter, uint8_t qos) {
    if (!c || !c->connected || !topic_filter) return false;
    const std::uint16_t id = c->next_pkt_id;
    const std::size_t n = mqtt::subscribe(c->tx_buf, mqtt::Limits{}, topic_filter, qos, id);
    if (!n) return false;
    c->next_pkt_id = mqtt::nextId(id);
    return exchange(*c, n, mqtt::kSuback, id);
}

bool haus_mqtt_unsubscribe(haus_mqtt_client_t *c, const char *topic_filter) {
    if (!c || !c->connected || !topic_filter) return false;
    const std::uint16_t id = c->next_pkt_id;
    const std::size_t n = mqtt::unsubscribe(c->tx_buf, mqtt::Limits{}, topic_filter, id);
    if (!n) return false;
    c->next_pkt_id = mqtt::nextId(id);
    return exchange(*c, n, mqtt::kUnsuback, id);
}

bool haus_mqtt_ping(haus_mqtt_client_t *c) {
    if (!c || !c->connected) return false;
    std::ranges::copy(mqtt::kPing, c->tx_buf);
    return exchange(*c, mqtt::kPing.size(), mqtt::kPingresp, 0U);
}

bool haus_mqtt_poll(haus_mqtt_client_t *c, haus_mqtt_message_t *out_msg) { return pollImpl(c, out_msg, false) == 1; }
int haus_mqtt_poll_nonblock(haus_mqtt_client_t *c, haus_mqtt_message_t *out_msg) { return pollImpl(c, out_msg, true); }

void haus_mqtt_disconnect(haus_mqtt_client_t *c) {
    if (!c) return;
    if (c->connected && haus_socket_valid(c->fd))
        (void)haus_net_send_all(c->fd, c->tls, mqtt::kBye.data(), mqtt::kBye.size());
    end(*c);
}

} // extern "C"
