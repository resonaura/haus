/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#pragma once

#include <arpa/inet.h>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <deque>
#include <memory>
#include <mutex>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <string>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <vector>
#include "homekit/cache.hpp"
#include "mpegts/muxer.hpp"

namespace haus {

/**
 * Direct C++ ISO 13818-1 MPEG-TS live streamer attached to a relay's LiveGopCache.
 * Eliminates per-viewer FFmpeg remux + RTSP probing + wait_idr stalls by flushing
 * the complete active GOP (IDR..P_now) + aligned ADTS audio immediately on TCP accept.
 */
class MpegTsStream {
public:
    MpegTsStream() = default;
    ~MpegTsStream() { stop(); }

    MpegTsStream(const MpegTsStream&) = delete;
    MpegTsStream& operator=(const MpegTsStream&) = delete;

    bool start(LiveGopCache& cache, const std::string& stream_id, const std::string& did) {
        stop();
        if (stream_id.empty() || did.empty() || !cache.is_mpegts_ready())
            return false;

        const int lfd = ::socket(AF_INET, SOCK_STREAM, 0);
        if (lfd < 0)
            return false;
        const int one = 1;
        ::setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));

        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        addr.sin_port = 0;
        if (::bind(lfd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 ||
            ::listen(lfd, 1) != 0) {
            ::close(lfd);
            return false;
        }
        socklen_t alen = sizeof(addr);
        if (::getsockname(lfd, reinterpret_cast<sockaddr*>(&addr), &alen) != 0) {
            ::close(lfd);
            return false;
        }

        cache_ = &cache;
        stream_id_ = stream_id;
        did_ = did;
        listen_fd_.store(lfd, std::memory_order_release);
        port_ = ntohs(addr.sin_port);
        running_.store(true, std::memory_order_release);
        worker_ = std::thread([this]() { run_loop(); });
        return true;
    }

    void stop() {
        running_.store(false, std::memory_order_release);
        close_fd(listen_fd_);
        close_fd(client_fd_);
        {
            std::lock_guard<std::mutex> lock(queue_mutex_);
            queue_cv_.notify_all();
        }
        if (worker_.joinable())
            worker_.join();
        detach_subscription();
        {
            std::lock_guard<std::mutex> lock(queue_mutex_);
            queue_.clear();
            queue_overflow_ = false;
        }
        cache_ = nullptr;
        port_ = 0;
    }

    int port() const { return port_; }
    const std::string& did() const { return did_; }
    const std::string& stream_id() const { return stream_id_; }

private:
    enum class EventKind : uint8_t { Video, Aac, Discontinuity };
    struct QueueItem {
        EventKind kind = EventKind::Video;
        std::vector<uint8_t> data;
    };

    class Sink final : public LiveGopSink {
    public:
        explicit Sink(MpegTsStream& owner) : owner_(owner) {}
        void on_video_rtp(const uint8_t* data, size_t len) override {
            owner_.enqueue(EventKind::Video, data, len);
        }
        void on_opus_rtp(const uint8_t*, size_t) override {}
        void on_aac_rtp(const uint8_t* data, size_t len) override {
            owner_.enqueue(EventKind::Aac, data, len);
        }
        void on_discontinuity() override { owner_.enqueue(EventKind::Discontinuity, nullptr, 0); }

    private:
        MpegTsStream& owner_;
    };

    static constexpr size_t kMaxQueuePackets = 1024;
    static constexpr uint64_t kBasePts = 9000ULL;
    static constexpr uint64_t kLiveEdgeOffset = 1800ULL;  // +20 ms >= 1/120 s preroll threshold
    static constexpr int kAcceptTimeoutMs = 5000;

    static void close_fd(std::atomic<int>& fd_ref) {
        const int fd = fd_ref.exchange(-1, std::memory_order_acq_rel);
        if (fd >= 0) {
            ::shutdown(fd, SHUT_RDWR);
            ::close(fd);
        }
    }

    static int64_t steady_now_ms() {
        return std::chrono::duration_cast<std::chrono::milliseconds>(
                   std::chrono::steady_clock::now().time_since_epoch())
            .count();
    }

    void detach_subscription() {
        const uint64_t id = sub_id_.exchange(0, std::memory_order_acq_rel);
        if (id != 0 && cache_)
            cache_->unsubscribe(id);
        sink_.reset();
    }

    void enqueue(EventKind kind, const uint8_t* data, size_t len) {
        if (!running_.load(std::memory_order_acquire))
            return;
        std::lock_guard<std::mutex> lock(queue_mutex_);
        if (queue_.size() >= kMaxQueuePackets) {
            queue_overflow_ = true;
            queue_cv_.notify_all();
            return;
        }
        QueueItem item;
        item.kind = kind;
        if (data && len > 0)
            item.data.assign(data, data + len);
        queue_.push_back(std::move(item));
        queue_cv_.notify_one();
    }

