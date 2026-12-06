/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#include <arpa/inet.h>
#include <array>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <memory>
#include <netinet/in.h>
#include <string>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <vector>

#include "homekit/cache.hpp"
#include "homekit/srtp.hpp"
#include "homekit/stream.hpp"

namespace {

int fail(const char* msg) {
    std::cerr << "FAIL: " << msg << "\n";
    return 1;
}

std::vector<uint8_t> make_rtp(uint8_t pt, bool marker, uint16_t seq, uint32_t ts, uint32_t ssrc,
                              const std::vector<uint8_t>& payload) {
    std::vector<uint8_t> pkt(12 + payload.size());
    pkt[0] = 0x80;
    pkt[1] = static_cast<uint8_t>((marker ? 0x80 : 0x00) | (pt & 0x7F));
    pkt[2] = static_cast<uint8_t>((seq >> 8) & 0xFF);
    pkt[3] = static_cast<uint8_t>(seq & 0xFF);
    pkt[4] = static_cast<uint8_t>((ts >> 24) & 0xFF);
    pkt[5] = static_cast<uint8_t>((ts >> 16) & 0xFF);
    pkt[6] = static_cast<uint8_t>((ts >> 8) & 0xFF);
    pkt[7] = static_cast<uint8_t>(ts & 0xFF);
    pkt[8] = static_cast<uint8_t>((ssrc >> 24) & 0xFF);
    pkt[9] = static_cast<uint8_t>((ssrc >> 16) & 0xFF);
    pkt[10] = static_cast<uint8_t>((ssrc >> 8) & 0xFF);
    pkt[11] = static_cast<uint8_t>(ssrc & 0xFF);
    std::memcpy(pkt.data() + 12, payload.data(), payload.size());
    return pkt;
}

uint32_t read_be32(const uint8_t* p) {
    return (static_cast<uint32_t>(p[0]) << 24) | (static_cast<uint32_t>(p[1]) << 16) |
           (static_cast<uint32_t>(p[2]) << 8) | p[3];
}

uint16_t read_be16(const uint8_t* p) {
    return static_cast<uint16_t>((static_cast<uint16_t>(p[0]) << 8) | p[1]);
}

srtp_t create_decryptor(uint32_t ssrc, const std::string& key_hex) {
    std::array<uint8_t, 30> key{};
    if (!haus::decode_srtp_key_hex(key_hex, key))
        return nullptr;
    srtp_policy_t policy{};
    srtp_crypto_policy_set_aes_cm_128_hmac_sha1_80(&policy.rtp);
    srtp_crypto_policy_set_aes_cm_128_hmac_sha1_80(&policy.rtcp);
    policy.ssrc.type = ssrc_specific;
    policy.ssrc.value = ssrc;
    policy.key = key.data();
    policy.next = nullptr;
    srtp_t ctx = nullptr;
    if (srtp_create(&ctx, &policy) != srtp_err_status_ok)
        return nullptr;
    return ctx;
}

int bind_loopback_udp(int& out_port) {
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0)
        return -1;
    timeval tv{};
    tv.tv_sec = 1;
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = 0;
    if (bind(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) < 0) {
        close(fd);
        return -1;
    }
    socklen_t len = sizeof(addr);
    if (getsockname(fd, reinterpret_cast<sockaddr*>(&addr), &len) < 0) {
        close(fd);
        return -1;
    }
    out_port = ntohs(addr.sin_port);
    return fd;
}

struct NoopSink final : haus::LiveGopSink {
    void on_video_rtp(const uint8_t*, size_t) override {}
    void on_opus_rtp(const uint8_t*, size_t) override {}
    void on_discontinuity() override {}
};

