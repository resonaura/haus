/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * HAP's HTTP messages on a kept-alive connection, plain (pairing) or encrypted (everything
 * after Pair Verify): requests out, and in, responses ("HTTP/1.1") and notifications
 * ("EVENT/1.0"), one at a time. A body is framed by Content-Length or chunked transfer coding;
 * bytes after a message stay for the next one, so a notification that shares a frame with a
 * response is not lost. Everything lives in one caller buffer.
 */

#pragma once

#include "haus/wire/text.hpp"

#include <algorithm>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <expected>
#include <optional>
#include <span>
#include <string_view>

namespace haus::hap {

/** A byte stream: send everything or fail; receive some (> 0), end (0) or fail (< 0). */
template <typename S>
concept ByteStream = requires(S &s, std::span<const std::uint8_t> out, std::span<std::uint8_t> in) {
    { s.sendAll(out) } -> std::same_as<bool>;
    { s.recvSome(in) } -> std::same_as<int>;
};

enum class MessageKind : std::uint8_t { Response, Event };

struct Message {
    MessageKind kind = MessageKind::Response;
    std::uint16_t status = 0U;
    std::span<const std::uint8_t> body; // in the reader's buffer, until its next read
};

enum class ReadFault : std::uint8_t {
    Stream,    // the stream failed or ended before a whole message
    Malformed, // not an HTTP/1.x response or EVENT/1.0 message HAP allows
    TooLarge,  // the message does not fit the buffer
};

namespace detail {

/** A control character or DEL. */
constexpr bool control(char c) { return static_cast<unsigned char>(c) < 0x20U || c == 0x7F; }

constexpr char lower(char c) { return c >= 'A' && c <= 'Z' ? static_cast<char>(c + ('a' - 'A')) : c; }

constexpr bool same(std::string_view a, std::string_view b) {
    if (a.size() != b.size()) return false;
    for (std::size_t i = 0; i < a.size(); ++i)
        if (lower(a[i]) != lower(b[i])) return false;
    return true;
}

constexpr std::string_view trim(std::string_view v) {
    while (!v.empty() && (v.front() == ' ' || v.front() == '\t')) v.remove_prefix(1U);
    while (!v.empty() && (v.back() == ' ' || v.back() == '\t')) v.remove_suffix(1U);
    return v;
}

/** Digits only, at most `limit`. */
constexpr bool decimal(std::string_view v, std::size_t limit, std::size_t &out) {
    if (v.empty() || v.size() > 9U) return false;
    std::size_t n = 0U;
    for (const char c : v) {
        if (c < '0' || c > '9') return false;
        n = n * 10U + static_cast<std::size_t>(c - '0');
    }
    if (n > limit) return false;
    out = n;
    return true;
}

struct Head {
    MessageKind kind = MessageKind::Response;
    std::uint16_t status = 0U;
    bool chunked = false;
    bool sized = false;
    std::size_t length = 0U;
};

/** Bounded substring without std::string_view::substr's libstdc++ exception helper. */
constexpr std::string_view slice(std::string_view s, std::size_t pos, std::size_t len = std::string_view::npos) {
    if (pos >= s.size()) return {};
    const std::size_t avail = s.size() - pos;
    return {s.data() + pos, len < avail ? len : avail};
}

/** The start line and headers (without the blank line). */
constexpr bool parseHead(std::string_view head, std::size_t limit, Head &out) {
    std::size_t eol = head.find("\r\n");
    const std::string_view start = slice(head, 0U, eol);
    std::string_view rest = eol == std::string_view::npos ? std::string_view{} : slice(head, eol + 2U);
    std::size_t code = 0U;
    if (start.starts_with("HTTP/1.1 ") || start.starts_with("HTTP/1.0 ")) {
        out.kind = MessageKind::Response;
    } else if (start.starts_with("EVENT/1.0 ")) {
        out.kind = MessageKind::Event;
    } else {
        return false;
    }
    const std::size_t sp = start.find(' ');
    if (sp == std::string_view::npos) return false;
    const std::string_view after = slice(start, sp + 1U);
    if (after.size() < 3U || (after.size() > 3U && after[3] != ' ') || !decimal(slice(after, 0U, 3U), 599U, code) ||
        code < 100U)
        return false;
    out.status = static_cast<std::uint16_t>(code);
    for (const char c : start)
        if (control(c)) return false;
    while (!rest.empty()) {
        eol = rest.find("\r\n");
        const std::string_view line = slice(rest, 0U, eol);
        rest = eol == std::string_view::npos ? std::string_view{} : slice(rest, eol + 2U);
        if (line.empty() || line.front() == ' ' || line.front() == '\t') return false; // folding
        const std::size_t colon = line.find(':');
        if (colon == std::string_view::npos || colon == 0U) return false;
        for (const char c : line)
            if (c != '\t' && control(c)) return false;
        const std::string_view name = slice(line, 0U, colon), value = trim(slice(line, colon + 1U));
        if (same(name, "content-length")) {
            std::size_t n = 0U;
            if (!decimal(value, limit, n) || (out.sized && n != out.length)) return false;
            out.sized = true;
            out.length = n;
        } else if (same(name, "transfer-encoding")) {
            if (!same(value, "chunked") || out.chunked) return false;
            out.chunked = true;
        }
    }
    return !(out.sized && out.chunked);
}

constexpr int hexDigit(std::uint8_t c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

} // namespace detail

/** Reads messages one after another from a stream into one buffer. */
class Reader {
public:
    constexpr explicit Reader(std::span<std::uint8_t> buf) : buf_(buf) {}

