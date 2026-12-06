/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#pragma once

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <deque>
#include <memory>
#include <mutex>
#include <unistd.h>
#include <vector>
#include "media/rtp_ingress.hpp"

namespace haus {

struct LiveGopSink {
    virtual ~LiveGopSink() = default;
    virtual void on_video_rtp(const uint8_t* data, size_t len) = 0;
    virtual void on_opus_rtp(const uint8_t* data, size_t len) = 0;
    virtual void on_aac_rtp(const uint8_t* /*data*/, size_t /*len*/) {}
    virtual void on_discontinuity() = 0;
};

struct LiveGopSnapshot {
    uint64_t id = 0;
    std::vector<std::vector<uint8_t>> gop_video;
    std::vector<std::vector<uint8_t>> recent_audio;
    std::vector<std::vector<uint8_t>> recent_aac;
    bool aac_fresh = false;
};

inline size_t rtp_header_length(const uint8_t* data, size_t len) {
    if (!data || len < 12 || (data[0] >> 6) != 2)
        return 0;
    size_t hdr = 12 + static_cast<size_t>(data[0] & 0x0F) * 4;
    if (len < hdr)
        return 0;
    if (data[0] & 0x10) {
        if (len < hdr + 4)
            return 0;
        const size_t ext_words = (static_cast<size_t>(data[hdr + 2]) << 8) | data[hdr + 3];
        hdr += 4 + ext_words * 4;
        if (len < hdr)
            return 0;
    }
    return hdr;
}

inline bool is_h264_idr_start(const uint8_t* data, size_t len) {
    const size_t hdr = rtp_header_length(data, len);
    if (hdr == 0 || len <= hdr)
        return false;
    const uint8_t* p = data + hdr;
    const size_t plen = len - hdr;
    const uint8_t nal = p[0] & 0x1F;
    if (nal == 5)
        return true;
    if (nal == 28 && plen >= 2)
        return ((p[1] & 0x1F) == 5) && ((p[1] & 0x80) != 0);
    if (nal == 24) {
        size_t off = 1;
        while (off + 2 <= plen) {
            const size_t nlen = (static_cast<size_t>(p[off]) << 8) | p[off + 1];
            off += 2;
            if (nlen == 0 || off + nlen > plen)
                break;
            if ((p[off] & 0x1F) == 5)
                return true;
            off += nlen;
        }
    }
    return false;
}

/**
 * Maintains the complete active H.264 GOP (SPS + PPS + IDR + P1..P_now) and
 * the most recent 24 kHz Opus audio packets for zero-stall HomeKit attachment.
 */
class LiveGopCache {
public:
    static constexpr size_t kMaxGopBytes = 8 * 1024 * 1024;
    static constexpr size_t kMaxGopPackets = 8192;
    static constexpr size_t kMaxOpusRing = 2;
    static constexpr size_t kMaxAacRing = 4;
    static constexpr int64_t kOpusStaleMs = 5000;
    static constexpr int64_t kAacStaleMs = 5000;