int test_gop_cache() {
    haus::LiveGopCache cache;
    if (cache.is_homekit_ready())
        return fail("empty cache must not be ready");

    auto sps = make_rtp(96, false, 1, 1000, 0x1111, {0x67, 0x42, 0x00, 0x28});
    auto pps = make_rtp(96, false, 2, 1000, 0x1111, {0x68, 0xCE, 0x3C, 0x80});
    auto idr = make_rtp(96, true, 3, 2000, 0x1111, {0x65, 0x88, 0x84, 0x01});
    auto p1 = make_rtp(96, true, 4, 8000, 0x1111, {0x41, 0x9A, 0x01});
    auto p2 = make_rtp(96, true, 5, 14000, 0x1111, {0x41, 0x9A, 0x02});
    auto opus1 = make_rtp(110, true, 10, 48000, 0x2222, {0xF8, 0xFF, 0xFE});
    auto opus2 = make_rtp(110, true, 11, 48960, 0x2222, {0xF8, 0xAA, 0xBB});

    cache.on_video_rtp(sps.data(), sps.size());
    cache.on_video_rtp(pps.data(), pps.size());
    cache.on_video_rtp(idr.data(), idr.size());
    cache.on_video_rtp(p1.data(), p1.size());
    cache.on_video_rtp(p2.data(), p2.size());

    if (cache.is_homekit_ready(true))
        return fail("cache without opus must not be ready when require_opus=true");
    if (!cache.is_homekit_ready(false))
        return fail("cache with full GOP must be ready when require_opus=false");

    cache.on_opus_rtp(opus1.data(), opus1.size());
    cache.on_opus_rtp(opus2.data(), opus2.size());
    if (!cache.is_homekit_ready(true))
        return fail("cache with GOP and opus must be ready");

    auto sink = std::make_shared<NoopSink>();
    auto snap = cache.subscribe(sink);
    cache.unsubscribe(snap.id);

    // Expected: [SPS(ts=2000), PPS(ts=2000), IDR(ts=2000), P1(ts=8000), P2(ts=14000)]
    if (snap.gop_video.size() != 5)
        return fail("snapshot must contain SPS + PPS + IDR + P1 + P2");
    if (read_be32(snap.gop_video[0].data() + 4) != 2000 || read_be32(snap.gop_video[1].data() + 4) != 2000)
        return fail("SPS/PPS timestamps must align to IDR timestamp");
    if ((snap.gop_video[2][12] & 0x1F) != 5 || (snap.gop_video[4][12] & 0x1F) != 1)
        return fail("GOP order mismatch");
    if (snap.recent_audio.size() != 2)
        return fail("recent_audio must keep latest 2 opus packets");

    // New IDR resets GOP cleanly and carries cached SPS/PPS forward.
    auto idr2 = make_rtp(96, true, 6, 20000, 0x1111, {0x65, 0x88, 0x99});
    cache.on_video_rtp(idr2.data(), idr2.size());
    auto snap2 = cache.subscribe(sink);
    cache.unsubscribe(snap2.id);
    if (snap2.gop_video.size() != 3 || read_be32(snap2.gop_video[2].data() + 4) != 20000)
        return fail("second IDR must start a fresh GOP with SPS/PPS");

    cache.clear();
    if (cache.is_homekit_ready(false))
        return fail("discontinuity clear must drop GOP");
    return 0;
}

