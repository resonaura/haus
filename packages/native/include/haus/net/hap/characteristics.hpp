/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Characteristics over a verified session: reading, writing and (un)subscribing, and the
 * notifications that follow. Values are typed and written as JSON, so a string cannot change the
 * request. A 207 Multi-Status answer is read item by item: success is per characteristic, with
 * HAP's status codes, never assumed for the whole request.
 */

#pragma once

#include "haus/net/hap.h"
#include "haus/net/hap/database.hpp"
#include "haus/net/hap/message.hpp"
#include "haus/net/hap/types.hpp"
#include "haus/wire/json.hpp"

#include <array>
#include <cstdint>
#include <span>
#include <string_view>
#include <type_traits>

namespace haus::hap {

/** HAP status codes an accessory reports per characteristic. */
namespace status {
inline constexpr std::int32_t kSuccess = 0, kInsufficientPrivileges = -70401, kServiceCommunication = -70402,
                              kBusy = -70403, kReadOnly = -70404, kWriteOnly = -70405, kNotificationUnsupported = -70406,
                              kOutOfResources = -70407, kTimeout = -70408, kNoResource = -70409, kInvalidValue = -70410,
                              kInsufficientAuthorization = -70411;
// Not from the accessory: an item the answer did not mention, or whose status was malformed.
inline constexpr std::int32_t kMissing = 1, kMalformed = 2;
} // namespace status

using Value = haus_hap_value_t;
using Item = haus_hap_item_t;

constexpr Value nullValue() { return Value{HAUS_HAP_VALUE_NULL, false, 0, nullptr, 0U}; }
constexpr Value boolValue(bool b) { return Value{HAUS_HAP_VALUE_BOOL, b, 0, nullptr, 0U}; }
constexpr Value intValue(std::int64_t i) { return Value{HAUS_HAP_VALUE_INT, false, i, nullptr, 0U}; }
constexpr Value textValue(haus_hap_value_kind_t kind, std::string_view t) {
    return Value{kind, false, 0, t.data(), t.size()};
}
constexpr std::string_view text(const Value &v) { return v.text != nullptr ? std::string_view(v.text, v.text_len) : std::string_view{}; }

/** An answer's status, and whether it had a body. */
struct Answer {
    std::uint16_t status = 0U;
    bool body = false;
};

namespace detail {

/** A JSON integer that fits int64, or nullopt. */
constexpr std::optional<std::int64_t> integer(std::string_view t) {
    for (const char c : t)
        if (c == '.' || c == 'e' || c == 'E') return std::nullopt;
    return wire::integer(t).and_then([&](std::int64_t v) -> std::optional<std::int64_t> {
        // wire::integer saturates; a saturated value is only right when the text says so.
        if ((v == INT64_MAX && t != "9223372036854775807") || (v == INT64_MIN && t != "-9223372036854775808"))
            return std::nullopt;
        return v;
    });
}

/** The JSON a value is written as; false when it cannot be (a Number that is not JSON). */
constexpr bool writeValue(wire::Text &w, const Value &v) {
    switch (v.kind) {
    case HAUS_HAP_VALUE_NULL: w.text("null"); return true;
    case HAUS_HAP_VALUE_BOOL: w.text(v.flag ? "true" : "false"); return true;
    case HAUS_HAP_VALUE_INT:
        if (v.integer < 0) w.put('-');
        w.decimal(v.integer < 0 ? 0U - static_cast<std::uint64_t>(v.integer) : static_cast<std::uint64_t>(v.integer));
        return true;
    case HAUS_HAP_VALUE_NUMBER: {
        // A JSON number, checked by the reader's own grammar.
        struct Sink {
            bool one = false;
            constexpr void open(std::string_view, bool) {}
            constexpr void close(bool) {}
            constexpr void scalar(std::string_view, json::Scalar k, std::string_view, bool) {
                one = k == json::Scalar::Number;
            }
        } sink;
        json::Reader<1U, 40U> r;
        if (v.text == nullptr) return false;
        const std::string_view t = text(v);
        r.feed(std::span(reinterpret_cast<const std::uint8_t *>(t.data()), t.size()), sink);
        if (r.finish(sink) != json::Status::Done || !sink.one) return false;
        w.text(t);
        return true;
    }
    case HAUS_HAP_VALUE_STRING:
        if (v.text == nullptr && v.text_len > 0U) return false;
        json::string(w, text(v));
        return true;
    }
    return false;
}

} // namespace detail

/** Non-templated HAP characteristics visitor core (shared across all OnItem callbacks). */
class ItemsCore {
public:
    using EmitFn = void (*)(void *, const Item &);
    constexpr ItemsCore(EmitFn fn, void *ctx) : fn_(fn), ctx_(ctx) {}

