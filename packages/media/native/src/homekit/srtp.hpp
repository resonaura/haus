/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#pragma once

#include <arpa/inet.h>
#include <array>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <netinet/in.h>
#include <string>
#include <sys/socket.h>
#include <unistd.h>
#include <vector>

#if __has_include(<srtp2/srtp.h>)
#include <srtp2/srtp.h>
#else
#include <srtp.h>
#endif

#include "homekit/cache.hpp"

namespace haus {

struct HomeKitTrackConfig {
    int dest_port = 0;
    uint8_t payload_type = 99;
    uint32_t ssrc = 0;
    uint32_t clock_rate = 90000;
    uint32_t default_step = 3000;
    std::string key_hex;  // 60 hex chars = 16-byte master key + 14-byte master salt
};

inline bool ensure_srtp_initialized() {
    static std::once_flag flag;
    static srtp_err_status_t status = srtp_err_status_fail;
    std::call_once(flag, []() { status = srtp_init(); });
    return status == srtp_err_status_ok;
}

inline int hex_nibble(char c) {
    if (c >= '0' && c <= '9')
        return c - '0';
    if (c >= 'a' && c <= 'f')
        return 10 + (c - 'a');
    if (c >= 'A' && c <= 'F')
        return 10 + (c - 'A');
    return -1;
}

inline bool decode_srtp_key_hex(const std::string& hex, std::array<uint8_t, 30>& out) {
    if (hex.size() != 60)
        return false;
    for (size_t i = 0; i < out.size(); ++i) {
        const int hi = hex_nibble(hex[i * 2]);
        const int lo = hex_nibble(hex[i * 2 + 1]);
        if (hi < 0 || lo < 0)
            return false;
        out[i] = static_cast<uint8_t>((hi << 4) | lo);
    }
    return true;
}

inline uint64_t unix_now_us() {
    return static_cast<uint64_t>(
        std::chrono::duration_cast<std::chrono::microseconds>(
            std::chrono::system_clock::now().time_since_epoch())
            .count());
}

/**
 * Encrypts and sends a single HomeKit RTP + muxed RTCP SR track over loopback UDP
 * using AES_CM_128_HMAC_SHA1_80 via libSRTP.
 */
class HomeKitSrtpTrack {
public:
    static constexpr size_t kTrailerSlack = 64;

    HomeKitSrtpTrack() = default;
    ~HomeKitSrtpTrack() { close_track(); }

    HomeKitSrtpTrack(const HomeKitSrtpTrack&) = delete;
    HomeKitSrtpTrack& operator=(const HomeKitSrtpTrack&) = delete;

    bool init(const HomeKitTrackConfig& cfg, bool open_socket = true) {
        close_track();
        if (cfg.payload_type < 96 || cfg.payload_type > 127 || cfg.clock_rate == 0)
            return false;
        if (open_socket && (cfg.dest_port <= 0 || cfg.dest_port > 65535))
            return false;
        if (!ensure_srtp_initialized())
            return false;

        std::array<uint8_t, 30> key_salt{};
        if (!decode_srtp_key_hex(cfg.key_hex, key_salt))
            return false;

        srtp_policy_t policy{};
        srtp_crypto_policy_set_aes_cm_128_hmac_sha1_80(&policy.rtp);
        srtp_crypto_policy_set_aes_cm_128_hmac_sha1_80(&policy.rtcp);
        policy.ssrc.type = ssrc_specific;
        policy.ssrc.value = cfg.ssrc;
        policy.key = key_salt.data();
        policy.next = nullptr;

        const srtp_err_status_t status = srtp_create(&srtp_, &policy);
        std::fill(key_salt.begin(), key_salt.end(), 0);
        if (status != srtp_err_status_ok) {
            srtp_ = nullptr;
            return false;
        }

        if (open_socket) {
            udp_fd_ = socket(AF_INET, SOCK_DGRAM, 0);
            if (udp_fd_ < 0) {
                close_track();
                return false;
            }
            int sndbuf = 1024 * 1024;
            setsockopt(udp_fd_, SOL_SOCKET, SO_SNDBUF, &sndbuf, sizeof(sndbuf));
            dest_ = {};
            dest_.sin_family = AF_INET;
            dest_.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
            dest_.sin_port = htons(static_cast<uint16_t>(cfg.dest_port));
        }

        payload_type_ = cfg.payload_type;
        ssrc_ = cfg.ssrc;
        clock_rate_ = cfg.clock_rate;
        default_step_ = cfg.default_step > 0 ? cfg.default_step : 1;
        seq_ = 1;
        out_ts_ = (clock_rate_ == 90000) ? 0x10000000u : 0x20000000u;
        has_in_ts_ = false;
        force_clock_resync_ = false;
        packets_sent_ = 0;
        octets_sent_ = 0;
        scratch_.reserve(1600 + kTrailerSlack);
        return true;
    }

