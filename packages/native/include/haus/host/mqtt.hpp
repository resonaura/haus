/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Host profile of the MQTT client core: packets and messages up to a configured size instead
 * of the embedded record's 1 KiB buffers, through the same builders, reader and exchanges. The
 * caller owns the stream and ends the connection when an exchange reports kBroken.
 */

#pragma once

#include "haus/net/mqtt.hpp"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace haus::mqtt {

struct HostMessage {
    std::string topic;
    std::vector<std::uint8_t> payload;
    std::uint8_t qos = 0U;
    bool retain = false;
    std::uint16_t id = 0U;
};

/** Packet bodies a session reads; it drops messages with a longer topic or payload. */
struct Receive {
    std::size_t packet = 65536U;
    std::size_t topic = SIZE_MAX;
    std::size_t payload = SIZE_MAX;
};

class HostSession {
  public:
    HostSession(const Limits &limits, const Receive &receive)
        : limits_(limits), receive_(receive), tx_(5U + std::max({limits.connect, limits.publish, limits.subscribe})),
          rx_(receive.packet) {}

    template <Stream S>
    bool open(S &s, std::string_view clientId, std::string_view username, std::string_view password,
              std::uint16_t keepalive) {
        const std::size_t n = connect(tx_, limits_, clientId, username, password, keepalive);
        return n != 0U && handshake(s, std::span{tx_}.first(n), rx_);
    }

    template <Stream S> Outcome publish(S &s, std::string_view topic, Bytes payload, std::uint8_t qos, bool retain) {
        const std::size_t n = mqtt::publish(tx_, limits_, topic, payload, qos, retain, nextId_);
        if (n == 0U) return Outcome::kFailed;
        const std::uint16_t id = nextId_;
        if (qos == 1U) nextId_ = nextId(id);
        Box box{*this};
        return request(s, rx_, box, std::span{tx_}.first(n), qos == 1U ? kPuback : 0U, id);
    }

    template <Stream S> Outcome subscribe(S &s, std::string_view filter, std::uint8_t qos) {
        const std::size_t n = mqtt::subscribe(tx_, limits_, filter, qos, nextId_);
        if (n == 0U) return Outcome::kFailed;
        const std::uint16_t id = nextId_;
        nextId_ = nextId(id);
        Box box{*this};
        return request(s, rx_, box, std::span{tx_}.first(n), kSuback, id);
    }

    template <Stream S> Outcome ping(S &s) {
        Box box{*this};
        return request(s, rx_, box, kPing, kPingresp, 0U);
    }

    /** The held message if there is one, else the next packet's. */
    template <Stream S> Polled poll(S &s, HostMessage &out) {
        if (held_) {
            out = std::move(*held_);
            held_.reset();
            return Polled::kMessage;
        }
        Box box{*this};
        Publish p;
        const Polled got = mqtt::poll(s, rx_, box, p);
        if (got == Polled::kMessage) out = copy(p);
        return got;
    }

    std::uint16_t next() const { return nextId_; }
    std::uint32_t dropped() const { return dropped_; }
    bool holding() const { return held_.has_value(); }

  private:
    struct Box {
        HostSession &self;
        bool fits(const Publish &p) const {
            return p.topic.size() <= self.receive_.topic && p.payload.size() <= self.receive_.payload;
        }
        bool full() const { return self.held_.has_value(); }
        void hold(const Publish &p) { self.held_ = copy(p); }
        void drop() { ++self.dropped_; }
    };

    static HostMessage copy(const Publish &p) {
        HostMessage m;
        m.topic.assign(p.topic.begin(), p.topic.end());
        m.payload.assign(p.payload.begin(), p.payload.end());
        m.qos = p.qos;
        m.retain = p.retain;
        m.id = p.id;
        return m;
    }

    Limits limits_;
    Receive receive_;
    std::vector<std::uint8_t> tx_;
    std::vector<std::uint8_t> rx_;
    std::optional<HostMessage> held_;
    std::uint16_t nextId_ = 1U;
    std::uint32_t dropped_ = 0U;
};

} // namespace haus::mqtt
