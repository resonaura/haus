/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#pragma once

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>
#include <rtc/rtc.hpp>
#include "homekit/cache.hpp"
#include "media/rtp_pacer.hpp"

namespace haus {

/**
 * Feeds a WebRTC BrowserPeer directly from a warm LiveGopCache (full active H.264 GOP
 * + live 48kHz-clocked Opus RTP), eliminating per-viewer FFmpeg spawn, RTSP probing,
 * and next-IDR GOP stalls while preserving NACK retransmission, pacing, and RTCP SRs.
 */
class DirectWebRtcFeed {
public:
    static constexpr size_t kMaxVideoQueue = 4096;
    static constexpr size_t kMaxAudioQueue = 256;

    struct Config {
        uint8_t video_pt = 102;
        uint8_t audio_pt = 111;
        uint32_t video_ssrc = 0;
        uint32_t audio_ssrc = 0;
        std::shared_ptr<rtc::Track> video_track;
        std::shared_ptr<rtc::Track> audio_track;
        std::shared_ptr<rtc::RtpPacketizationConfig> video_rtp_config;
        std::shared_ptr<rtc::RtpPacketizationConfig> audio_rtp_config;
        std::shared_ptr<rtc::RtcpSrReporter> video_reporter;
        std::shared_ptr<rtc::RtcpSrReporter> audio_reporter;
    };

    DirectWebRtcFeed(LiveGopCache& cache, std::shared_ptr<void> cache_owner, Config cfg)
        : cache_(cache), cache_owner_(std::move(cache_owner)), cfg_(std::move(cfg)) {}

    ~DirectWebRtcFeed() { stop(); }

    DirectWebRtcFeed(const DirectWebRtcFeed&) = delete;
    DirectWebRtcFeed& operator=(const DirectWebRtcFeed&) = delete;

    void start() {
        running_.store(true, std::memory_order_release);
        worker_ = std::thread(&DirectWebRtcFeed::run, this);
    }

    void notify_track_open() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            tracks_signaled_ = true;
        }
        cv_.notify_one();
    }

    void stop() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            running_.store(false, std::memory_order_release);
        }
        cv_.notify_all();
        if (worker_.joinable())
            worker_.join();
        if (sub_id_ != 0) {
            cache_.unsubscribe(sub_id_);
            sub_id_ = 0;
        }
        sink_.reset();
        video_queue_.clear();
        audio_queue_.clear();
    }