    constexpr bool ok() const { return ok_ && seen_; }
    constexpr std::int32_t status() const { return status_; }

    HAUS_WIRE_NOINLINE constexpr void open(std::string_view key, bool object) {
        ++depth_;
        if (depth_ == 1U && !object) ok_ = false;
        if (depth_ == 2U && key == "characteristics") {
            inList_ = !object;
            seen_ = seen_ || !object;
            if (object) ok_ = false;
        } else if (depth_ == 3U && inList_) {
            if (!object) ok_ = false;
            item_ = Item{};
            item_.value = nullValue();
            haveAid_ = haveIid_ = false;
        } else if (depth_ == 4U && inList_ && key == "value") {
            ok_ = false; // HAP values are scalars
        }
    }

    HAUS_WIRE_NOINLINE constexpr void close(bool) {
        if (depth_ == 3U && inList_) {
            if (!haveAid_ || !haveIid_) ok_ = false;
            else if (ok_ && fn_ != nullptr) fn_(ctx_, item_);
        }
        if (depth_ == 2U) inList_ = false;
        if (depth_ > 0U) --depth_;
    }

    HAUS_WIRE_NOINLINE constexpr void scalar(std::string_view key, json::Scalar kind, std::string_view text, bool cut) {
        if ((depth_ == 1U && key == "characteristics") || (depth_ == 2U && inList_)) ok_ = false;
        if (depth_ == 1U && key == "status") {
            const auto v = kind == json::Scalar::Number ? detail::integer(text) : std::nullopt;
            status_ = v && *v >= INT32_MIN && *v <= INT32_MAX ? static_cast<std::int32_t>(*v) : status::kMalformed;
        }
        if (depth_ != 3U || !inList_) return;
        if (key == "aid" || key == "iid") {
            const auto v = kind == json::Scalar::Number ? detail::positive(text) : std::nullopt;
            if (!v) ok_ = false;
            (key == "aid" ? item_.aid : item_.iid) = v.value_or(0U);
            (key == "aid" ? haveAid_ : haveIid_) = v.has_value();
        } else if (key == "status") {
            const auto v = kind == json::Scalar::Number ? detail::integer(text) : std::nullopt;
            item_.status = v && *v >= INT32_MIN && *v <= INT32_MAX ? static_cast<std::int32_t>(*v) : status::kMalformed;
        } else if (key == "value") {
            item_.has_value = true;
            item_.cut = cut;
            switch (kind) {
            case json::Scalar::True:
            case json::Scalar::False: item_.value = boolValue(kind == json::Scalar::True); break;
            case json::Scalar::Null: item_.value = nullValue(); break;
            case json::Scalar::String: item_.value = textValue(HAUS_HAP_VALUE_STRING, keep(text)); break;
            case json::Scalar::Number:
                if (const auto i = detail::integer(text)) item_.value = intValue(*i);
                else item_.value = textValue(HAUS_HAP_VALUE_NUMBER, keep(text));
                break;
            }
        }
    }

private:
    constexpr std::string_view keep(std::string_view text) {
        const std::size_t n = std::min(text.size(), text_.size());
        for (std::size_t i = 0; i < n; ++i) text_[i] = text[i];
        if (n < text.size()) item_.cut = true;
        return {text_.data(), n};
    }

