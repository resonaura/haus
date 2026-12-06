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
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#include "homekit/cache.hpp"
#include "homekit/srtp.hpp"

namespace haus {

struct HomeKitStreamConfig {
    std::string stream_id;
    std::string did;
    HomeKitTrackConfig video;
    HomeKitTrackConfig audio;
    bool require_opus = true;
    uint32_t gop_burst_packets = 12;
    uint32_t gop_pace_us = 500;
};

/**
 * Direct C++ HomeKit live streamer attached to a LiveGopCache.
 * Replays the full active H.264 GOP (SPS+PPS+IDR+P1..P_now) immediately with gentle
 * pacing, sends synchronized SRTCP Sender Reports, and forwards live H.264 + Opus RTP.
 */
class HomeKitStream {
public:
    static constexpr size_t kMaxVideoQueue = 4096;
    static constexpr size_t kMaxAudioQueue = 256;

    HomeKitStream() = default;
    ~HomeKitStream() { stop(); }

    HomeKitStream(const HomeKitStream&) = delete;
    HomeKitStream& operator=(const HomeKitStream&) = delete;

    const std::string& did() const { return did_; }

    bool start(LiveGopCache& cache, const HomeKitStreamConfig& cfg) {
        stop();
        if (!cache.is_homekit_ready(cfg.require_opus))
            return false;

        HomeKitTrackConfig vcfg = cfg.video;
        vcfg.clock_rate = 90000;
        vcfg.default_step = 3000;
        HomeKitTrackConfig acfg = cfg.audio;
        acfg.clock_rate = 48000;
        acfg.default_step = 960;

        if (!video_track_.init(vcfg, true) || !audio_track_.init(acfg, true)) {
            video_track_.close_track();
            audio_track_.close_track();
            return false;
        }

        did_ = cfg.did;
        gop_burst_packets_ = cfg.gop_burst_packets > 0 ? cfg.gop_burst_packets : 12;
        gop_pace_us_ = cfg.gop_pace_us;
        cache_ = &cache;
        sink_ = std::make_shared<Sink>(*this);

        LiveGopSnapshot snap = cache.subscribe(sink_);
        if (snap.gop_video.empty() || (cfg.require_opus && snap.recent_audio.empty())) {
            cache.unsubscribe(snap.id);
            cache_ = nullptr;
            sink_.reset();
            video_track_.close_track();
            audio_track_.close_track();
            return false;
        }

        sub_id_ = snap.id;
        initial_gop_ = std::move(snap.gop_video);
        initial_audio_ = std::move(snap.recent_audio);
        running_.store(true, std::memory_order_release);
        worker_ = std::thread(&HomeKitStream::run, this);
        return true;
    }

    void stop() {
        if (cache_ && sub_id_ != 0) {
            cache_->unsubscribe(sub_id_);
            sub_id_ = 0;
        }
        cache_ = nullptr;
        {
            std::lock_guard<std::mutex> lock(queue_mutex_);
            running_.store(false, std::memory_order_release);
        }
        cv_.notify_all();
        if (worker_.joinable())
            worker_.join();
        sink_.reset();
        video_track_.close_track();
        audio_track_.close_track();
        initial_gop_.clear();
        initial_audio_.clear();
        video_queue_.clear();
        audio_queue_.clear();
        discontinuity_ = false;
    }

private:
    class Sink final : public LiveGopSink {
    public:
        explicit Sink(HomeKitStream& owner) : owner_(owner) {}

        void on_video_rtp(const uint8_t* data, size_t len) override {
            owner_.enqueue_video(data, len);
        }

        void on_opus_rtp(const uint8_t* data, size_t len) override {
            owner_.enqueue_audio(data, len);
        }

        void on_discontinuity() override { owner_.mark_discontinuity(); }

    private:
        HomeKitStream& owner_;
    };

    void enqueue_video(const uint8_t* data, size_t len) {
        std::lock_guard<std::mutex> lock(queue_mutex_);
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
        std::lock_guard<std::mutex> lock(queue_mutex_);
        if (!running_.load(std::memory_order_relaxed))
            return;
        if (audio_queue_.size() >= kMaxAudioQueue)
            audio_queue_.erase(audio_queue_.begin());
        audio_queue_.emplace_back(data, data + len);
        cv_.notify_one();
    }

    void mark_discontinuity() {
        std::lock_guard<std::mutex> lock(queue_mutex_);
        discontinuity_ = true;
        video_queue_.clear();
        cv_.notify_one();
    }

