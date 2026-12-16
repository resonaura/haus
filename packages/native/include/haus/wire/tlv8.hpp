/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * HAP TLV8 (HomeKit Accessory Protocol, TLV8 encoding): items of a type, a length of 0 to 255
 * and the value. A longer value is split into consecutive items of its type; a separator (type
 * 0xff, length 0) divides the entries of a list. Writer and reader over caller buffers.
 */

#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>

namespace haus::tlv8 {

inline constexpr std::uint8_t kSeparator = 0xffU;
inline constexpr std::size_t kFragment = 255U;

/** Appends items; the first failure sticks, so a message is checked once, at the end. */
class Writer {
public:
    constexpr explicit Writer(std::span<std::uint8_t> out) : out_(out) {}

    /** One item, or consecutive fragments for a value over 255 bytes. */
    constexpr Writer &add(std::uint8_t type, std::span<const std::uint8_t> value) {
        std::size_t off = 0U;
        do {
            const std::size_t chunk = std::min(value.size() - off, kFragment);
            if (!ok_ || out_.size() - pos_ < 2U + chunk) {
                ok_ = false;
                return *this;
            }
            out_[pos_++] = type;
            out_[pos_++] = static_cast<std::uint8_t>(chunk);
            for (std::size_t i = 0; i < chunk; ++i) out_[pos_++] = value[off + i];
            off += chunk;
        } while (off < value.size());
        return *this;
    }

    constexpr Writer &byte(std::uint8_t type, std::uint8_t value) {
        const std::uint8_t one[1] = {value};
        return add(type, one);
    }

    constexpr Writer &separator() { return add(kSeparator, {}); }

    constexpr bool ok() const { return ok_; }

    /** The bytes written; 0 after a failure. */
    constexpr std::size_t size() const { return ok_ ? pos_ : 0U; }

private:
    std::span<std::uint8_t> out_;
    std::size_t pos_ = 0U;
    bool ok_ = true;
};

/** Every item fits the buffer. */
constexpr bool valid(std::span<const std::uint8_t> buf) {
    std::size_t pos = 0U;
    while (pos < buf.size()) {
        if (buf.size() - pos < 2U) return false;
        const std::size_t length = buf[pos + 1U];
        pos += 2U;
        if (buf.size() - pos < length) return false;
        pos += length;
    }
    return true;
}

namespace detail {

struct Found {
    std::size_t first = 0U; // offset of the first item
    std::size_t length = 0U; // joined value length
    bool present = false;
    bool unique = true; // no later, separate item of the type
};

constexpr Found locate(std::span<const std::uint8_t> buf, std::uint8_t type) {
    Found f{};
    bool inRun = false;
    for (std::size_t pos = 0U; pos < buf.size();) {
        const std::uint8_t t = buf[pos];
        const std::size_t length = buf[pos + 1U];
        if (t == type) {
            if (!f.present) {
                f.present = true;
                f.first = pos;
                inRun = true;
            } else if (!inRun) {
                f.unique = false;
            }
            if (inRun) f.length += length;
        } else {
            inRun = false;
        }
        pos += 2U + length;
    }
    return f;
}

} // namespace detail

/**
 * The value of `type`, its fragments joined, copied into `out`: its length, or nullopt when the
 * buffer is malformed, the type is absent or appears again after another item, or the value does
 * not fit.
 */
constexpr std::optional<std::size_t> read(std::span<const std::uint8_t> buf, std::uint8_t type,
                                          std::span<std::uint8_t> out) {
    if (!valid(buf)) return std::nullopt;
    const detail::Found f = detail::locate(buf, type);
    if (!f.present || !f.unique || f.length > out.size()) return std::nullopt;
    std::size_t copied = 0U;
    for (std::size_t pos = f.first; pos < buf.size() && buf[pos] == type;) {
        const std::size_t length = buf[pos + 1U];
        for (std::size_t i = 0; i < length; ++i) out[copied++] = buf[pos + 2U + i];
        pos += 2U + length;
    }
    return copied;
}

/** A one-byte value (a state, a method, an error, a permission). */
constexpr std::optional<std::uint8_t> byte(std::span<const std::uint8_t> buf, std::uint8_t type) {
    std::uint8_t one[1] = {};
    const auto n = read(buf, type, one);
    if (!n || *n != 1U) return std::nullopt;
    return one[0];
}

/** `type` appears in a valid buffer. */
constexpr bool has(std::span<const std::uint8_t> buf, std::uint8_t type) {
    return valid(buf) && detail::locate(buf, type).present;
}

/**
 * The entries of a list: the stretches between separators. `next` yields them in order and
 * false after the last; an empty buffer has none.
 */
class Entries {
public:
    constexpr explicit Entries(std::span<const std::uint8_t> buf) : buf_(buf), ok_(valid(buf)) {}

    constexpr bool ok() const { return ok_; }

    constexpr bool next(std::span<const std::uint8_t> &entry) {
        if (!ok_ || pos_ >= buf_.size()) return false;
        const std::size_t start = pos_;
        while (pos_ < buf_.size() && buf_[pos_] != kSeparator) pos_ += 2U + buf_[pos_ + 1U];
        entry = buf_.subspan(start, pos_ - start);
        if (pos_ < buf_.size()) pos_ += 2U + buf_[pos_ + 1U]; // the separator
        return true;
    }

private:
    std::span<const std::uint8_t> buf_;
    std::size_t pos_ = 0U;
    bool ok_;
};

} // namespace haus::tlv8