    bool send_all(int fd, const uint8_t* data, size_t len) {
        size_t sent = 0;
        while (sent < len && running_.load(std::memory_order_acquire)) {
#ifdef MSG_NOSIGNAL
            const int flags = MSG_NOSIGNAL;
#else
            const int flags = 0;
#endif
            const ssize_t n = ::send(fd, data + sent, len - sent, flags);
            if (n <= 0)
                return false;
            sent += static_cast<size_t>(n);
        }
        return sent == len;
    }

    int accept_once() {
        const int64_t deadline = steady_now_ms() + kAcceptTimeoutMs;
        while (running_.load(std::memory_order_acquire)) {
            const int lfd = listen_fd_.load(std::memory_order_acquire);
            if (lfd < 0)
                return -1;
            pollfd pfd{};
            pfd.fd = lfd;
            pfd.events = POLLIN;
            const int rc = ::poll(&pfd, 1, 50);
            if (rc > 0 && (pfd.revents & POLLIN)) {
                const int cfd = ::accept(lfd, nullptr, nullptr);
                close_fd(listen_fd_);
                if (cfd < 0)
                    return -1;
                const int one = 1;
                ::setsockopt(cfd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
                const int sndbuf = 512 * 1024;
                ::setsockopt(cfd, SOL_SOCKET, SO_SNDBUF, &sndbuf, sizeof(sndbuf));
#ifdef SO_NOSIGPIPE
                ::setsockopt(cfd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#endif
                timeval tv{};
                tv.tv_sec = 5;
                ::setsockopt(cfd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
                client_fd_.store(cfd, std::memory_order_release);
                return cfd;
            }
            if (steady_now_ms() >= deadline)
                break;
        }
        close_fd(listen_fd_);
        return -1;
    }

    void run_loop() {
        const int cfd = accept_once();
        if (cfd < 0 || !cache_) {
            running_.store(false, std::memory_order_release);
            return;
        }

        sink_ = std::make_shared<Sink>(*this);
        LiveGopSnapshot snap = cache_->subscribe(sink_);
        sub_id_.store(snap.id, std::memory_order_release);

        H264AuAssembler assembler;
        MpegTsMuxer muxer;
        std::vector<uint8_t> tx;
        tx.reserve(256 * 1024);

        std::vector<H264AccessUnit> gop_aus;
        for (const auto& pkt : snap.gop_video)
            assembler.push_rtp(pkt.data(), pkt.size(), gop_aus);

        std::vector<AdtsFrame> snap_adts;
        if (snap.aac_fresh) {
            for (const auto& pkt : snap.recent_aac)
                extract_aac_hbr_adts(pkt.data(), pkt.size(), snap_adts);
        }

        bool has_audio = !snap_adts.empty();
        uint8_t pmt_version = 0;
        bool has_video_clock = false;
        bool has_audio_clock = false;
        bool wait_idr = false;
        uint64_t video_out_pts = kBasePts;
        uint32_t last_video_in_ts = 0;
        int64_t last_video_ms = steady_now_ms();
        uint64_t audio_out_pts = kBasePts;
        uint32_t last_audio_in_ts = 0;

        if (!gop_aus.empty()) {
            muxer.write_pat(tx);
            muxer.write_pmt(tx, has_audio, pmt_version);
            const size_t k = gop_aus.size();
            const uint64_t live_pts =
                (k >= 2) ? ((k - 1 < 700) ? (kBasePts + kLiveEdgeOffset)
                                          : (kBasePts + static_cast<uint64_t>(k - 1) + kLiveEdgeOffset))
                         : kBasePts;
            // Emit AU_0 (IDR + PCR) first, then the aligned ADTS frame immediately so
            // demuxers populate both H.264 and AAC codec params without scanning the full GOP.
            const auto& idr_au = gop_aus[0];
            muxer.write_video_au(tx, idr_au.annexb.data(), idr_au.annexb.size(), kBasePts,
                                 idr_au.is_idr, true);
            if (has_audio) {
                const auto& latest_adts = snap_adts.back();
                audio_out_pts = live_pts;
                last_audio_in_ts = latest_adts.rtp_ts_16k;
                has_audio_clock = true;
                muxer.write_audio_adts(tx, latest_adts.bytes.data(), latest_adts.bytes.size(),
                                       audio_out_pts);
            }
            if (k >= 2) {
                for (size_t i = 1; i + 1 < k; ++i) {
                    const uint64_t pts = kBasePts + static_cast<uint64_t>(i);
                    muxer.write_video_au(tx, gop_aus[i].annexb.data(), gop_aus[i].annexb.size(), pts,
                                         false, false);
                }
                const auto& live_au = gop_aus.back();
                muxer.write_video_au(tx, live_au.annexb.data(), live_au.annexb.size(), live_pts,
                                     live_au.is_idr, true);
                video_out_pts = live_pts;
                last_video_in_ts = live_au.rtp_ts;
                has_video_clock = true;
                last_video_ms = steady_now_ms();
            } else {
                video_out_pts = kBasePts;
                last_video_in_ts = idr_au.rtp_ts;
                has_video_clock = true;
                last_video_ms = steady_now_ms();
            }
            if (!send_all(cfd, tx.data(), tx.size())) {
                detach_subscription();
                close_fd(client_fd_);
                return;
            }
        } else {
            wait_idr = true;
        }

        std::vector<H264AccessUnit> live_aus;
        std::vector<AdtsFrame> live_adts;
        while (running_.load(std::memory_order_acquire)) {
            QueueItem item;
            {
                std::unique_lock<std::mutex> lock(queue_mutex_);
                queue_cv_.wait(lock, [this]() {
                    return !running_.load(std::memory_order_acquire) || queue_overflow_ ||
                           !queue_.empty();
                });
                if (!running_.load(std::memory_order_acquire) || queue_overflow_)
                    break;
                item = std::move(queue_.front());
                queue_.pop_front();
            }

            tx.clear();
            if (item.kind == EventKind::Discontinuity) {
                assembler.reset(true);
                wait_idr = true;
                continue;
            }

            if (item.kind == EventKind::Video) {
                live_aus.clear();
                assembler.push_rtp(item.data.data(), item.data.size(), live_aus);
                for (const auto& au : live_aus) {
                    const int64_t now_ms = steady_now_ms();
                    if (wait_idr) {
                        if (!au.is_idr)
                            continue;
                        wait_idr = false;
                        if (has_video_clock) {
                            const int64_t elapsed_ms = std::max<int64_t>(33, now_ms - last_video_ms);
                            const uint64_t step =
                                std::clamp<uint64_t>(static_cast<uint64_t>(elapsed_ms) * 90ULL,
                                                     3000ULL, 900000ULL);
                            video_out_pts += step;
                        } else {
                            video_out_pts = kBasePts;
                            has_video_clock = true;
                        }
                        last_video_in_ts = au.rtp_ts;
                    } else if (!has_video_clock) {
                        video_out_pts = kBasePts;
                        last_video_in_ts = au.rtp_ts;
                        has_video_clock = true;
                    } else {
                        const uint32_t d = au.rtp_ts - last_video_in_ts;
                        uint64_t step = d;
                        if (d == 0 || d > 900000u) {
                            const int64_t elapsed_ms = std::max<int64_t>(10, now_ms - last_video_ms);
                            step = std::clamp<uint64_t>(static_cast<uint64_t>(elapsed_ms) * 90ULL,
                                                        900ULL, 90000ULL);
                        }
                        video_out_pts += step;
                        last_video_in_ts = au.rtp_ts;
                    }
                    last_video_ms = now_ms;
                    if (au.is_idr) {
                        muxer.write_pat(tx);
                        muxer.write_pmt(tx, has_audio, pmt_version);
                    }
                    muxer.write_video_au(tx, au.annexb.data(), au.annexb.size(), video_out_pts,
                                         au.is_idr, true);
                }
            } else if (item.kind == EventKind::Aac && has_video_clock) {
                live_adts.clear();
                extract_aac_hbr_adts(item.data.data(), item.data.size(), live_adts);
                if (!live_adts.empty() && !has_audio) {
                    has_audio = true;
                    pmt_version = static_cast<uint8_t>((pmt_version + 1) & 0x1F);
                    muxer.write_pat(tx);
                    muxer.write_pmt(tx, true, pmt_version);
                }
                for (const auto& adts : live_adts) {
                    if (!has_audio_clock) {
                        audio_out_pts = video_out_pts;
                        last_audio_in_ts = adts.rtp_ts_16k;
                        has_audio_clock = true;
                    } else {
                        const uint32_t d16 = adts.rtp_ts_16k - last_audio_in_ts;
                        if (d16 == 0)
                            continue;
                        const uint64_t step = (d16 <= 160000u)
                                                  ? (static_cast<uint64_t>(d16) * 90ULL) / 16ULL
                                                  : 5760ULL;
                        audio_out_pts += step;
                        last_audio_in_ts = adts.rtp_ts_16k;
                    }
                    muxer.write_audio_adts(tx, adts.bytes.data(), adts.bytes.size(), audio_out_pts);
                }
            }

            if (!tx.empty() && !send_all(cfd, tx.data(), tx.size()))
                break;
        }

        detach_subscription();
        close_fd(client_fd_);
    }

    LiveGopCache* cache_ = nullptr;
    std::string stream_id_;
    std::string did_;
    int port_ = 0;
    std::atomic<int> listen_fd_{-1};
    std::atomic<int> client_fd_{-1};
    std::atomic<bool> running_{false};
    std::atomic<uint64_t> sub_id_{0};
    std::shared_ptr<Sink> sink_;
    std::mutex queue_mutex_;
    std::condition_variable queue_cv_;
    std::deque<QueueItem> queue_;
    bool queue_overflow_ = false;
    std::thread worker_;
};

}  // namespace haus