    /** Bytes received after the last message, not yet read as one. */
    constexpr std::size_t pending() const { return have_ - drop_; }

    template <ByteStream S> constexpr std::expected<Message, ReadFault> next(S &s) {
        compact();
        std::size_t headEnd = 0U;
        while (!findHeadEnd(headEnd)) {
            if (have_ == buf_.size()) return std::unexpected(ReadFault::TooLarge);
            if (const auto fault = fill(s)) return std::unexpected(*fault);
        }
        detail::Head head{};
        const std::string_view text(reinterpret_cast<const char *>(buf_.data()), headEnd);
        if (!detail::parseHead(text, buf_.size(), head)) return std::unexpected(ReadFault::Malformed);
        const std::size_t bodyAt = headEnd + 4U;
        Message m{head.kind, head.status, {}};
        if (head.chunked) {
            std::size_t end = 0U, raw = 0U;
            if (const auto fault = dechunk(s, bodyAt, end, raw)) return std::unexpected(*fault);
            m.body = std::span<const std::uint8_t>(buf_.data() + bodyAt, end - bodyAt);
            drop_ = raw;
        } else {
            const std::size_t length = head.sized ? head.length : 0U;
            if (length > buf_.size() - bodyAt) return std::unexpected(ReadFault::TooLarge);
            while (have_ < bodyAt + length)
                if (const auto fault = fill(s)) return std::unexpected(*fault);
            m.body = std::span<const std::uint8_t>(buf_.data() + bodyAt, length);
            drop_ = bodyAt + length;
        }
        return m;
    }

