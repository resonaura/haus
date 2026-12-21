/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * A streaming JSON reader (RFC 8259) for documents larger than any buffer the device has: bytes
 * go in chunk by chunk and a visitor sees the structure, keys and scalars as they end. Nesting
 * and token length are bounded; a longer string is reported cut, never overrun. Escapes become
 * UTF-8, a lone surrogate U+FFFD. And the writer side: strings escaped as JSON requires.
 */

#pragma once

#include "haus/wire/text.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>

namespace haus::json {

enum class Scalar : std::uint8_t { String, Number, True, False, Null };

/** What a document's structure tells its visitor; `key` is set for a member of an object. */
template <typename V>
concept Visitor = requires(V &v, std::string_view key, std::string_view text, Scalar kind, bool cut) {
    v.open(key, true); // an object (true) or array (false) begins
    v.close(true);
    v.scalar(key, kind, text, cut);
};

enum class Status : std::uint8_t { More, Done, Malformed, TooDeep };

/** Non-templated RFC 8259 state machine shared across all (Depth, Token, Visitor) instantiations. */
struct ReaderCore {
    struct Callbacks {
        void *ctx;
        void (*open)(void *, std::string_view, bool);
        void (*close)(void *, bool);
        void (*scalar)(void *, std::string_view, Scalar, std::string_view, bool);
    };

    enum class Mode : std::uint8_t { Value, String, Escape, Unicode, Number, Word, After, KeyOrEnd, Colon };

    char *tokenBuf = nullptr;
    char *keyBuf = nullptr;
    bool *objectsBuf = nullptr;
    std::size_t tokenCap = 0U, depthCap = 0U;
    std::size_t len = 0U, keyLen = 0U, depth = 0U;
    std::uint16_t code = 0U, high = 0U;
    std::uint8_t hex = 0U;
    Mode mode = Mode::Value;
    Status status = Status::More;
    bool cut = false, haveKey = false, keyPending = false, first = true;