    void close_track() {
        if (udp_fd_ >= 0) {
            close(udp_fd_);
            udp_fd_ = -1;
        }
        if (srtp_) {
            srtp_dealloc(srtp_);
            srtp_ = nullptr;
        }
    }

    void reset_input_clock() { force_clock_resync_ = true; }

    uint32_t packets_sent() const { return packets_sent_; }
    uint32_t octets_sent() const { return octets_sent_; }
    uint32_t current_rtp_ts() const { return out_ts_; }

    bool protect_rtp(const uint8_t* rtp_in, size_t len, std::vector<uint8_t>& out) {
        if (!srtp_ || !rtp_in || len < 12 || len > 1600)
            return false;
        const size_t hdr = rtp_header_length(rtp_in, len);
        if (hdr == 0)
            return false;

        const uint32_t in_ts = (static_cast<uint32_t>(rtp_in[4]) << 24) |
                               (static_cast<uint32_t>(rtp_in[5]) << 16) |
                               (static_cast<uint32_t>(rtp_in[6]) << 8) | rtp_in[7];
        const auto now = std::chrono::steady_clock::now();

        if (!has_in_ts_) {
            has_in_ts_ = true;
            force_clock_resync_ = false;
            last_in_ts_ = in_ts;
            last_ts_change_ = now;
        } else if (force_clock_resync_) {
            force_clock_resync_ = false;
            const auto elapsed_us = std::chrono::duration_cast<std::chrono::microseconds>(
                                        now - last_ts_change_)
                                        .count();
            const uint64_t ticks =
                elapsed_us > 0 ? (static_cast<uint64_t>(elapsed_us) * clock_rate_) / 1000000ULL : 0;
            out_ts_ += static_cast<uint32_t>(ticks > default_step_ ? ticks : default_step_);
            last_in_ts_ = in_ts;
            last_ts_change_ = now;
        } else if (in_ts != last_in_ts_) {
            const int32_t delta = static_cast<int32_t>(in_ts - last_in_ts_);
            const int32_t max_jump = static_cast<int32_t>(clock_rate_ * 30);
            if (delta > -max_jump && delta < max_jump) {
                out_ts_ += static_cast<uint32_t>(delta);
            } else {
                const auto elapsed_us = std::chrono::duration_cast<std::chrono::microseconds>(
                                            now - last_ts_change_)
                                            .count();
                const uint64_t ticks =
                    elapsed_us > 0 ? (static_cast<uint64_t>(elapsed_us) * clock_rate_) / 1000000ULL : 0;
                out_ts_ += static_cast<uint32_t>(ticks > default_step_ ? ticks : default_step_);
            }
            last_in_ts_ = in_ts;
            last_ts_change_ = now;
        }

        out.resize(len + kTrailerSlack);
        std::memcpy(out.data(), rtp_in, len);
        out[1] = static_cast<uint8_t>((rtp_in[1] & 0x80) | (payload_type_ & 0x7F));
        const uint16_t seq = seq_++;
        write_be16(out.data() + 2, seq);
        write_be32(out.data() + 4, out_ts_);
        write_be32(out.data() + 8, ssrc_);

        int protected_len = static_cast<int>(len);
        if (srtp_protect(srtp_, out.data(), &protected_len) != srtp_err_status_ok)
            return false;

        out.resize(static_cast<size_t>(protected_len));
        ++packets_sent_;
        octets_sent_ += static_cast<uint32_t>(len - hdr);
        return true;
    }