    void on_video_rtp(const uint8_t* data, size_t len) {
        const size_t hdr = rtp_header_length(data, len);
        if (hdr == 0 || len <= hdr)
            return;
        const uint8_t* p = data + hdr;
        const size_t plen = len - hdr;
        const uint8_t nal = p[0] & 0x1F;
        const bool is_fu = (nal == 28 && plen >= 2);
        const uint8_t fu_type = is_fu ? (p[1] & 0x1F) : 0;
        const bool fu_start = is_fu && ((p[1] & 0x80) != 0);

        bool has_sps = (nal == 7);
        bool has_pps = (nal == 8);
        bool stap_has_idr = false;
        std::vector<uint8_t> new_sps;
        std::vector<uint8_t> new_pps;

        auto make_param = [&](const uint8_t* nalu, size_t nlen) {
            std::vector<uint8_t> pkt;
            pkt.reserve(12 + nlen);
            pkt.assign(data, data + 12);
            pkt[0] = 0x80;
            pkt[1] = static_cast<uint8_t>(data[1] & 0x7F);
            pkt.insert(pkt.end(), nalu, nalu + nlen);
            return pkt;
        };

        if (nal == 7)
            new_sps = make_param(p, plen);
        else if (nal == 8)
            new_pps = make_param(p, plen);
        else if (nal == 24) {
            size_t off = 1;
            while (off + 2 <= plen) {
                const size_t nlen = (static_cast<size_t>(p[off]) << 8) | p[off + 1];
                off += 2;
                if (nlen == 0 || off + nlen > plen)
                    break;
                const uint8_t stype = p[off] & 0x1F;
                if (stype == 7) {
                    new_sps = make_param(p + off, nlen);
                    has_sps = true;
                } else if (stype == 8) {
                    new_pps = make_param(p + off, nlen);
                    has_pps = true;
                } else if (stype == 5) {
                    stap_has_idr = true;
                }
                off += nlen;
            }
        }

        const bool idr_start = (nal == 5) || stap_has_idr || (fu_start && fu_type == 5);
        const bool param_only =
            (nal == 7 || nal == 8) || (nal == 24 && (has_sps || has_pps) && !stap_has_idr);
        const uint32_t ts = (static_cast<uint32_t>(data[4]) << 24) |
                            (static_cast<uint32_t>(data[5]) << 16) |
                            (static_cast<uint32_t>(data[6]) << 8) | data[7];

        std::vector<std::shared_ptr<LiveGopSink>> sinks;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (!new_sps.empty())
                sps_pkt_ = std::move(new_sps);
            if (!new_pps.empty())
                pps_pkt_ = std::move(new_pps);
            if (in_idr_ && ts != idr_ts_)
                in_idr_ = false;

            if (idr_start && !in_idr_) {
                gop_pkts_.clear();
                gop_bytes_ = 0;
                has_gop_ = false;
                if (!sps_pkt_.empty() && !pps_pkt_.empty()) {
                    std::memcpy(sps_pkt_.data() + 4, data + 4, 4);
                    std::memcpy(pps_pkt_.data() + 4, data + 4, 4);
                    if (!has_sps) {
                        gop_bytes_ += sps_pkt_.size();
                        gop_pkts_.push_back(sps_pkt_);
                    }
                    if (!has_pps) {
                        gop_bytes_ += pps_pkt_.size();
                        gop_pkts_.push_back(pps_pkt_);
                    }
                    gop_bytes_ += len;
                    gop_pkts_.emplace_back(data, data + len);
                    has_gop_ = true;
                    in_idr_ = true;
                    idr_ts_ = ts;
                }
            } else if (has_gop_ && !param_only) {
                if (gop_bytes_ + len <= kMaxGopBytes && gop_pkts_.size() < kMaxGopPackets) {
                    gop_bytes_ += len;
                    gop_pkts_.emplace_back(data, data + len);
                } else {
                    gop_pkts_.clear();
                    gop_bytes_ = 0;
                    has_gop_ = false;
                    in_idr_ = false;
                }
            }

            sinks.reserve(subscribers_.size());
            for (const auto& entry : subscribers_)
                sinks.push_back(entry.sink);
        }

        for (const auto& sink : sinks)
            sink->on_video_rtp(data, len);
    }

