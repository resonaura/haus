/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Sessions of the MQTT differential test. A session is a connect and a list of calls with the
 * broker's bytes for each. The new client reads `mine`; the C client reads `ref`, the same
 * stream where both behave alike, rewritten where the new client corrects the C code:
 *   - a PUBLISH that came before an acknowledgement is held for the next poll; the C client
 *     reads it after the acknowledgement instead (it failed the call and lost the message);
 *   - a message too large for the record, or one that comes while another is held, is dropped
 *     whole; the C client reads nothing in its place (or a placeholder where it would have
 *     truncated the payload or lost step with the stream);
 *   - a call the new client refuses but the C client sent is not run on the C client, and a
 *     broken stream or a QoS 2 PUBLISH ends the session for the new client only.
 * Each call also carries what the new client must return and send.
 */

#pragma once

#include "wire.hpp"

#include <optional>
#include <string>
#include <vector>

namespace mqtttest {

struct Message {
    std::string topic, payload;
    unsigned qos = 0U;
    bool retain = false;
    uint16_t id = 0U;
    bool operator==(const Message &) const = default;
};

enum class Kind : uint8_t { kPublish, kSubscribe, kPing, kPoll };

/** Why the new client parts from the C client on a call. */
enum class Part : uint8_t { kNone, kTopic, kNull, kId, kFilter, kHeld, kDropped, kEnds, kCount };

struct Op {
    Kind kind = Kind::kPoll;
    std::string topic; // topic name or filter
    std::string payload;
    bool null = false; // a payload length with no payload
    unsigned qos = 0U;
    bool retain = false;
    // What the new client does.
    bool refused = false; // refused a call the C client sent: not run on the C client
    bool result = false;
    bool ends = false; // ended the connection: the session stops, not run on the C client
    std::optional<Message> message;
    unsigned dropped = 0U;
    std::string sent;
    Part part = Part::kNone;
};

struct Session {
    std::string id, user, pass;
    uint16_t keepalive = 30U;
    int handshake = 0;
    bool denied = false; // the policy does not allow MQTT (or MQTTS) to the broker
    bool refused = false; // the new client refuses the CONNECT the C client sent
    bool connected = false;
    std::string connectSent;
    std::string mine, ref;
    std::vector<Op> ops;
    bool failures = false; // sends fail past a point: compared with the C client only
    uint16_t firstId = 1U; // the packet id both clients start from
    bool unread = false;   // the broker sent bytes the client does not read: no plain-socket replay
};

class Writer {
  public:
    Writer(Random &rng, bool failures) : rng_(rng) { s_.failures = failures; }

    Session make() {
        connect();
        const uint32_t calls = s_.connected ? 1U + rng_.below(10U) : 2U;
        for (uint32_t i = 0; i < calls && !over_; ++i) call();
        if (held_) call(); // a held message is polled before the session closes
        return s_;
    }

  private:
    /** A fitting message: topic under 128 bytes, payload up to 512. */
    Message message() {
        Message m;
        m.topic = rng_.chance(10) ? text(rng_, 127U) : text(rng_, size(rng_, 1U, 40U));
        const uint32_t p = rng_.below(10U);
        m.payload = bytes(rng_, p == 0U ? 512U : p == 1U ? size(rng_, 100U, 512U) : size(rng_, 0U, 30U));
        m.qos = rng_.below(2U);
        m.retain = rng_.chance(4);
        m.id = m.qos == 0U ? 0U : static_cast<uint16_t>(1U + (rng_.next() % 65535U)); // MQTT-2.3.1-1: non-zero for QoS 1
        return m;
    }
    std::string wire(const Message &m) {
        return publish(m.qos, m.retain, m.qos == 1U && rng_.chance(4), m.topic, m.id, m.payload);
    }

    /** A PUBLISH the record cannot keep, and whether it fits the 1 KiB buffer at all. */
    std::string unfit(bool &inBuffer) {
        const uint32_t k = rng_.below(3U);
        inBuffer = k < 2U;
        if (k == 0U) return publish(rng_.below(2U), false, false, text(rng_, size(rng_, 128U, 300U)), 1U, "x");
        if (k == 1U) return publish(rng_.below(2U), false, false, "t", 1U, bytes(rng_, size(rng_, 513U, 1010U)));
        return publish(rng_.below(2U), false, false, text(rng_, 20U), 1U, bytes(rng_, size(rng_, 1030U, 5000U)));
    }