    /**
     * Reads one message and hands its body to `onBody(message, piece)` as it arrives, so it need
     * not fit the buffer (a bridge's accessory database); a body over `maxBody` bytes is refused.
     * The message (kind and status, no body) comes back as well.
     */
    template <ByteStream S, class OnBody>
    constexpr std::expected<Message, ReadFault> stream(S &s, std::size_t maxBody, OnBody &&onBody) {
        compact();
        std::size_t headEnd = 0U;
        while (!findHeadEnd(headEnd)) {
            if (have_ == buf_.size()) return std::unexpected(ReadFault::TooLarge);
            if (const auto fault = fill(s)) return std::unexpected(*fault);
        }
        detail::Head head{};
        const std::string_view text(reinterpret_cast<const char *>(buf_.data()), headEnd);
        if (!detail::parseHead(text, maxBody, head)) return std::unexpected(ReadFault::Malformed);
        std::size_t pos = headEnd + 4U;
        const Message m{head.kind, head.status, {}};
        if (!head.chunked) {
            if (const auto fault = pass(s, pos, head.sized ? head.length : 0U, m, onBody))
                return std::unexpected(*fault);
            drop_ = pos;
            return m;
        }
        std::size_t total = 0U;
        for (;;) {
            std::size_t eol = 0U;
            if (const auto fault = lineAt(s, pos, eol)) return std::unexpected(*fault);
            std::size_t size = 0U, digits = 0U;
            for (std::size_t i = pos; i < eol && buf_[i] != ';'; ++i, ++digits) {
                const int d = detail::hexDigit(buf_[i]);
                if (d < 0 || digits == 6U) return std::unexpected(ReadFault::Malformed);
                size = size * 16U + static_cast<std::size_t>(d);
            }
            if (digits == 0U) return std::unexpected(ReadFault::Malformed);
            pos = eol + 2U;
            if (size == 0U) break;
            total += size;
            if (total > maxBody) return std::unexpected(ReadFault::TooLarge);
            if (const auto fault = pass(s, pos, size, m, onBody)) return std::unexpected(*fault);
            if (const auto fault = need(s, pos, 2U)) return std::unexpected(*fault);
            if (buf_[pos] != '\r' || buf_[pos + 1U] != '\n') return std::unexpected(ReadFault::Malformed);
            pos += 2U;
        }
        for (std::size_t trailers = 0U;; ++trailers) { // trailers, up to the blank line (bounded)
            if (trailers >= 16U) return std::unexpected(ReadFault::Malformed);
            std::size_t eol = 0U;
            if (const auto fault = lineAt(s, pos, eol)) return std::unexpected(*fault);
            const bool blank = eol == pos;
            pos = eol + 2U;
            if (blank) break;
        }
        drop_ = pos;
        return m;
    }

private:
    /** Moves the bytes from `pos` to the front of the buffer. */
    constexpr void shift(std::size_t &pos) {
        for (std::size_t i = pos; i < have_; ++i) buf_[i - pos] = buf_[i];
        have_ -= pos;
        pos = 0U;
    }

    /** At least `n` bytes from `pos`. */
    template <ByteStream S> constexpr std::optional<ReadFault> need(S &s, std::size_t &pos, std::size_t n) {
        if (n > buf_.size()) return ReadFault::TooLarge;
        while (have_ - pos < n) {
            if (buf_.size() - pos < n) shift(pos);
            if (const auto fault = fill(s)) return fault;
        }
        return std::nullopt;
    }

    /** A line from `pos` (which may move); `eol` is its CR. */
    template <ByteStream S> constexpr std::optional<ReadFault> lineAt(S &s, std::size_t &pos, std::size_t &eol) {
        for (;;) {
            for (std::size_t i = pos; i + 1U < have_; ++i)
                if (buf_[i] == '\r' && buf_[i + 1U] == '\n') {
                    eol = i;
                    return std::nullopt;
                }
            if (have_ == buf_.size()) {
                if (pos == 0U) return ReadFault::TooLarge;
                shift(pos);
            }
            if (const auto fault = fill(s)) return fault;
        }
    }

    /** Hands `len` bytes from `pos` on to `onBody`, reading as needed. */
    template <ByteStream S, class OnBody>
    constexpr std::optional<ReadFault> pass(S &s, std::size_t &pos, std::size_t len, const Message &m, OnBody &onBody) {
        while (len > 0U) {
            if (pos == have_) {
                have_ = pos = 0U;
                if (const auto fault = fill(s)) return fault;
            }
            const std::size_t n = std::min(len, have_ - pos);
            onBody(m, std::span<const std::uint8_t>(buf_.data() + pos, n));
            pos += n;
            len -= n;
        }
        return std::nullopt;
    }

    constexpr void compact() {
        const std::size_t keep = have_ - drop_;
        for (std::size_t i = 0; i < keep; ++i) buf_[i] = buf_[drop_ + i];
        have_ = keep;
        drop_ = 0U;
    }