private:
    struct TrackClock {
        uint32_t clock_rate = 90000;
        uint32_t default_step = 3000;
        uint16_t out_seq = 1;
        uint32_t out_ts = 0x10000000u;
        bool has_in_ts = false;
        bool force_resync = false;
        uint32_t last_in_ts = 0;
        std::chrono::steady_clock::time_point last_change{};
        std::chrono::steady_clock::time_point last_sr{};

        uint32_t next_timestamp(uint32_t in_ts) {
            const auto now = std::chrono::steady_clock::now();
            if (!has_in_ts) {
                has_in_ts = true;
                force_resync = false;
                last_in_ts = in_ts;
                last_change = now;
                return out_ts;
            }
            if (force_resync) {
                force_resync = false;
                const auto elapsed_us =
                    std::chrono::duration_cast<std::chrono::microseconds>(now - last_change).count();
                const uint64_t ticks =
                    elapsed_us > 0 ? (static_cast<uint64_t>(elapsed_us) * clock_rate) / 1000000ULL : 0;
                out_ts += static_cast<uint32_t>(ticks > default_step ? ticks : default_step);
                last_in_ts = in_ts;
                last_change = now;
                return out_ts;
            }
            if (in_ts != last_in_ts) {
                const int32_t delta = static_cast<int32_t>(in_ts - last_in_ts);
                const int32_t max_jump = static_cast<int32_t>(clock_rate * 30);
                if (delta > -max_jump && delta < max_jump) {
                    out_ts += static_cast<uint32_t>(delta);
                } else {
                    const auto elapsed_us =
                        std::chrono::duration_cast<std::chrono::microseconds>(now - last_change).count();
                    const uint64_t ticks =
                        elapsed_us > 0 ? (static_cast<uint64_t>(elapsed_us) * clock_rate) / 1000000ULL : 0;
                    out_ts += static_cast<uint32_t>(ticks > default_step ? ticks : default_step);
                }
                last_in_ts = in_ts;
                last_change = now;
            }
            return out_ts;
        }
    };

    class Sink final : public LiveGopSink {
    public:
        explicit Sink(DirectWebRtcFeed& owner) : owner_(owner) {}

        void on_video_rtp(const uint8_t* data, size_t len) override {
            owner_.enqueue_video(data, len);
        }

        void on_opus_rtp(const uint8_t* data, size_t len) override {
            owner_.enqueue_audio(data, len);
        }

        void on_discontinuity() override { owner_.mark_discontinuity(); }

    private:
        DirectWebRtcFeed& owner_;
    };

    void enqueue_video(const uint8_t* data, size_t len) {
        std::lock_guard<std::mutex> lock(mutex_);
        if (!running_.load(std::memory_order_relaxed))
            return;
        if (video_queue_.size() >= kMaxVideoQueue) {
            video_queue_.clear();
            discontinuity_ = true;
            return;
        }
        video_queue_.emplace_back(data, data + len);
        cv_.notify_one();
    }

    void enqueue_audio(const uint8_t* data, size_t len) {
        std::lock_guard<std::mutex> lock(mutex_);
        if (!running_.load(std::memory_order_relaxed))
            return;
        if (audio_queue_.size() >= kMaxAudioQueue)
            audio_queue_.erase(audio_queue_.begin());
        audio_queue_.emplace_back(data, data + len);
        cv_.notify_one();
    }

    void mark_discontinuity() {
        std::lock_guard<std::mutex> lock(mutex_);
        discontinuity_ = true;
        video_queue_.clear();
        cv_.notify_one();
    }

    void send_packet(bool is_video, const uint8_t* data, size_t len, TrackClock& clk, RtpPacer& pacer,
                     bool force_sr = false) {
        if (!data || len < sizeof(rtc::RtpHeader) || (data[0] >> 6) != 2)
            return;
        auto& track = is_video ? cfg_.video_track : cfg_.audio_track;
        if (!track || !track->isOpen())
            return;

        scratch_.resize(len);
        std::memcpy(scratch_.data(), data, len);
        auto* header = reinterpret_cast<rtc::RtpHeader*>(scratch_.data());
        const uint32_t out_ts = clk.next_timestamp(header->timestamp());
        header->setSeqNumber(clk.out_seq++);
        header->setTimestamp(out_ts);
        header->setPayloadType(is_video ? cfg_.video_pt : cfg_.audio_pt);
        header->setSsrc(is_video ? cfg_.video_ssrc : cfg_.audio_ssrc);

        try {
            pacer.pace(len, out_ts);
            if (!running_.load(std::memory_order_relaxed))
                return;
            const auto& rtp_cfg = is_video ? cfg_.video_rtp_config : cfg_.audio_rtp_config;
            const auto& reporter = is_video ? cfg_.video_reporter : cfg_.audio_reporter;
            if (rtp_cfg && reporter) {
                rtp_cfg->timestamp = out_ts;
                const auto now = std::chrono::steady_clock::now();
                if (force_sr || now - clk.last_sr >= std::chrono::seconds(1)) {
                    reporter->setNeedsToReport();
                    clk.last_sr = now;
                }
            }
            track->send(reinterpret_cast<const std::byte*>(scratch_.data()), len);
        } catch (...) {
        }
    }

    void run() {
        // Wait until the browser DTLS-SRTP video track opens so the snapshotted GOP is fresh to the ms.
        {
            std::unique_lock<std::mutex> lock(mutex_);
            cv_.wait(lock, [this]() {
                return !running_.load(std::memory_order_relaxed) ||
                       (cfg_.video_track && cfg_.video_track->isOpen());
            });
            if (!running_.load(std::memory_order_relaxed))
                return;
        }

        sink_ = std::make_shared<Sink>(*this);
        LiveGopSnapshot snap = cache_.subscribe(sink_);
        sub_id_ = snap.id;

        TrackClock vclk{.clock_rate = 90000, .default_step = 3000, .out_ts = 0x10000000u};
        TrackClock aclk{.clock_rate = 48000, .default_step = 960, .out_ts = 0x20000000u};
        RtpPacer vpacer(true);
        RtpPacer apacer(false);

        bool wait_idr = snap.gop_video.empty();
        if (!snap.gop_video.empty()) {
            const size_t total = snap.gop_video.size();
            for (size_t i = 0; i < total && running_.load(std::memory_order_acquire); ++i) {
                const bool is_last = (i + 1 == total);
                send_packet(true, snap.gop_video[i].data(), snap.gop_video[i].size(), vclk, vpacer, is_last);
            }
        }
        snap.gop_video.clear();

        std::vector<std::vector<uint8_t>> pending_initial_audio = std::move(snap.recent_audio);
        auto flush_initial_audio = [&]() {
            if (pending_initial_audio.empty() || !cfg_.audio_track || !cfg_.audio_track->isOpen())
                return;
            for (size_t i = 0; i < pending_initial_audio.size() && running_.load(std::memory_order_acquire); ++i) {
                const bool is_last = (i + 1 == pending_initial_audio.size());
                send_packet(false, pending_initial_audio[i].data(), pending_initial_audio[i].size(), aclk, apacer,
                            is_last);
            }
            pending_initial_audio.clear();
        };
        flush_initial_audio();

        std::vector<std::vector<uint8_t>> local_video;
        std::vector<std::vector<uint8_t>> local_audio;
        local_video.reserve(64);
        local_audio.reserve(16);

        while (running_.load(std::memory_order_acquire)) {
            bool had_discontinuity = false;
            {
                std::unique_lock<std::mutex> lock(mutex_);
                cv_.wait_for(lock, std::chrono::milliseconds(100), [this]() {
                    return !running_.load(std::memory_order_relaxed) || discontinuity_ ||
                           !video_queue_.empty() || !audio_queue_.empty();
                });
                if (!running_.load(std::memory_order_relaxed))
                    break;
                if (discontinuity_) {
                    discontinuity_ = false;
                    had_discontinuity = true;
                }
                local_video.swap(video_queue_);
                local_audio.swap(audio_queue_);
            }

            if (had_discontinuity) {
                wait_idr = true;
                vclk.force_resync = true;
                aclk.force_resync = true;
            }

            for (const auto& pkt : local_video) {
                if (!running_.load(std::memory_order_acquire))
                    break;
                if (wait_idr) {
                    const size_t hdr = rtp_header_length(pkt.data(), pkt.size());
                    const uint8_t nal = (hdr > 0 && pkt.size() > hdr) ? (pkt[hdr] & 0x1F) : 0;
                    if (nal == 7 || nal == 8) {
                        send_packet(true, pkt.data(), pkt.size(), vclk, vpacer);
                        continue;
                    }
                    if (!is_h264_idr_start(pkt.data(), pkt.size()))
                        continue;
                    wait_idr = false;
                }
                send_packet(true, pkt.data(), pkt.size(), vclk, vpacer);
            }
            local_video.clear();

            flush_initial_audio();
            for (const auto& pkt : local_audio) {
                if (!running_.load(std::memory_order_acquire))
                    break;
                send_packet(false, pkt.data(), pkt.size(), aclk, apacer);
            }
            local_audio.clear();
        }

        if (sub_id_ != 0) {
            cache_.unsubscribe(sub_id_);
            sub_id_ = 0;
        }
    }

    LiveGopCache& cache_;
    std::shared_ptr<void> cache_owner_;
    Config cfg_;
    uint64_t sub_id_ = 0;
    std::shared_ptr<Sink> sink_;
    std::mutex mutex_;
    std::condition_variable cv_;
    bool tracks_signaled_ = false;
    bool discontinuity_ = false;
    std::vector<std::vector<uint8_t>> video_queue_;
    std::vector<std::vector<uint8_t>> audio_queue_;
    std::vector<uint8_t> scratch_;
    std::atomic<bool> running_{false};
    std::thread worker_;
};

}  // namespace haus