    EmitFn fn_ = nullptr;
    void *ctx_ = nullptr;
    Item item_{};
    std::array<char, 96> text_{};
    std::size_t depth_ = 0U;
    std::int32_t status_ = 0;
    bool inList_ = false, seen_ = false, ok_ = true, haveAid_ = false, haveIid_ = false;
};

template <class OnItem> class Items : public ItemsCore {
public:
    constexpr explicit Items(OnItem &onItem)
        : ItemsCore([](void *c, const Item &it) { (*static_cast<OnItem *>(c))(it); }, &onItem) {}
};

/** "/characteristics?id=1.10,1.11" for `count` (aid, iid) pairs from `at(i)`; 0 when an id is 0 or they do not fit. */
template <class At> constexpr std::size_t readPath(std::size_t count, At &&at, std::span<char> out) {
    wire::Text w{out};
    w.text("/characteristics?id=");
    for (std::size_t i = 0; i < count; ++i) {
        const auto [aid, iid] = at(i);
        if (aid == 0U || iid == 0U) return 0U;
        if (i > 0U) w.put(',');
        w.decimal(aid);
        w.put('.');
        w.decimal(iid);
    }
    return count == 0U ? 0U : w.finish();
}

/** The body of a write ({"value":...}) or a subscription ({"ev":...}) of one characteristic. */
constexpr std::size_t writeBody(std::uint64_t aid, std::uint64_t iid, const Value *value, std::optional<bool> ev,
                                std::span<char> out) {
    wire::Text w{out};
    w.text("{\"characteristics\":[{\"aid\":");
    w.decimal(aid);
    w.text(",\"iid\":");
    w.decimal(iid);
    if (value != nullptr) {
        w.text(",\"value\":");
        if (!detail::writeValue(w, *value)) return 0U;
    }
    if (ev) w.text(*ev ? ",\"ev\":true" : ",\"ev\":false");
    w.text("}]}");
    return aid != 0U && iid != 0U && (value != nullptr) != ev.has_value() ? w.finish() : 0U;
}

inline constexpr std::string_view kJsonType = "application/hap+json";
/** A notification or answer body; bodies are streamed, so this is only a bound against a runaway peer. */
inline constexpr std::size_t kMaxBody = 64U * 1024U;

namespace detail {

/** Single non-visitor-templated JSON message reader over Reader::stream (eliminates duplicate templates). */
template <ByteStream S>
HAUS_WIRE_NOINLINE Result<Message> jsonMessageCb(S &s, Reader &reader, std::size_t maxBody,
                                                 const json::ReaderCore::Callbacks &cb, MessageKind &kind,
                                                 bool &body) {
    json::Reader<> jr;
    body = false;
    bool bad = false;
    const auto m = reader.stream(s, maxBody, [&](const Message &head, std::span<const std::uint8_t> piece) {
        kind = head.kind;
        body = body || !piece.empty();
        if (!bad) {
            const json::Status st = jr.feedCb(piece, cb);
            bad = st == json::Status::Malformed || st == json::Status::TooDeep;
        }
    });
    if (!m) return fail(m.error() == ReadFault::Stream ? Fault::Transport : Fault::Malformed);
    if (body && (bad || jr.finishCb(cb) != json::Status::Done)) return fail(Fault::Malformed);
    return *m;
}

template <ByteStream S, class Visitor>
Result<Message> jsonMessage(S &s, Reader &reader, std::size_t maxBody, Visitor &visit, MessageKind &kind,
                            bool &body) {
    return jsonMessageCb(s, reader, maxBody, json::Reader<>::callbacks(visit), kind, body);
}

struct ByKindCb {
    const MessageKind *kind;
    json::ReaderCore::Callbacks answer;
    json::ReaderCore::Callbacks event;
    constexpr void open(std::string_view key, bool object) {
        const auto &cb = *kind == MessageKind::Event ? event : answer;
        cb.open(cb.ctx, key, object);
    }
    constexpr void close(bool object) {
        const auto &cb = *kind == MessageKind::Event ? event : answer;
        cb.close(cb.ctx, object);
    }
    constexpr void scalar(std::string_view key, json::Scalar k, std::string_view text, bool cut) {
        const auto &cb = *kind == MessageKind::Event ? event : answer;
        cb.scalar(cb.ctx, key, k, text, cut);
    }
};

template <ByteStream S>
HAUS_WIRE_NOINLINE Result<Answer> sendCb(S &s, Reader &reader, std::string_view method, std::string_view path,
                                         std::string_view host, std::span<const char> body,
                                         const json::ReaderCore::Callbacks &answerCb, ItemsCore::EmitFn evFn,
                                         void *evCtx, std::size_t maxBody) {
    std::array<char, 256> head{};
    const std::size_t n = request(method, path, host, body.empty() ? std::string_view{} : kJsonType, body.size(), head);
    if (n == 0U) return fail(Fault::Input);
    if (!s.sendAll(std::span(reinterpret_cast<const std::uint8_t *>(head.data()), n)) ||
        !s.sendAll(std::span(reinterpret_cast<const std::uint8_t *>(body.data()), body.size())))
        return fail(Fault::Transport);
    for (std::size_t eventsSeen = 0U;; ++eventsSeen) {
        if (eventsSeen >= 16U) return fail(Fault::Malformed);
        MessageKind kind = MessageKind::Response;
        bool any = false;
        ItemsCore events(evFn, evCtx);
        ByKindCb route{&kind, answerCb, json::Reader<>::callbacks(events)};
        const auto m = jsonMessageCb(s, reader, maxBody, json::Reader<>::callbacks(route), kind, any);
        if (!m) return std::unexpected(m.error());
        if (m->kind == MessageKind::Response) return Answer{m->status, any};
        if (!any || !events.ok()) return fail(Fault::Malformed);
    }
}

} // namespace detail

template <ByteStream S, class Visitor, class OnEvent>
Result<Answer> send(S &s, Reader &reader, std::string_view method, std::string_view path, std::string_view host,
                    std::span<const char> body, Visitor &answer, OnEvent &&onEvent, std::size_t maxBody = kMaxBody) {
    using EvT = std::remove_reference_t<OnEvent>;
    auto *evPtr = &onEvent;
    return detail::sendCb(s, reader, method, path, host, body, json::Reader<>::callbacks(answer),
                          [](void *c, const Item &it) { (*static_cast<EvT *>(c))(it); }, evPtr, maxBody);
}

/**
 * A characteristics request whose answer is a list of items, each to `onItem(item)` as soon as
 * it is read (so a Malformed answer may have delivered some). The answer's HTTP status comes back
 * when it is 200 or 207 with items, or 204 without; another is Fault::Http with the HAP status
 * its body gave.
 */
template <ByteStream S, class OnItem, class OnEvent>
Result<std::uint16_t> exchange(S &s, Reader &reader, std::string_view method, std::string_view path,
                               std::string_view host, std::span<const char> body, OnItem &&onItem,
                               OnEvent &&onEvent) {
    Items<OnItem> items(onItem);
    const auto a = send(s, reader, method, path, host, body, items, onEvent);
    if (!a) return std::unexpected(a.error());
    if (a->status == 204U && !a->body) return a->status;
    if ((a->status == 200U || a->status == 207U) && a->body && items.ok()) return a->status;
    if (a->status >= 200U && a->status < 300U) return fail(Fault::Malformed);
    return std::unexpected(Error{Fault::Http, 0U, a->status, 0U, a->body ? items.status() : 0});
}

/** Reads the accessory database into `db`; Fault::Http for another status than 200. */
template <ByteStream S, class OnEvent>
Result<void> accessories(S &s, Reader &reader, std::string_view host, Database &db, OnEvent &&onEvent,
                         std::size_t maxBody) {
    const auto a = send(s, reader, "GET", "/accessories", host, {}, db, onEvent, maxBody);
    if (!a) return std::unexpected(a.error());
    if (a->status != 200U) return std::unexpected(Error{Fault::Http, 0U, a->status, 0U, 0});
    if (!a->body || !db.ok()) return fail(Fault::Malformed);
    return {};
}

/** Waits for one message, which must be a notification; its items go to `onEvent`. */
template <ByteStream S, class OnEvent> Result<void> nextEvent(S &s, Reader &reader, OnEvent &&onEvent) {
    MessageKind kind = MessageKind::Response;
    bool any = false;
    auto route = [&](const Item &item) {
        if (kind == MessageKind::Event) onEvent(item);
    };
    Items<decltype(route)> items(route);
    const auto m = detail::jsonMessage(s, reader, kMaxBody, items, kind, any);
    if (!m) return std::unexpected(m.error());
    if (m->kind != MessageKind::Event || !any || !items.ok()) return fail(Fault::Malformed);
    return {};
}

} // namespace haus::hap