int test_srtp_roundtrip() {
    const std::string key_hex = "00112233445566778899aabbccddeeff0102030405060708090a0b0c0d0e";
    constexpr uint32_t kSsrc = 0x12345678u;

    haus::HomeKitTrackConfig cfg;
    cfg.payload_type = 99;
    cfg.ssrc = kSsrc;
    cfg.clock_rate = 90000;
    cfg.default_step = 3000;
    cfg.key_hex = key_hex;

    haus::HomeKitSrtpTrack track;
    if (!track.init(cfg, false))
        return fail("track init failed");

    srtp_t dec = create_decryptor(kSsrc, key_hex);
    if (!dec)
        return fail("decryptor init failed");

    auto in1 = make_rtp(96, false, 400, 10000, 0xAAAA, {0x65, 0x88, 0x01, 0x02});
    auto in2 = make_rtp(96, true, 401, 16000, 0xAAAA, {0x41, 0x9A, 0x03, 0x04, 0x05});

    std::vector<uint8_t> enc1, enc2, sr_enc;
    if (!track.protect_rtp(in1.data(), in1.size(), enc1) ||
        !track.protect_rtp(in2.data(), in2.size(), enc2)) {
        srtp_dealloc(dec);
        return fail("protect_rtp failed");
    }

    int len1 = static_cast<int>(enc1.size());
    int len2 = static_cast<int>(enc2.size());
    if (srtp_unprotect(dec, enc1.data(), &len1) != srtp_err_status_ok ||
        srtp_unprotect(dec, enc2.data(), &len2) != srtp_err_status_ok) {
        srtp_dealloc(dec);
        return fail("srtp_unprotect failed");
    }

    if (static_cast<size_t>(len1) != in1.size() || static_cast<size_t>(len2) != in2.size()) {
        srtp_dealloc(dec);
        return fail("decrypted RTP length mismatch");
    }
    if ((enc1[1] & 0x7F) != 99 || (enc1[1] & 0x80) != 0 || (enc2[1] & 0x80) == 0) {
        srtp_dealloc(dec);
        return fail("PT or Marker bit mismatch");
    }
    if (read_be16(enc1.data() + 2) != 1 || read_be16(enc2.data() + 2) != 2) {
        srtp_dealloc(dec);
        return fail("output sequence numbers must be contiguous");
    }
    if ((read_be32(enc2.data() + 4) - read_be32(enc1.data() + 4)) != 6000) {
        srtp_dealloc(dec);
        return fail("video timestamp delta must be preserved");
    }
    if (read_be32(enc1.data() + 8) != kSsrc || std::memcmp(enc2.data() + 12, in2.data() + 12, 5) != 0) {
        srtp_dealloc(dec);
        return fail("SSRC or payload mismatch");
    }

    if (!track.protect_rtcp_sr(sr_enc, 1700000000500000ULL)) {
        srtp_dealloc(dec);
        return fail("protect_rtcp_sr failed");
    }
    int sr_len = static_cast<int>(sr_enc.size());
    if (srtp_unprotect_rtcp(dec, sr_enc.data(), &sr_len) != srtp_err_status_ok) {
        srtp_dealloc(dec);
        return fail("srtp_unprotect_rtcp failed");
    }
    if (sr_len != 44 || sr_enc[1] != 200 || sr_enc[29] != 202) {
        srtp_dealloc(dec);
        return fail("compound RTCP SR + SDES structure mismatch");
    }
    if (read_be32(sr_enc.data() + 4) != kSsrc || read_be32(sr_enc.data() + 16) != read_be32(enc2.data() + 4) ||
        read_be32(sr_enc.data() + 20) != 2 || read_be32(sr_enc.data() + 24) != 9) {
        srtp_dealloc(dec);
        return fail("SR fields (SSRC / RTP ts / packets / octets) mismatch");
    }

    srtp_dealloc(dec);
    return 0;
}