    bool protect_rtcp_sr(std::vector<uint8_t>& out, uint64_t wall_unix_us = 0) {
        if (!srtp_)
            return false;
        if (wall_unix_us == 0)
            wall_unix_us = unix_now_us();

        const uint64_t unix_secs = wall_unix_us / 1000000ULL;
        const uint64_t usecs = wall_unix_us % 1000000ULL;
        const uint32_t ntp_msw = static_cast<uint32_t>(unix_secs + 2208988800ULL);
        const uint32_t ntp_lsw = static_cast<uint32_t>((usecs << 32) / 1000000ULL);

        // RFC 3550 compound RTCP: 28-byte SR + 16-byte SDES CNAME ("haus") = 44 bytes.
        static constexpr size_t kCompoundLen = 44;
        out.assign(kCompoundLen + kTrailerSlack, 0);

        // SR header (28 bytes = 7 words -> length field = 6)
        out[0] = 0x80;
        out[1] = 200;
        write_be16(out.data() + 2, 6);
        write_be32(out.data() + 4, ssrc_);
        write_be32(out.data() + 8, ntp_msw);
        write_be32(out.data() + 12, ntp_lsw);
        write_be32(out.data() + 16, out_ts_);
        write_be32(out.data() + 20, packets_sent_);
        write_be32(out.data() + 24, octets_sent_);

        // SDES header (16 bytes = 4 words -> length field = 3)
        out[28] = 0x81;
        out[29] = 202;
        write_be16(out.data() + 30, 3);
        write_be32(out.data() + 32, ssrc_);
        out[36] = 1;  // CNAME
        out[37] = 4;  // length
        out[38] = 'h';
        out[39] = 'a';
        out[40] = 'u';
        out[41] = 's';
        out[42] = 0;  // END
        out[43] = 0;  // pad

        int protected_len = static_cast<int>(kCompoundLen);
        if (srtp_protect_rtcp(srtp_, out.data(), &protected_len) != srtp_err_status_ok)
            return false;
        out.resize(static_cast<size_t>(protected_len));
        return true;
    }

    bool send_rtp(const uint8_t* rtp_in, size_t len) {
        if (udp_fd_ < 0 || !protect_rtp(rtp_in, len, scratch_))
            return false;
        return sendto(udp_fd_, scratch_.data(), scratch_.size(), 0,
                      reinterpret_cast<const sockaddr*>(&dest_), sizeof(dest_)) >= 0;
    }

    bool send_rtcp_sr(uint64_t wall_unix_us = 0) {
        if (udp_fd_ < 0 || !protect_rtcp_sr(scratch_, wall_unix_us))
            return false;
        return sendto(udp_fd_, scratch_.data(), scratch_.size(), 0,
                      reinterpret_cast<const sockaddr*>(&dest_), sizeof(dest_)) >= 0;
    }

private:
    static void write_be16(uint8_t* p, uint16_t v) {
        p[0] = static_cast<uint8_t>((v >> 8) & 0xFF);
        p[1] = static_cast<uint8_t>(v & 0xFF);
    }

    static void write_be32(uint8_t* p, uint32_t v) {
        p[0] = static_cast<uint8_t>((v >> 24) & 0xFF);
        p[1] = static_cast<uint8_t>((v >> 16) & 0xFF);
        p[2] = static_cast<uint8_t>((v >> 8) & 0xFF);
        p[3] = static_cast<uint8_t>(v & 0xFF);
    }

    srtp_t srtp_ = nullptr;
    int udp_fd_ = -1;
    sockaddr_in dest_{};
    uint8_t payload_type_ = 99;
    uint32_t ssrc_ = 0;
    uint32_t clock_rate_ = 90000;
    uint32_t default_step_ = 3000;
    uint16_t seq_ = 1;
    uint32_t out_ts_ = 0x10000000u;
    bool has_in_ts_ = false;
    bool force_clock_resync_ = false;
    uint32_t last_in_ts_ = 0;
    std::chrono::steady_clock::time_point last_ts_change_{};
    uint32_t packets_sent_ = 0;
    uint32_t octets_sent_ = 0;
    std::vector<uint8_t> scratch_;
};

}  // namespace haus