    static constexpr bool space(char c) { return c == ' ' || c == '\t' || c == '\r' || c == '\n'; }
    constexpr void bad() { status = Status::Malformed; }
    constexpr void put(char c) {
        if (len < tokenCap) tokenBuf[len++] = c;
        else cut = true;
    }
    constexpr void utf8(std::uint32_t cp) {
        if (cp < 0x80U) return put(static_cast<char>(cp));
        if (cp < 0x800U) {
            put(static_cast<char>(0xc0U | (cp >> 6U)));
        } else if (cp < 0x10000U) {
            put(static_cast<char>(0xe0U | (cp >> 12U)));
            put(static_cast<char>(0x80U | ((cp >> 6U) & 0x3fU)));
        } else {
            put(static_cast<char>(0xf0U | (cp >> 18U)));
            put(static_cast<char>(0x80U | ((cp >> 12U) & 0x3fU)));
            put(static_cast<char>(0x80U | ((cp >> 6U) & 0x3fU)));
        }
        put(static_cast<char>(0x80U | (cp & 0x3fU)));
    }
    constexpr void flushHigh() {
        if (high == 0U) return;
        high = 0U;
        utf8(0xfffdU);
    }
    constexpr std::string_view text() const { return {tokenBuf, len}; }
    constexpr std::string_view key() const {
        return haveKey ? std::string_view{keyBuf, keyLen} : std::string_view{};
    }
    constexpr void afterValue() {
        mode = depth == 0U ? Mode::Value : Mode::After;
        if (depth == 0U) status = Status::Done;
    }
    constexpr void emit(const Callbacks &cb, Scalar kind) {
        cb.scalar(cb.ctx, key(), kind, text(), cut);
        len = 0U;
        cut = false;
        haveKey = false;
        afterValue();
    }
    constexpr void open(const Callbacks &cb, bool object) {
        if (depth == depthCap) {
            status = Status::TooDeep;
            return;
        }
        cb.open(cb.ctx, key(), object);
        haveKey = false;
        objectsBuf[depth++] = object;
        mode = object ? Mode::KeyOrEnd : Mode::Value;
        first = true;
    }
    constexpr void close(const Callbacks &cb, bool object) {
        if (depth == 0U || objectsBuf[depth - 1U] != object) return bad();
        --depth;
        cb.close(cb.ctx, object);
        afterValue();
    }
    static constexpr bool numberChar(char c) {
        return (c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E';
    }
    constexpr bool numberValid() const {
        const std::string_view t = text();
        std::size_t i = 0U;
        if (cut || t.empty()) return false;
        if (t[i] == '-') ++i;
        if (i == t.size()) return false;
        if (t[i] == '0') ++i;
        else if (t[i] >= '1' && t[i] <= '9')
            while (i < t.size() && t[i] >= '0' && t[i] <= '9') ++i;
        else return false;
        if (i < t.size() && t[i] == '.') {
            const std::size_t from = ++i;
            while (i < t.size() && t[i] >= '0' && t[i] <= '9') ++i;
            if (i == from) return false;
        }
        if (i < t.size() && (t[i] == 'e' || t[i] == 'E')) {
            ++i;
            if (i < t.size() && (t[i] == '+' || t[i] == '-')) ++i;
            const std::size_t from = i;
            while (i < t.size() && t[i] >= '0' && t[i] <= '9') ++i;
            if (i == from) return false;
        }
        return i == t.size();
    }
    constexpr void value(char c, const Callbacks &cb) {
        if (c == '{') return open(cb, true);
        if (c == '[') return open(cb, false);
        if (c == '"') {
            mode = Mode::String;
            return;
        }
        if (c == '-' || (c >= '0' && c <= '9')) {
            mode = Mode::Number;
            put(c);
            return;
        }
        if (c == 't' || c == 'f' || c == 'n') {
            mode = Mode::Word;
            put(c);
            return;
        }
        bad();
    }
    constexpr void word(const Callbacks &cb) {
        const std::string_view t = text();
        if (t == "true") emit(cb, Scalar::True);
        else if (t == "false") emit(cb, Scalar::False);
        else if (t == "null") emit(cb, Scalar::Null);
        else bad();
    }
    constexpr void endString(const Callbacks &cb) {
        if (keyPending) {
            keyPending = false;
            if (cut) return bad();
            for (std::size_t i = 0; i < len; ++i) keyBuf[i] = tokenBuf[i];
            keyLen = len;
            haveKey = true;
            len = 0U;
            mode = Mode::Colon;
            return;
        }
        emit(cb, Scalar::String);
    }
    HAUS_WIRE_NOINLINE constexpr void step(char c, const Callbacks &cb) {
        switch (mode) {
        case Mode::Value:
            if (space(c)) return;
            if (c == ']' && first && depth > 0U && !objectsBuf[depth - 1U]) return close(cb, false);
            first = false;
            return value(c, cb);
        case Mode::KeyOrEnd:
            if (space(c)) return;
            if (c == '}' && first) return close(cb, true);
            if (c != '"') return bad();
            first = false;
            keyPending = true;
            mode = Mode::String;
            return;
        case Mode::Colon:
            if (space(c)) return;
            if (c != ':') return bad();
            mode = Mode::Value;
            first = false;
            return;
        case Mode::After:
            if (space(c)) return;
            if (c == ',') {
                const bool object = objectsBuf[depth - 1U];
                mode = object ? Mode::KeyOrEnd : Mode::Value;
                first = false;
                return;
            }
            if (c == '}' || c == ']') return close(cb, c == '}');
            return bad();
        case Mode::String:
            if (c == '\\') {
                mode = Mode::Escape;
                return;
            }
            flushHigh();
            if (c == '"') return endString(cb);
            if (static_cast<unsigned char>(c) < 0x20U) return bad();
            return put(c);
        case Mode::Escape:
            mode = Mode::String;
            if (c != 'u') flushHigh();
            switch (c) {
            case '"':
            case '\\':
            case '/': return put(c);
            case 'b': return put('\b');
            case 'f': return put('\f');
            case 'n': return put('\n');
            case 'r': return put('\r');
            case 't': return put('\t');
            case 'u':
                mode = Mode::Unicode;
                hex = 0U;
                code = 0U;
                return;
            default: return bad();
            }
        case Mode::Unicode: {
            const int d = c >= '0' && c <= '9'   ? c - '0'
                          : c >= 'a' && c <= 'f' ? c - 'a' + 10
                          : c >= 'A' && c <= 'F' ? c - 'A' + 10
                                                 : -1;
            if (d < 0) return bad();
            code = static_cast<std::uint16_t>((static_cast<unsigned>(code) << 4U) | static_cast<unsigned>(d));
            if (++hex < 4U) return;
            mode = Mode::String;
            if (code >= 0xd800U && code <= 0xdbffU) {
                flushHigh();
                high = code;
                return;
            }
            if (code >= 0xdc00U && code <= 0xdfffU) {
                if (high == 0U) return utf8(0xfffdU);
                const std::uint32_t cp = 0x10000U + ((static_cast<std::uint32_t>(high) - 0xd800U) << 10U) +
                                         (static_cast<std::uint32_t>(code) - 0xdc00U);
                high = 0U;
                return utf8(cp);
            }
            flushHigh();
            return utf8(code);
        }
        case Mode::Number:
            if (numberChar(c)) return put(c);
            if (!numberValid()) return bad();
            emit(cb, Scalar::Number);
            if (status == Status::More) step(c, cb);
            else if (!space(c)) bad();
            return;
        case Mode::Word:
            if (c >= 'a' && c <= 'z') return put(c);
            word(cb);
            if (status == Status::More) step(c, cb);
            else if (status == Status::Done && !space(c)) bad();
            return;
        }
    }
    HAUS_WIRE_NOINLINE constexpr Status feed(std::span<const std::uint8_t> chunk, const Callbacks &cb) {
        for (std::size_t i = 0; i < chunk.size(); ++i) {
            const char c = static_cast<char>(chunk[i]);
            if (status == Status::Done && !space(c)) status = Status::Malformed;
            if (status != Status::More) continue;
            step(c, cb);
        }
        return status;
    }
    HAUS_WIRE_NOINLINE constexpr Status finish(const Callbacks &cb) {
        if (status == Status::More && mode == Mode::Number && depth == 0U) {
            emit(cb, Scalar::Number);
            status = Status::Done;
        }
        if (status == Status::More) status = Status::Malformed;
        return status;
    }
};

/** Bounded nesting depth and token length. */
template <std::size_t Depth = 12U, std::size_t Token = 96U> class Reader {
public:
    constexpr Status status() const { return core_.status; }

    /** Feeds a chunk using pre-bound callbacks (avoids duplicate visitor template instantiations). */
    constexpr Status feedCb(std::span<const std::uint8_t> chunk, const ReaderCore::Callbacks &cb) {
        bind();
        return core_.feed(chunk, cb);
    }
    constexpr Status finishCb(const ReaderCore::Callbacks &cb) {
        bind();
        return core_.finish(cb);
    }

    template <Visitor V> static constexpr ReaderCore::Callbacks callbacks(V &v) {
        return {
            &v,
            [](void *p, std::string_view k, bool obj) { static_cast<V *>(p)->open(k, obj); },
            [](void *p, bool obj) { static_cast<V *>(p)->close(obj); },
            [](void *p, std::string_view k, Scalar s, std::string_view t, bool c) {
                static_cast<V *>(p)->scalar(k, s, t, c);
            },
        };
    }

    /** Feeds a chunk; after the top-level value only white space may follow. */
    template <Visitor V> constexpr Status feed(std::span<const std::uint8_t> chunk, V &v) {
        return feedCb(chunk, callbacks(v));
    }

    /** After the last chunk: a bare top-level number ends with the document. */
    template <Visitor V> constexpr Status finish(V &v) {
        return finishCb(callbacks(v));
    }

private:
    constexpr void bind() {
        core_.tokenBuf = token_.data();
        core_.keyBuf = key_.data();
        core_.objectsBuf = objects_.data();
        core_.tokenCap = Token;
        core_.depthCap = Depth;
    }

    std::array<char, Token> token_{};
    std::array<char, Token> key_{};
    std::array<bool, Depth> objects_{};
    ReaderCore core_{};
};

/** Appends `s` as a JSON string, quotes included; control characters become \u escapes. */
HAUS_WIRE_NOINLINE constexpr void string(wire::Text &w, std::string_view s) {
    constexpr std::string_view kHex = "0123456789abcdef";
    w.put('"');
    for (const char c : s) {
        const auto u = static_cast<unsigned char>(c);
        if (c == '"' || c == '\\') {
            w.put('\\');
            w.put(c);
        } else if (u < 0x20U) {
            w.text("\\u00");
            w.put(kHex[u >> 4U]);
            w.put(kHex[u & 0xfU]);
        } else {
            w.put(c);
        }
    }
    w.put('"');
}

HAUS_WIRE_NOINLINE constexpr void string(wire::Text &w, const char *s) {
    string(w, s != nullptr ? std::string_view(s) : std::string_view{});
}

} // namespace haus::json