int test_stream_gop_plus_live() {
    int video_port = 0, audio_port = 0;
    int vfd = bind_loopback_udp(video_port);
    int afd = bind_loopback_udp(audio_port);
    if (vfd < 0 || afd < 0)
        return fail("loopback UDP bind failed");

    haus::LiveGopCache cache;
    auto sps = make_rtp(96, false, 1, 1000, 1, {0x67, 0x42, 0x00, 0x28});
    auto pps = make_rtp(96, false, 2, 1000, 1, {0x68, 0xCE, 0x3C});
    auto idr = make_rtp(96, true, 3, 1000, 1, {0x65, 0x88, 0x01});
    auto p1 = make_rtp(96, true, 4, 7000, 1, {0x41, 0x01});
    auto opus1 = make_rtp(110, true, 1, 9600, 2, {0xF8, 0x01, 0x02});
    cache.on_video_rtp(sps.data(), sps.size());
    cache.on_video_rtp(pps.data(), pps.size());
    cache.on_video_rtp(idr.data(), idr.size());
    cache.on_video_rtp(p1.data(), p1.size());
    cache.on_opus_rtp(opus1.data(), opus1.size());

    const std::string vkey = "111111111111111111111111111111112222222222222222222222222222";
    const std::string akey = "333333333333333333333333333333334444444444444444444444444444";

    haus::HomeKitStreamConfig cfg;
    cfg.stream_id = "test-stream";
    cfg.did = "test-did";
    cfg.video = {.dest_port = video_port, .payload_type = 99, .ssrc = 0x55550001u, .key_hex = vkey};
    cfg.audio = {.dest_port = audio_port, .payload_type = 110, .ssrc = 0x55550002u, .key_hex = akey};
    cfg.gop_pace_us = 0;

    haus::HomeKitStream stream;
    if (!stream.start(cache, cfg)) {
        close(vfd);
        close(afd);
        return fail("HomeKitStream::start failed");
    }

    // Feed a live P2 frame right after start; it must arrive cleanly after P1 without waiting for next IDR.
    auto p2 = make_rtp(96, true, 5, 13000, 1, {0x41, 0x02});
    cache.on_video_rtp(p2.data(), p2.size());

    srtp_t vdec = create_decryptor(0x55550001u, vkey);
    srtp_t adec = create_decryptor(0x55550002u, akey);
    int v_rtp = 0, v_sr = 0, a_rtp = 0, a_sr = 0;
    std::vector<uint8_t> nal_types;
    std::array<uint8_t, 2048> buf{};

    while (v_rtp < 5 || v_sr < 1) {
        ssize_t n = recv(vfd, buf.data(), buf.size(), 0);
        if (n <= 0)
            break;
        int plen = static_cast<int>(n);
        if (buf[1] == 200) {
            if (srtp_unprotect_rtcp(vdec, buf.data(), &plen) != srtp_err_status_ok)
                return fail("video SRTCP unprotect failed");
            ++v_sr;
        } else {
            if (srtp_unprotect(vdec, buf.data(), &plen) != srtp_err_status_ok)
                return fail("video SRTP unprotect failed");
            ++v_rtp;
            nal_types.push_back(buf[12] & 0x1F);
        }
    }

    while (a_rtp < 1 || a_sr < 1) {
        ssize_t n = recv(afd, buf.data(), buf.size(), 0);
        if (n <= 0)
            break;
        int plen = static_cast<int>(n);
        if (buf[1] == 200) {
            if (srtp_unprotect_rtcp(adec, buf.data(), &plen) != srtp_err_status_ok)
                return fail("audio SRTCP unprotect failed");
            ++a_sr;
        } else {
            if (srtp_unprotect(adec, buf.data(), &plen) != srtp_err_status_ok)
                return fail("audio SRTP unprotect failed");
            ++a_rtp;
        }
    }

    stream.stop();
    srtp_dealloc(vdec);
    srtp_dealloc(adec);
    close(vfd);
    close(afd);

    const std::vector<uint8_t> expected = {7, 8, 5, 1, 1};
    if (nal_types != expected)
        return fail("stream must deliver [SPS, PPS, IDR, P1, live P2] in exact order");
    if (v_sr < 1 || a_rtp < 1 || a_sr < 1)
        return fail("stream must deliver video SR, audio RTP, and audio SR");
    return 0;
}

}  // namespace

int main() {
    if (int r = test_gop_cache(); r != 0)
        return r;
    if (int r = test_srtp_roundtrip(); r != 0)
        return r;
    if (int r = test_stream_gop_plus_live(); r != 0)
        return r;
    return 0;
}
