/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * HAP's encrypted session after Pair Verify: frames of a 2-byte little-endian length (the AAD),
 * 1 to 1024 bytes of ChaCha20-Poly1305 ciphertext and its 16-byte tag, with a 64-bit counter
 * per direction as the nonce. The session is itself a byte stream, so HTTP messages run over it
 * as over the plain connection. A fault of any kind ends it: no frame is skipped or retried,
 * because the counters would no longer match.
 */

#pragma once

#include "haus/crypto/pairing.h"
#include "haus/crypto/secure.hpp"
#include "haus/net/hap/message.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>

namespace haus::hap {

inline constexpr std::size_t kFrame = 1024U;
inline constexpr std::size_t kTag = 16U;

/** The two directions' keys from Pair Verify's shared secret. */
struct Keys {
    std::array<std::uint8_t, 32> write{}; // controller to accessory
    std::array<std::uint8_t, 32> read{};  // accessory to controller
};

namespace detail {

constexpr std::array<std::uint8_t, 12> counterNonce(std::uint64_t n) {
    std::array<std::uint8_t, 12> out{};
    for (std::size_t i = 0; i < 8U; ++i) out[4U + i] = static_cast<std::uint8_t>(n >> (8U * i));
    return out;
}

} // namespace detail

template <ByteStream T> class Session {
public:
    Session(T &transport, const Keys &keys) : t_(transport), keys_(keys) {}
    Session(const Session &) = delete;
    Session &operator=(const Session &) = delete;
    ~Session() { end(); }

    bool alive() const { return alive_; }
    /** Decrypted bytes not yet read. */
    bool buffered() const { return used_ < avail_; }

    /** Clears the keys; later calls fail. The transport is the caller's to close. */
    void end() {
        crypto::zeroize(keys_.write);
        crypto::zeroize(keys_.read);
        crypto::zeroize(plain_);
        crypto::zeroize(wire_);
        alive_ = false;
        avail_ = used_ = 0U;
    }

    bool sendAll(std::span<const std::uint8_t> data) {
        std::size_t off = 0U;
        while (alive_ && off < data.size()) {
            const std::size_t n = std::min(data.size() - off, kFrame);
            wire_[0] = static_cast<std::uint8_t>(n & 0xffU);
            wire_[1] = static_cast<std::uint8_t>(n >> 8U);
            const auto nonce = detail::counterNonce(sent_);
            if (sent_ == UINT64_MAX ||
                !haus_hap_aead_encrypt(keys_.write.data(), nonce.data(), wire_.data(), 2U, data.data() + off, n,
                                       wire_.data() + 2U, wire_.data() + 2U + n) ||
                !t_.sendAll(std::span<const std::uint8_t>(wire_.data(), 2U + n + kTag))) {
                end();
                break;
            }
            ++sent_;
            off += n;
        }
        return alive_;
    }

    /** Decrypted bytes: > 0, 0 when the accessory closed between frames, < 0 on any fault. */
    int recvSome(std::span<std::uint8_t> out) {
        if (!alive_ || out.empty()) return -1;
        if (used_ == avail_) {
            const int got = frame();
            if (got <= 0) return got;
        }
        const std::size_t n = std::min(out.size(), avail_ - used_);
        for (std::size_t i = 0; i < n; ++i) out[i] = plain_[used_ + i];
        used_ += n;
        return static_cast<int>(n);
    }

private:
    /** Fills `dst`, or false; `clean` when the stream ended before its first byte. */
    bool exact(std::span<std::uint8_t> dst, bool &clean) {
        std::size_t got = 0U;
        clean = false;
        while (got < dst.size()) {
            const int n = t_.recvSome(dst.subspan(got));
            if (n <= 0) {
                clean = n == 0 && got == 0U;
                return false;
            }
            got += std::min(static_cast<std::size_t>(n), dst.size() - got);
        }
        return true;
    }

    /** Reads and opens one frame into plain_, in place: no frame-sized buffer on the stack. */
    int frame() {
        std::array<std::uint8_t, 2> aad{};
        std::array<std::uint8_t, kTag> tag{};
        bool clean = false;
        if (!exact(aad, clean)) {
            end();
            return clean ? 0 : -1;
        }
        const std::size_t n = static_cast<std::size_t>(aad[0]) | (static_cast<std::size_t>(aad[1]) << 8U);
        const auto nonce = detail::counterNonce(received_);
        const bool ok = n >= 1U && n <= kFrame && received_ != UINT64_MAX &&
                        exact(std::span<std::uint8_t>(plain_.data(), n), clean) && exact(tag, clean) &&
                        haus_hap_aead_decrypt(keys_.read.data(), nonce.data(), aad.data(), 2U, plain_.data(), n,
                                              tag.data(), plain_.data());
        if (!ok) {
            end();
            return -1;
        }
        ++received_;
        avail_ = n;
        used_ = 0U;
        return static_cast<int>(n);
    }

    T &t_;
    Keys keys_;
    std::array<std::uint8_t, kFrame> plain_{};
    std::array<std::uint8_t, 2U + kFrame + kTag> wire_{}; // the frame being sent
    std::size_t avail_ = 0U, used_ = 0U;
    std::uint64_t sent_ = 0U, received_ = 0U;
    bool alive_ = true;
};

} // namespace haus::hap