    void run() {
        bool wait_idr = false;
        {
            std::lock_guard<std::mutex> lock(queue_mutex_);
            if (discontinuity_) {
                discontinuity_ = false;
                wait_idr = true;
                initial_gop_.clear();
                initial_audio_.clear();
            }
        }

        // Phase 1: Replay full current GOP (SPS + PPS + IDR + P1..P_now) gently paced.
        uint32_t sent_in_burst = 0;
        for (const auto& pkt : initial_gop_) {
            if (!running_.load(std::memory_order_acquire))
                return;
            video_track_.send_rtp(pkt.data(), pkt.size());
            if (++sent_in_burst >= gop_burst_packets_ && gop_pace_us_ > 0) {
                sent_in_burst = 0;
                std::unique_lock<std::mutex> lock(queue_mutex_);
                cv_.wait_for(lock, std::chrono::microseconds(gop_pace_us_),
                             [this]() { return !running_.load(std::memory_order_relaxed); });
                if (!running_.load(std::memory_order_relaxed))
                    return;
            }
        }
        initial_gop_.clear();

        // Send latest 1-2 Opus audio packets so audio SR anchors to the exact same wall clock.
        for (const auto& pkt : initial_audio_) {
            if (!running_.load(std::memory_order_acquire))
                return;
            audio_track_.send_rtp(pkt.data(), pkt.size());
        }
        initial_audio_.clear();

        // Phase 2: Immediately emit synchronized SRTCP Sender Reports for instant AVFoundation lock.
        const uint64_t init_wall_us = unix_now_us();
        if (video_track_.packets_sent() > 0)
            video_track_.send_rtcp_sr(init_wall_us);
        if (audio_track_.packets_sent() > 0)
            audio_track_.send_rtcp_sr(init_wall_us);

        auto last_sr = std::chrono::steady_clock::now();
        auto sr_interval = std::chrono::milliseconds(150);

        std::vector<std::vector<uint8_t>> local_video;
        std::vector<std::vector<uint8_t>> local_audio;
        local_video.reserve(64);
        local_audio.reserve(16);

        // Phase 3: Forward live video + Opus audio with sub-millisecond latency.
        while (running_.load(std::memory_order_acquire)) {
            bool had_discontinuity = false;
            {
                std::unique_lock<std::mutex> lock(queue_mutex_);
                cv_.wait_for(lock, std::chrono::milliseconds(200), [this]() {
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
                video_track_.reset_input_clock();
                audio_track_.reset_input_clock();
            }

            for (const auto& pkt : local_video) {
                if (wait_idr) {
                    const size_t hdr = rtp_header_length(pkt.data(), pkt.size());
                    const uint8_t nal = (hdr > 0 && pkt.size() > hdr) ? (pkt[hdr] & 0x1F) : 0;
                    if (nal == 7 || nal == 8) {
                        video_track_.send_rtp(pkt.data(), pkt.size());
                        continue;
                    }
                    if (!is_h264_idr_start(pkt.data(), pkt.size()))
                        continue;
                    wait_idr = false;
                }
                video_track_.send_rtp(pkt.data(), pkt.size());
            }
            local_video.clear();

            for (const auto& pkt : local_audio)
                audio_track_.send_rtp(pkt.data(), pkt.size());
            local_audio.clear();

            const auto now = std::chrono::steady_clock::now();
            if (now - last_sr >= sr_interval) {
                const uint64_t wall_us = unix_now_us();
                if (video_track_.packets_sent() > 0)
                    video_track_.send_rtcp_sr(wall_us);
                if (audio_track_.packets_sent() > 0)
                    audio_track_.send_rtcp_sr(wall_us);
                last_sr = now;
                sr_interval = std::chrono::milliseconds(500);
            }
        }
    }

    std::string did_;
    LiveGopCache* cache_ = nullptr;
    uint64_t sub_id_ = 0;
    std::shared_ptr<Sink> sink_;
    uint32_t gop_burst_packets_ = 12;
    uint32_t gop_pace_us_ = 500;
    HomeKitSrtpTrack video_track_;
    HomeKitSrtpTrack audio_track_;
    std::vector<std::vector<uint8_t>> initial_gop_;
    std::vector<std::vector<uint8_t>> initial_audio_;
    std::mutex queue_mutex_;
    std::condition_variable cv_;
    std::vector<std::vector<uint8_t>> video_queue_;
    std::vector<std::vector<uint8_t>> audio_queue_;
    bool discontinuity_ = false;
    std::atomic<bool> running_{false};
    std::thread worker_;
};

}  // namespace haus