    constexpr bool findHeadEnd(std::size_t &at) const {
        for (std::size_t i = 0; i + 3U < have_; ++i)
            if (buf_[i] == '\r' && buf_[i + 1U] == '\n' && buf_[i + 2U] == '\r' && buf_[i + 3U] == '\n') {
                at = i;
                return true;
            }
        return false;
    }

    template <ByteStream S> constexpr std::optional<ReadFault> fill(S &s) {
        if (have_ == buf_.size()) return ReadFault::TooLarge;
        const std::size_t room = buf_.size() - have_;
        const int n = s.recvSome(buf_.subspan(have_, room));
        if (n <= 0) return ReadFault::Stream;
        have_ += std::min(static_cast<std::size_t>(n), room);
        return std::nullopt;
    }

    /** One line of the raw stream from `at`; waits for more bytes as needed. */
    template <ByteStream S> constexpr std::optional<ReadFault> line(S &s, std::size_t at, std::size_t &eol) {
        for (;;) {
            for (std::size_t i = at; i + 1U < have_; ++i)
                if (buf_[i] == '\r' && buf_[i + 1U] == '\n') {
                    eol = i;
                    return std::nullopt;
                }
            if (const auto fault = fill(s)) return fault;
        }
    }

    /**
     * Decodes chunks in place: data moves down to `out`, which never passes the raw position.
     * `end` is the decoded end, `raw` the first byte after the message.
     */
    template <ByteStream S>
    constexpr std::optional<ReadFault> dechunk(S &s, std::size_t bodyAt, std::size_t &end, std::size_t &raw) {
        std::size_t out = bodyAt, at = bodyAt;
        for (;;) {
            std::size_t eol = 0U;
            if (const auto fault = line(s, at, eol)) return fault;
            std::size_t size = 0U, digits = 0U;
            for (std::size_t i = at; i < eol && buf_[i] != ';'; ++i, ++digits) {
                const int d = detail::hexDigit(buf_[i]);
                if (d < 0 || digits == 6U) return ReadFault::Malformed;
                size = size * 16U + static_cast<std::size_t>(d);
            }
            if (digits == 0U) return ReadFault::Malformed;
            at = eol + 2U;
            if (size == 0U) break;
            if (size > buf_.size() - at || buf_.size() - at - size < 2U) return ReadFault::TooLarge;
            while (have_ < at + size + 2U)
                if (const auto fault = fill(s)) return fault;
            if (buf_[at + size] != '\r' || buf_[at + size + 1U] != '\n') return ReadFault::Malformed;
            for (std::size_t i = 0; i < size; ++i) buf_[out + i] = buf_[at + i];
            out += size;
            at += size + 2U;
        }
        for (;;) { // trailers, up to the blank line
            std::size_t eol = 0U;
            if (const auto fault = line(s, at, eol)) return fault;
            const bool blank = eol == at;
            at = eol + 2U;
            if (blank) break;
        }
        end = out;
        raw = at;
        return std::nullopt;
    }

    std::span<std::uint8_t> buf_;
    std::size_t have_ = 0U;
    std::size_t drop_ = 0U;
};

/**
 * A request head: method, path, the Host header, and for a body its type and length. 0 when it
 * does not fit or a part would change the request.
 */
constexpr std::size_t request(std::string_view method, std::string_view path, std::string_view host,
                              std::string_view type, std::size_t bodyLen, std::span<char> out) {
    for (const std::string_view part : {method, path, host, type})
        for (const char c : part)
            if (detail::control(c) || c == ' ') return 0U;
    if (method.empty() || path.empty() || path.front() != '/' || host.empty()) return 0U;
    wire::Text w{out};
    w.text(method);
    w.text(" ");
    w.text(path);
    w.text(" HTTP/1.1\r\nHost: ");
    w.text(host);
    w.text("\r\n");
    if (!type.empty()) {
        w.text("Content-Type: ");
        w.text(type);
        w.text("\r\nContent-Length: ");
        w.decimal(bodyLen);
        w.text("\r\n");
    }
    w.text("\r\n");
    return w.finish();
}

} // namespace haus::hap