    /** Bytes that end the connection: a QoS 2 or 3 PUBLISH, a malformed one, or a packet cut short. */
    std::string breaking() {
        switch (rng_.below(9U)) {
        case 0: return publish(2U, false, false, "t", 1U, "x");
        case 1: return packet(0x36U, str("t") + u16(1) + "x");
        case 2: return packet(0x30U, std::string(1, '\0'));
        case 3: return packet(0x30U, u16(10) + "abc");
        case 4: return packet(0x32U, str("t") + "\x01");
        case 5: return packet(0x30U, str(std::string("a\0b", 3)) + "x");
        case 6: // QoS 2 in a packet that fills the receive buffer exactly (topic "t" takes 3 bytes)
            return publish(2U, false, false, "t", 1U, std::string(HAUS_MQTT_BUF_SIZE - 3U, 'x'));
        case 7: // a fifth length byte that would end the number at an empty PINGRESP
            s_.unread = true;
            return std::string("\xD0\x80\x80\x80\x80\x00", 6);
        default: {
            const std::string p = publish(0U, false, false, "topic", 0U, "payload");
            // A length that runs past four bytes; nothing follows, so a closing client leaves no byte
            // unread (that would make its socket reset and lose what the broker had not read yet).
            if (rng_.chance(3)) return std::string("\x30\xFF\xFF\xFF\xFF", 5);
            return p.substr(0, rng_.below(static_cast<uint32_t>(p.size() - 1U)) + 1U);
        }
        }
    }

    void both(const std::string &b) {
        s_.mine += b;
        s_.ref += b;
    }

    void connect() {
        const uint32_t who = rng_.below(20U);
        s_.id = rng_.chance(50) ? "" : rng_.chance(30) ? letters(rng_, 480U, 510U) : letters(rng_, 1U, 23U);
        if (who < 14U) s_.user = letters(rng_, 1U, 20U);
        if (who < 10U || who >= 18U) s_.pass = text(rng_, size(rng_, 1U, 20U));
        s_.keepalive = rng_.chance(10) ? 0U : static_cast<uint16_t>(rng_.next());
        s_.handshake = rng_.chance(30) ? -1 : 0;
        s_.denied = rng_.chance(25);
        if (rng_.chance(8)) s_.firstId = static_cast<uint16_t>(0xFFFFU - rng_.below(3U));
        id_ = s_.firstId;
        const uint16_t keepalive = s_.keepalive == 0U ? 30U : s_.keepalive;
        if (s_.id.empty()) return;
        const std::string wire = mqtttest::connect(s_.id, s_.user, s_.pass, keepalive);
        if ((s_.user.empty() && !s_.pass.empty()) || wire.size() > 3U + 512U) {
            s_.refused = true;
            over_ = true;
            return;
        }
        if (s_.handshake != 0 || s_.denied) return;
        s_.connectSent = wire;
        const uint32_t r = rng_.below(100U);
        if (r < 80U) both(packet(0x20U, std::string("\0\0", 2)));
        else if (r < 85U) both(packet(0x20U, std::string("\x01\0", 2)));
        else if (r < 88U) both(packet(0x20U, std::string("\0\x05", 2)));
        else if (r < 91U) both(rng_.chance(2) ? packet(0x20U, std::string(3, '\0')) : packet(0x30U, str("t")));
        else if (r < 94U) both(packet(0x20U, std::string("\0\0", 2)).substr(0, 1U + rng_.below(3U)));
        else if (r < 96U) both(packet(0x20U, bytes(rng_, 2000U)));
        s_.connected = r < 85U;
        if (!s_.connected) ended_ = true;
    }

    void call() {
        Op op;
        const uint32_t k = held_ ? 99U : rng_.below(100U);
        op.kind = k < 35U ? Kind::kPublish : k < 50U ? Kind::kSubscribe : k < 60U ? Kind::kPing : Kind::kPoll;
        if (op.kind == Kind::kPublish) publishCall(op);
        else if (op.kind == Kind::kSubscribe) subscribeCall(op);
        else if (op.kind == Kind::kPing) {
            op.sent = s_.connected && !closed_ ? kPingreq : "";
            if (!op.sent.empty()) awaitReply(op, kPingresp, rng_.chance(2) ? packet(0xD0U, std::string(1, '\0')) : puback(1));
        } else pollCall(op);
        s_.ops.push_back(op);
    }

    bool live() const { return s_.connected && !closed_; }

    void publishCall(Op &op) {
        op.qos = rng_.chance(15) ? 2U : rng_.below(2U);
        op.retain = rng_.chance(4);
        const uint32_t t = rng_.below(100U);
        op.topic = t < 80U ? topicName(rng_) : t < 88U ? badTopic(rng_) : letters(rng_, 400U, 520U);
        const uint32_t p = rng_.below(100U);
        const size_t n = p < 80U   ? size(rng_, 0U, 40U)
                         : p < 90U ? size(rng_, 400U, 600U)
                         : p < 95U ? 512U + rng_.below(2U)
                                   : 0U;
        op.payload = bytes(rng_, n);
        op.null = !op.payload.empty() && rng_.chance(20);
        if (!live()) return;
        const size_t body = 2U + op.topic.size() + (op.qos == 1U ? 2U : 0U) + op.payload.size();
        if (op.qos > 1U || op.payload.size() > 512U) return; // the C client refuses these too
        if (op.null) return part(op, Part::kNull);
        if (!validTopic(op.topic)) return 2U + op.topic.size() > 1016U ? void() : part(op, Part::kTopic);
        if (body > 1016U) return op.qos == 1U && 2U + op.topic.size() <= 1016U ? part(op, Part::kId) : void();
        op.sent = publish(op.qos, op.retain, false, op.topic, id_, op.payload);
        if (op.qos == 0U) {
            op.result = true;
            return;
        }
        const uint16_t id = take();
        awaitReply(op, puback(id), rng_.chance(2) ? puback(static_cast<uint16_t>(id + 1U)) : suback(id, 0U));
    }