    void on_opus_rtp(const uint8_t* data, size_t len) {
        if (!data || len <= 12 || (data[0] >> 6) != 2)
            return;
        std::vector<std::shared_ptr<LiveGopSink>> sinks;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (opus_ring_.size() >= kMaxOpusRing)
                opus_ring_.pop_front();
            opus_ring_.emplace_back(data, data + len);
            last_opus_ms_ = steady_now_ms();
            sinks.reserve(subscribers_.size());
            for (const auto& entry : subscribers_)
                sinks.push_back(entry.sink);
        }
        for (const auto& sink : sinks)
            sink->on_opus_rtp(data, len);
    }

    void on_aac_rtp(const uint8_t* data, size_t len) {
        if (!data || len <= 12 || (data[0] >> 6) != 2)
            return;
        std::vector<std::shared_ptr<LiveGopSink>> sinks;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (aac_ring_.size() >= kMaxAacRing)
                aac_ring_.pop_front();
            aac_ring_.emplace_back(data, data + len);
            last_aac_ms_ = steady_now_ms();
            sinks.reserve(subscribers_.size());
            for (const auto& entry : subscribers_)
                sinks.push_back(entry.sink);
        }
        for (const auto& sink : sinks)
            sink->on_aac_rtp(data, len);
    }

    void clear() {
        std::vector<std::shared_ptr<LiveGopSink>> sinks;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            sps_pkt_.clear();
            pps_pkt_.clear();
            gop_pkts_.clear();
            gop_bytes_ = 0;
            has_gop_ = false;
            in_idr_ = false;
            opus_ring_.clear();
            last_opus_ms_ = 0;
            aac_ring_.clear();
            last_aac_ms_ = 0;
            sinks.reserve(subscribers_.size());
            for (const auto& entry : subscribers_)
                sinks.push_back(entry.sink);
        }
        for (const auto& sink : sinks)
            sink->on_discontinuity();
    }

    bool is_homekit_ready(bool require_opus = true) const {
        std::lock_guard<std::mutex> lock(mutex_);
        if (!has_gop_ || gop_pkts_.empty())
            return false;
        if (!require_opus)
            return true;
        if (opus_ring_.empty())
            return false;
        return (steady_now_ms() - last_opus_ms_) < kOpusStaleMs;
    }

    bool is_mpegts_ready() const {
        std::lock_guard<std::mutex> lock(mutex_);
        return has_gop_ && !gop_pkts_.empty();
    }

    LiveGopSnapshot subscribe(std::shared_ptr<LiveGopSink> sink) {
        std::lock_guard<std::mutex> lock(mutex_);
        LiveGopSnapshot snap;
        snap.id = ++next_id_;
        if (has_gop_)
            snap.gop_video = gop_pkts_;
        snap.recent_audio.assign(opus_ring_.begin(), opus_ring_.end());
        snap.recent_aac.assign(aac_ring_.begin(), aac_ring_.end());
        snap.aac_fresh = !aac_ring_.empty() && (steady_now_ms() - last_aac_ms_) < kAacStaleMs;
        subscribers_.push_back({snap.id, std::move(sink)});
        return snap;
    }

    void unsubscribe(uint64_t id) {
        std::lock_guard<std::mutex> lock(mutex_);
        subscribers_.erase(
            std::remove_if(subscribers_.begin(), subscribers_.end(),
                           [id](const SubscriberEntry& e) { return e.id == id; }),
            subscribers_.end());
    }

    void run_opus_ingest(int socket_fd, std::atomic<bool>& running) {
        std::array<uint8_t, 2048> packet{};
        RtpIngress ingress(socket_fd, false);
        while (running.load(std::memory_order_relaxed)) {
            const ssize_t len = ingress.receive(socket_fd, packet.data(), packet.size());
            if (len <= 0) {
                if (running.load(std::memory_order_relaxed))
                    usleep(1000);
                continue;
            }
            on_opus_rtp(packet.data(), static_cast<size_t>(len));
        }
    }

private:
    struct SubscriberEntry {
        uint64_t id = 0;
        std::shared_ptr<LiveGopSink> sink;
    };

    static int64_t steady_now_ms() {
        return std::chrono::duration_cast<std::chrono::milliseconds>(
                   std::chrono::steady_clock::now().time_since_epoch())
            .count();
    }

    mutable std::mutex mutex_;
    std::vector<uint8_t> sps_pkt_;
    std::vector<uint8_t> pps_pkt_;
    std::vector<std::vector<uint8_t>> gop_pkts_;
    size_t gop_bytes_ = 0;
    bool has_gop_ = false;
    bool in_idr_ = false;
    uint32_t idr_ts_ = 0;
    std::deque<std::vector<uint8_t>> opus_ring_;
    int64_t last_opus_ms_ = 0;
    std::deque<std::vector<uint8_t>> aac_ring_;
    int64_t last_aac_ms_ = 0;
    uint64_t next_id_ = 0;
    std::vector<SubscriberEntry> subscribers_;
};

}  // namespace haus
