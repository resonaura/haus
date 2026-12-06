/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#include <arpa/inet.h>
#include <cassert>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>
#include <vector>
#include "mpegts/stream.hpp"

namespace {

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

uint64_t decode_pts(const uint8_t* p) {
    return (static_cast<uint64_t>((p[0] >> 1) & 0x07) << 30) |
           (static_cast<uint64_t>(p[1]) << 22) |
           (static_cast<uint64_t>((p[2] >> 1) & 0x7F) << 15) |
           (static_cast<uint64_t>(p[3]) << 7) | static_cast<uint64_t>((p[4] >> 1) & 0x7F);
}

void test_muxer_crc_and_packets() {
    haus::MpegTsMuxer mux;
    std::vector<uint8_t> ts;
    mux.write_pat(ts);
    mux.write_pmt(ts, true, 0);
    assert(ts.size() == 376);
    assert(ts[0] == 0x47 && ts[188] == 0x47);
    // PAT section CRC over bytes [5..21) (12 section + 4 CRC) must verify to zero.
    assert(haus::mpegts_crc32(ts.data() + 5, 16) == 0);
    // PMT with video + audio has 22 section bytes + 4 CRC = 26 bytes.
    assert(haus::mpegts_crc32(ts.data() + 188 + 5, 26) == 0);

    std::vector<uint8_t> video(400, 0xAB);
    mux.write_video_au(ts, video.data(), video.size(), 10800, true, true);
    assert((ts.size() % 188) == 0);
    for (size_t off = 0; off < ts.size(); off += 188)
        assert(ts[off] == 0x47);
}

void test_h264_and_aac_extractors() {
    haus::H264AuAssembler asm_;
    std::vector<haus::H264AccessUnit> aus;
    const std::vector<uint8_t> sps = {0x67, 0x42, 0xE0, 0x1F};
    const std::vector<uint8_t> pps = {0x68, 0xCE, 0x3C, 0x80};
    // STAP-A containing SPS + PPS
    std::vector<uint8_t> stap = {0x18, 0x00, 0x04, 0x67, 0x42, 0xE0, 0x1F,
                                 0x00, 0x04, 0x68, 0xCE, 0x3C, 0x80};
    auto p0 = make_rtp(96, false, 1, 90000, 1, stap);
    // FU-A IDR split across 2 packets
    auto p1 = make_rtp(96, false, 2, 90000, 1, {0x7C, 0x85, 0x11, 0x22});
    auto p2 = make_rtp(96, true, 3, 90000, 1, {0x7C, 0x45, 0x33, 0x44});
    asm_.push_rtp(p0.data(), p0.size(), aus);
    asm_.push_rtp(p1.data(), p1.size(), aus);
    assert(aus.empty());
    asm_.push_rtp(p2.data(), p2.size(), aus);
    assert(aus.size() == 1);
    assert(aus[0].is_idr);
    assert(aus[0].rtp_ts == 90000);
    // Expected: AUD(6) + SC+SPS(8) + SC+PPS(8) + SC+IDR(9) = 31 bytes
    assert(aus[0].annexb.size() == 31);

    // Multi-frame RFC 3640 aac-hbr RTP packet containing 2 AAC frames (len 5 and len 4).
    const std::vector<uint8_t> aac_payload = {
        0x00, 0x20,  // AU-headers-length = 32 bits (2 headers)
        0x00, 0x28,  // size = 5 << 3 = 40
        0x00, 0x20,  // size = 4 << 3 = 32
        0x21, 0x10, 0x04, 0x60, 0x8C,
        0x21, 0x10, 0x04, 0x70,
    };
    auto ap = make_rtp(97, true, 10, 16000, 2, aac_payload);
    std::vector<haus::AdtsFrame> adts;
    haus::extract_aac_hbr_adts(ap.data(), ap.size(), adts);
    assert(adts.size() == 2);
    assert(adts[0].rtp_ts_16k == 16000);
    assert(adts[1].rtp_ts_16k == 17024);
    assert(adts[0].bytes.size() == 12 && adts[0].bytes[0] == 0xFF && adts[0].bytes[1] == 0xF1);
    assert(adts[1].bytes.size() == 11 && adts[1].bytes[2] == 0x60);
}

void test_loopback_mpegts_stream() {
    haus::LiveGopCache cache;
    const auto sps = make_rtp(96, false, 1, 90000, 7, {0x67, 0x42, 0xE0, 0x1F});
    const auto pps = make_rtp(96, false, 2, 90000, 7, {0x68, 0xCE, 0x3C, 0x80});
    const auto idr = make_rtp(96, true, 3, 90000, 7, {0x65, 0x88, 0x84, 0x00});
    const auto p1 = make_rtp(96, true, 4, 96000, 7, {0x41, 0x9A, 0x11, 0x01});
    const auto p2 = make_rtp(96, true, 5, 102000, 7, {0x41, 0x9A, 0x22, 0x02});
    cache.on_video_rtp(sps.data(), sps.size());
    cache.on_video_rtp(pps.data(), pps.size());
    cache.on_video_rtp(idr.data(), idr.size());
    cache.on_video_rtp(p1.data(), p1.size());
    cache.on_video_rtp(p2.data(), p2.size());

    const auto aac1 = make_rtp(97, true, 1, 16000, 8, {0x00, 0x10, 0x00, 0x20, 0x21, 0x10, 0x04, 0x60});
    cache.on_aac_rtp(aac1.data(), aac1.size());

    haus::MpegTsStream stream;
    assert(stream.start(cache, "ts-1", "cam-1"));
    assert(stream.port() > 0);

    const int fd = ::socket(AF_INET, SOCK_STREAM, 0);
    assert(fd >= 0);
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons(static_cast<uint16_t>(stream.port()));
    assert(::connect(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0);

    // Initial burst: PAT(1) + PMT(1) + IDR(1) + P1(1) + P2(1) + AAC(1) = 6 * 188 = 1128 bytes.
    std::vector<uint8_t> buf(1128);
    size_t got = 0;
    while (got < buf.size()) {
        const ssize_t n = ::recv(fd, buf.data() + got, buf.size() - got, 0);
        assert(n > 0);
        got += static_cast<size_t>(n);
    }

    // Extract video & audio PTS from TS packets.
    std::vector<uint64_t> video_pts;
    std::vector<uint64_t> audio_pts;
    for (size_t off = 0; off < buf.size(); off += 188) {
        assert(buf[off] == 0x47);
        const uint16_t pid = static_cast<uint16_t>(((buf[off + 1] & 0x1F) << 8) | buf[off + 2]);
        const bool pusi = (buf[off + 1] & 0x40) != 0;
        if (!pusi || (pid != 0x0100 && pid != 0x0101))
            continue;
        size_t pos = off + 4;
        const uint8_t afc = (buf[off + 3] >> 4) & 0x03;
        if (afc == 3)
            pos += 1 + buf[pos];
        assert(buf[pos] == 0x00 && buf[pos + 1] == 0x00 && buf[pos + 2] == 0x01);
        const uint64_t pts = decode_pts(buf.data() + pos + 9);
        if (pid == 0x0100)
            video_pts.push_back(pts);
        else
            audio_pts.push_back(pts);
    }
    assert(video_pts.size() == 3);
    assert(video_pts[0] == 9000);   // IDR pre-roll
    assert(video_pts[1] == 9001);   // P1 pre-roll (+1 tick)
    assert(video_pts[2] == 10800);  // P2 live edge (+20 ms)
    assert(audio_pts.size() == 1);
    assert(audio_pts[0] == 10800);  // Audio aligned to P2 live edge!

    // Push live P3 (+6000 ticks) and live AAC (+1024 samples -> +5760 ticks).
    const auto p3 = make_rtp(96, true, 6, 108000, 7, {0x41, 0x9A, 0x33, 0x03});
    const auto aac2 = make_rtp(97, true, 2, 17024, 8, {0x00, 0x10, 0x00, 0x20, 0x21, 0x10, 0x04, 0x70});
    cache.on_video_rtp(p3.data(), p3.size());
    cache.on_aac_rtp(aac2.data(), aac2.size());

    std::vector<uint8_t> live_buf(376);
    got = 0;
    while (got < live_buf.size()) {
        const ssize_t n = ::recv(fd, live_buf.data() + got, live_buf.size() - got, 0);
        assert(n > 0);
        got += static_cast<size_t>(n);
    }
    for (size_t off = 0; off < live_buf.size(); off += 188) {
        assert(live_buf[off] == 0x47);
        const uint16_t pid =
            static_cast<uint16_t>(((live_buf[off + 1] & 0x1F) << 8) | live_buf[off + 2]);
        size_t pos = off + 4;
        if (((live_buf[off + 3] >> 4) & 0x03) == 3)
            pos += 1 + live_buf[pos];
        const uint64_t pts = decode_pts(live_buf.data() + pos + 9);
        if (pid == 0x0100)
            video_pts.push_back(pts);
        else if (pid == 0x0101)
            audio_pts.push_back(pts);
    }
    assert(video_pts.size() == 4 && video_pts[3] == 16800);
    assert(audio_pts.size() == 2 && audio_pts[1] == 16560);

    ::close(fd);
    stream.stop();
}

}  // namespace

int main() {
    test_muxer_crc_and_packets();
    test_h264_and_aac_extractors();
    test_loopback_mpegts_stream();
    return 0;
}
