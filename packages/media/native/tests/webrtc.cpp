/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#include <rtc/rtc.hpp>

#include "homekit/cache.hpp"
#include "webrtc/direct.hpp"
#include "media/track_nack_responder.hpp"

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

}  // namespace

int main() {
    rtc::InitLogger(rtc::LogLevel::Warning);

    // Pre-populate LiveGopCache with SPS + PPS (from an earlier seq!) + IDR + P1 + P2 + Opus.
    // Non-contiguous SPS/PPS seq verifies DirectWebRtcFeed emits clean contiguous WebRTC seqs.
    auto cache = std::make_shared<haus::LiveGopCache>();
    auto sps = make_rtp(96, false, 10, 1000, 0x1111, {0x67, 0x42, 0x00, 0x1F});
    auto pps = make_rtp(96, false, 11, 1000, 0x1111, {0x68, 0xCE, 0x3C, 0x80});
    auto idr = make_rtp(96, true, 500, 10000, 0x1111, {0x65, 0x88, 0x84, 0x01});
    auto p1 = make_rtp(96, true, 501, 16000, 0x1111, {0x41, 0x9A, 0x01});
    auto p2 = make_rtp(96, true, 502, 22000, 0x1111, {0x41, 0x9A, 0x02});
    auto opus1 = make_rtp(110, true, 90, 48000, 0x2222, {0xF8, 0xFF, 0xFE});
    cache->on_video_rtp(sps.data(), sps.size());
    cache->on_video_rtp(pps.data(), pps.size());
    cache->on_video_rtp(idr.data(), idr.size());
    cache->on_video_rtp(p1.data(), p1.size());
    cache->on_video_rtp(p2.data(), p2.size());
    cache->on_opus_rtp(opus1.data(), opus1.size());

    rtc::Configuration cfg;
    cfg.bindAddress = "127.0.0.1";
    cfg.disableAutoNegotiation = true;

    auto client = std::make_shared<rtc::PeerConnection>(cfg);
    auto server = std::make_shared<rtc::PeerConnection>(cfg);

    std::mutex rx_mu;
    std::condition_variable rx_cv;
    std::vector<uint8_t> rx_nals;
    std::vector<uint16_t> rx_seqs;
    std::vector<uint32_t> rx_ts;
    int rx_audio = 0;

    rtc::Description::Video c_vid("0", rtc::Description::Direction::RecvOnly);
    c_vid.addH264Codec(102, "packetization-mode=1;profile-level-id=42001f;level-asymmetry-allowed=1");
    auto c_vtrack = client->addTrack(c_vid);
    c_vtrack->onMessage([&](rtc::binary msg) {
        if (msg.size() <= 12)
            return;
        const auto* b = reinterpret_cast<const uint8_t*>(msg.data());
        if ((b[1] & 0x7F) != 102)
            return;
        const uint16_t seq = static_cast<uint16_t>((static_cast<uint16_t>(b[2]) << 8) | b[3]);
        const uint32_t ts = (static_cast<uint32_t>(b[4]) << 24) | (static_cast<uint32_t>(b[5]) << 16) |
                            (static_cast<uint32_t>(b[6]) << 8) | b[7];
        std::lock_guard<std::mutex> lock(rx_mu);
        rx_nals.push_back(b[12] & 0x1F);
        rx_seqs.push_back(seq);
        rx_ts.push_back(ts);
        rx_cv.notify_all();
    }, nullptr);

    rtc::Description::Audio c_aud("1", rtc::Description::Direction::RecvOnly);
    c_aud.addOpusCodec(111);
    auto c_atrack = client->addTrack(c_aud);
    c_atrack->onMessage([&](rtc::binary msg) {
        if (msg.size() <= 12)
            return;
        const auto* b = reinterpret_cast<const uint8_t*>(msg.data());
        if ((b[1] & 0x7F) != 111)
            return;
        std::lock_guard<std::mutex> lock(rx_mu);
        ++rx_audio;
        rx_cv.notify_all();
    }, nullptr);

    constexpr uint32_t kVSsrc = 0x12340001u;
    constexpr uint32_t kASsrc = 0x12340002u;
    rtc::Description::Video s_vid("0", rtc::Description::Direction::SendOnly);
    s_vid.addH264Codec(102, "packetization-mode=1;profile-level-id=42001f;level-asymmetry-allowed=1");
    s_vid.addSSRC(kVSsrc, "haus-camera");
    auto s_vtrack = server->addTrack(s_vid);
    auto vcfg = std::make_shared<rtc::RtpPacketizationConfig>(kVSsrc, "haus-camera", 102, 90000);
    auto vrep = std::make_shared<rtc::RtcpSrReporter>(vcfg);
    vrep->addToChain(std::make_shared<haus::TrackNackResponder>(kVSsrc, 2048));
    s_vtrack->setMediaHandler(vrep);

    rtc::Description::Audio s_aud("1", rtc::Description::Direction::SendOnly);
    s_aud.addOpusCodec(111);
    s_aud.addSSRC(kASsrc, "haus-camera");
    auto s_atrack = server->addTrack(s_aud);
    auto acfg = std::make_shared<rtc::RtpPacketizationConfig>(kASsrc, "haus-camera", 111, 48000);
    auto arep = std::make_shared<rtc::RtcpSrReporter>(acfg);
    arep->addToChain(std::make_shared<haus::TrackNackResponder>(kASsrc, 512));
    s_atrack->setMediaHandler(arep);

    auto feed = std::make_shared<haus::DirectWebRtcFeed>(
        *cache,
        cache,
        haus::DirectWebRtcFeed::Config{
            .video_pt = 102,
            .audio_pt = 111,
            .video_ssrc = kVSsrc,
            .audio_ssrc = kASsrc,
            .video_track = s_vtrack,
            .audio_track = s_atrack,
            .video_rtp_config = vcfg,
            .audio_rtp_config = acfg,
            .video_reporter = vrep,
            .audio_reporter = arep,
        });
    std::weak_ptr<haus::DirectWebRtcFeed> weak_feed = feed;
    s_vtrack->onOpen([weak_feed]() {
        if (auto f = weak_feed.lock())
            f->notify_track_open();
    });
    s_atrack->onOpen([weak_feed]() {
        if (auto f = weak_feed.lock())
            f->notify_track_open();
    });
    feed->start();

    client->onLocalCandidate([server](rtc::Candidate c) {
        try { server->addRemoteCandidate(c); } catch (...) {}
    });
    server->onLocalCandidate([client](rtc::Candidate c) {
        try { client->addRemoteCandidate(c); } catch (...) {}
    });

    client->setLocalDescription(rtc::Description::Type::Offer);
    auto offer = client->localDescription();
    if (!offer)
        return fail("client did not produce offer");
    server->setRemoteDescription(*offer);
    server->setLocalDescription(rtc::Description::Type::Answer);
    auto answer = server->localDescription();
    if (!answer)
        return fail("server did not produce answer");
    client->setRemoteDescription(*answer);

    // Wait for initial full mid-GOP [SPS, PPS, IDR, P1, P2] + Opus audio.
    {
        std::unique_lock<std::mutex> lock(rx_mu);
        const bool ok = rx_cv.wait_for(lock, std::chrono::seconds(5), [&]() {
            return rx_nals.size() >= 5 && rx_audio >= 1;
        });
        if (!ok) {
            feed->stop();
            return fail("timed out waiting for direct WebRTC GOP + Opus");
        }
    }

    // Feed live P3 immediately; it must arrive right behind P2 with zero IDR wait.
    auto p3 = make_rtp(96, true, 503, 28000, 0x1111, {0x41, 0x9A, 0x03});
    cache->on_video_rtp(p3.data(), p3.size());
    {
        std::unique_lock<std::mutex> lock(rx_mu);
        const bool ok = rx_cv.wait_for(lock, std::chrono::seconds(2), [&]() {
            return rx_nals.size() >= 6;
        });
        if (!ok) {
            feed->stop();
            return fail("timed out waiting for live P3 after mid-GOP replay");
        }
    }

    feed->stop();
    client->close();
    server->close();

    const std::vector<uint8_t> expected_nals = {7, 8, 5, 1, 1, 1};
    if (rx_nals != expected_nals)
        return fail("NAL order mismatch (expected SPS, PPS, IDR, P1, P2, live P3)");
    for (size_t i = 0; i < rx_seqs.size(); ++i) {
        if (rx_seqs[i] != static_cast<uint16_t>(1 + i))
            return fail("WebRTC outgoing RTP sequence must be contiguous without gaps");
    }
    if ((rx_ts[3] - rx_ts[2]) != 6000 || (rx_ts[5] - rx_ts[4]) != 6000)
        return fail("WebRTC video RTP media clock deltas must be preserved");
    return 0;
}