    void subscribeCall(Op &op) {
        op.qos = rng_.chance(15) ? 2U : rng_.below(2U);
        const uint32_t f = rng_.below(100U);
        op.topic = f < 75U ? filter(rng_, true) : f < 85U ? filter(rng_, false) : f < 92U ? letters(rng_, 245U, 260U) : "#";
        if (!live() || op.qos > 1U) return;
        if (!validFilter(op.topic)) return part(op, Part::kFilter);
        if (op.topic.size() > 251U) return part(op, Part::kId);
        const uint16_t id = take();
        op.sent = subscribe(op.topic, op.qos, id);
        const unsigned granted = rng_.chance(10) ? 0x80U : rng_.below(op.qos + 1U);
        awaitReply(op, suback(id, granted), suback(static_cast<uint16_t>(id + 1U), 0U));
        if (granted == 0x80U && op.result) op.result = false;
    }

    void part(Op &op, Part why) {
        op.refused = true;
        op.part = why;
    }

    uint16_t take() {
        const uint16_t id = id_;
        id_ = id_ == 0xFFFFU ? 1U : static_cast<uint16_t>(id_ + 1U);
        return id;
    }

    /** The broker's answer to a call that waits for `ack`; `wrong` is an answer that fails it. */
    void awaitReply(Op &op, const std::string &ack, const std::string &wrong) {
        if (ended_) return;
        const uint32_t r = rng_.below(100U);
        const bool plain = s_.failures;
        if (r < 55U || (plain && r >= 63U && r < 82U) || r >= 95U) {
            both(ack);
            op.result = true;
        } else if (r < 63U) both(wrong);
        else if (r < 73U || (r >= 78U && r < 82U)) {
            const Message first = message();
            const std::string firstWire = wire(first);
            s_.mine += firstWire;
            if (r >= 78U) {
                bool inBuffer = false;
                s_.mine += rng_.chance(2) ? wire(message()) : unfit(inBuffer);
                op.dropped = 1U;
                op.part = Part::kDropped;
            }
            s_.mine += ack;
            s_.ref += ack + firstWire;
            if (first.qos == 1U) op.sent += puback(first.id);
            op.result = true;
            held_ = first;
            if (op.part == Part::kNone) op.part = Part::kHeld;
        } else if (r < 78U) {
            bool inBuffer = false;
            s_.mine += unfit(inBuffer) + ack;
            s_.ref += ack;
            op.result = true;
            op.dropped = 1U;
            op.part = Part::kDropped;
        } else if (r < 86U) {
            s_.mine += packet(0xB0U, bytes(rng_, size(rng_, 1030U, 3000U)));
            s_.ref += kPlaceholder;
        } else if (r < 90U && !plain) {
            s_.mine += breaking();
            end(op);
        } else ended_ = true;
    }

    void end(Op &op) {
        op.ends = true;
        op.part = Part::kEnds;
        closed_ = true;
        over_ = true;
    }

    void pollCall(Op &op) {
        if (held_) {
            op.message = held_;
            op.result = true;
            held_.reset();
            return;
        }
        if (!live() || ended_) return;
        const uint32_t r = rng_.below(100U);
        const bool plain = s_.failures;
        if (r < 50U || r >= 90U || (plain && r >= 58U && r < 75U)) {
            const Message m = message();
            both(wire(m));
            op.message = m;
            op.result = true;
            if (m.qos == 1U) op.sent = puback(m.id);
        } else if (r < 58U) {
            const uint32_t k = rng_.below(4U);
            both(k == 0U ? kPingresp : k == 1U ? puback(1) : k == 2U ? suback(1, 0U) : kPlaceholder);
        } else if (r < 64U) {
            both(publish(rng_.below(2U), false, false, text(rng_, size(rng_, 128U, 300U)), 9U, "x"));
            op.dropped = 1U;
        } else if (r < 75U) {
            bool inBuffer = false;
            s_.mine += unfit(inBuffer);
            s_.ref += kPlaceholder;
            op.dropped = 1U;
            op.part = Part::kDropped;
        } else if (r < 80U) {
            s_.mine += packet(0xB0U, bytes(rng_, size(rng_, 1030U, 3000U)));
            s_.ref += kPlaceholder;
        } else if (r < 85U && !plain) {
            s_.mine += breaking();
            end(op);
        } else ended_ = true;
    }

    Random &rng_;
    Session s_;
    uint16_t id_ = 1U;
    std::optional<Message> held_;
    bool ended_ = false;  // the broker sends nothing more
    bool closed_ = false; // the new client ended the connection
    bool over_ = false;   // no more calls
};

} // namespace mqtttest
