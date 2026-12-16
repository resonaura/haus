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

/** Bounded nesting depth and token length. */
template <std::size_t Depth = 12U, std::size_t Token = 96U> class Reader {
public:
    constexpr Status status() const { return status_; }

    /** Feeds a chunk; after the top-level value only white space may follow. */
    template <Visitor V> constexpr Status feed(std::span<const std::uint8_t> chunk, V &v) {
        for (std::size_t i = 0; i < chunk.size(); ++i) {
            const char c = static_cast<char>(chunk[i]);
            if (status_ == Status::Done && !space(c)) status_ = Status::Malformed;
            if (status_ != Status::More) continue;
            step(c, v);
        }
        return status_;
    }

    /** After the last chunk: a bare top-level number ends with the document. */
    template <Visitor V> constexpr Status finish(V &v) {
        if (status_ == Status::More && mode_ == Mode::Number && depth_ == 0U) {
            emit(v, Scalar::Number);
            status_ = Status::Done;
        }
        if (status_ == Status::More) status_ = Status::Malformed;
        return status_;
    }

private:
    enum class Mode : std::uint8_t { Value, String, Escape, Unicode, Number, Word, After, KeyOrEnd, Colon };

    static constexpr bool space(char c) { return c == ' ' || c == '\t' || c == '\r' || c == '\n'; }

    constexpr void bad() { status_ = Status::Malformed; }

    constexpr void put(char c) {
        if (len_ < Token) token_[len_++] = c;
        else cut_ = true;
    }

    /** A code point as UTF-8. */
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

    /** A high surrogate without its low half is U+FFFD. */
    constexpr void flushHigh() {
        if (high_ == 0U) return;
        high_ = 0U;
        utf8(0xfffdU);
    }

    constexpr std::string_view text() const { return {token_.data(), len_}; }
    constexpr std::string_view key() const { return haveKey_ ? std::string_view{key_.data(), keyLen_} : std::string_view{}; }

    template <Visitor V> constexpr void emit(V &v, Scalar kind) {
        v.scalar(key(), kind, text(), cut_);
        len_ = 0U;
        cut_ = false;
        haveKey_ = false;
        afterValue();
    }

    constexpr void afterValue() {
        mode_ = depth_ == 0U ? Mode::Value : Mode::After;
        if (depth_ == 0U) status_ = Status::Done;
    }

    template <Visitor V> constexpr void open(V &v, bool object) {
        if (depth_ == Depth) {
            status_ = Status::TooDeep;
            return;
        }
        v.open(key(), object);
        haveKey_ = false;
        objects_[depth_++] = object;
        mode_ = object ? Mode::KeyOrEnd : Mode::Value;
        first_ = true;
    }

    template <Visitor V> constexpr void close(V &v, bool object) {
        if (depth_ == 0U || objects_[depth_ - 1U] != object) return bad();
        --depth_;
        v.close(object);
        afterValue();
    }

    constexpr bool numberChar(char c) const {
        return (c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E';
    }

    /** RFC 8259's number grammar over the collected token. */
    constexpr bool numberValid() const {
        const std::string_view t = text();
        std::size_t i = 0U;
        if (cut_ || t.empty()) return false;
        if (t[i] == '-') ++i;
        if (i == t.size()) return false;
        if (t[i] == '0') ++i;
        else if (t[i] >= '1' && t[i] <= '9') while (i < t.size() && t[i] >= '0' && t[i] <= '9') ++i;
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

    /** A value starts with `c`. */
    template <Visitor V> constexpr void value(char c, V &v) {
        if (c == '{') return open(v, true);
        if (c == '[') return open(v, false);
        if (c == '"') {
            mode_ = Mode::String;
            return;
        }
        if (c == '-' || (c >= '0' && c <= '9')) {
            mode_ = Mode::Number;
            put(c);
            return;
        }
        if (c == 't' || c == 'f' || c == 'n') {
            mode_ = Mode::Word;
            put(c);
            return;
        }
        bad();
    }

    template <Visitor V> constexpr void word(V &v) {
        const std::string_view t = text();
        if (t == "true") emit(v, Scalar::True);
        else if (t == "false") emit(v, Scalar::False);
        else if (t == "null") emit(v, Scalar::Null);
        else bad();
    }

    template <Visitor V> constexpr void endString(V &v) {
        if (keyPending_) { // the string was a key
            keyPending_ = false;
            if (cut_) return bad(); // keys are short in every document read here
            for (std::size_t i = 0; i < len_; ++i) key_[i] = token_[i];
            keyLen_ = len_;
            haveKey_ = true;
            len_ = 0U;
            mode_ = Mode::Colon;
            return;
        }
        emit(v, Scalar::String);
    }

    template <Visitor V> constexpr void step(char c, V &v) {
        switch (mode_) {
        case Mode::Value:
            if (space(c)) return;
            if (c == ']' && first_ && depth_ > 0U && !objects_[depth_ - 1U]) return close(v, false);
            first_ = false;
            return value(c, v);
        case Mode::KeyOrEnd:
            if (space(c)) return;
            if (c == '}' && first_) return close(v, true);
            if (c != '"') return bad();
            first_ = false;
            keyPending_ = true;
            mode_ = Mode::String;
            return;
        case Mode::Colon:
            if (space(c)) return;
            if (c != ':') return bad();
            mode_ = Mode::Value;
            first_ = false;
            return;
        case Mode::After:
            if (space(c)) return;
            if (c == ',') {
                const bool object = objects_[depth_ - 1U];
                mode_ = object ? Mode::KeyOrEnd : Mode::Value;
                first_ = false;
                return;
            }
            if (c == '}' || c == ']') return close(v, c == '}');
            return bad();
        case Mode::String:
            if (c == '\\') {
                mode_ = Mode::Escape;
                return;
            }
            flushHigh();
            if (c == '"') return endString(v);
            if (static_cast<unsigned char>(c) < 0x20U) return bad();
            return put(c);
        case Mode::Escape:
            mode_ = Mode::String;
            if (c != 'u') flushHigh();
            switch (c) {
            case '"': case '\\': case '/': return put(c);
            case 'b': return put('\b');
            case 'f': return put('\f');
            case 'n': return put('\n');
            case 'r': return put('\r');
            case 't': return put('\t');
            case 'u':
                mode_ = Mode::Unicode;
                hex_ = 0U;
                code_ = 0U;
                return;
            default: return bad();
            }
        case Mode::Unicode: {
            const int d = c >= '0' && c <= '9'   ? c - '0'
                          : c >= 'a' && c <= 'f' ? c - 'a' + 10
                          : c >= 'A' && c <= 'F' ? c - 'A' + 10
                                                 : -1;
            if (d < 0) return bad();
            code_ = static_cast<std::uint16_t>((static_cast<unsigned>(code_) << 4U) | static_cast<unsigned>(d));
            if (++hex_ < 4U) return;
            mode_ = Mode::String;
            if (code_ >= 0xd800U && code_ <= 0xdbffU) { // a high surrogate waits for its pair
                flushHigh();
                high_ = code_;
                return;
            }
            if (code_ >= 0xdc00U && code_ <= 0xdfffU) {
                if (high_ == 0U) return utf8(0xfffdU);
                const std::uint32_t cp = 0x10000U + ((static_cast<std::uint32_t>(high_) - 0xd800U) << 10U) +
                                         (static_cast<std::uint32_t>(code_) - 0xdc00U);
                high_ = 0U;
                return utf8(cp);
            }
            flushHigh();
            return utf8(code_);
        }
        case Mode::Number:
            if (numberChar(c)) return put(c);
            if (!numberValid()) return bad();
            emit(v, Scalar::Number);
            if (status_ == Status::More) step(c, v); // the byte that ended the number
            else if (!space(c)) bad();
            return;
        case Mode::Word:
            if (c >= 'a' && c <= 'z') return put(c);
            word(v);
            if (status_ == Status::More) step(c, v);
            else if (status_ == Status::Done && !space(c)) bad();
            return;
        }
    }

    std::array<char, Token> token_{};
    std::array<char, Token> key_{};
    std::array<bool, Depth> objects_{};
    std::size_t len_ = 0U, keyLen_ = 0U, depth_ = 0U;
    std::uint16_t code_ = 0U, high_ = 0U;
    std::uint8_t hex_ = 0U;
    Mode mode_ = Mode::Value;
    Status status_ = Status::More;
    bool cut_ = false, haveKey_ = false, keyPending_ = false, first_ = true;
};

/** Appends `s` as a JSON string, quotes included; control characters become \u escapes. */
constexpr void string(wire::Text &w, std::string_view s) {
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

} // namespace haus::json
