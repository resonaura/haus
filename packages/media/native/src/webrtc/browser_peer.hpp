/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#pragma once

#include <atomic>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#include <rtc/rtc.hpp>
#include "rtsp/server.hpp"
#include "webrtc/direct.hpp"

namespace haus {

class BrowserPeer {
public:
    using EventCallback = std::function<void(const std::string&)>;

    BrowserPeer(std::string viewer_id, std::string did, EventCallback event_cb,
                std::vector<rtc::IceServer> ice_servers = {});
    ~BrowserPeer();

    bool start(const std::string& remote_offer, std::shared_ptr<RTSPServer> relay = nullptr);
    void add_candidate(const std::string& candidate, const std::string& mid);
    void stop();
    int rtp_port() const { return rtp_port_; }
    int audio_rtp_port() const { return audio_rtp_port_; }
    bool direct_media() const { return direct_media_; }

private:
    void receive_loop(int socket_fd, bool is_video);

    std::string viewer_id_;
    std::string did_;
    EventCallback event_cb_;
    std::vector<rtc::IceServer> ice_servers_;
    std::shared_ptr<rtc::PeerConnection> pc_;
    std::shared_ptr<rtc::Track> video_track_;
    std::shared_ptr<rtc::Track> audio_track_;
    std::shared_ptr<rtc::RtpPacketizationConfig> video_rtp_config_;
    std::shared_ptr<rtc::RtpPacketizationConfig> audio_rtp_config_;
    std::shared_ptr<rtc::RtcpSrReporter> video_reporter_;
    std::shared_ptr<rtc::RtcpSrReporter> audio_reporter_;
    std::shared_ptr<DirectWebRtcFeed> direct_feed_;
    bool direct_media_ = false;
    std::atomic<bool> running_{false};
    std::atomic<bool> answer_sent_{false};
    std::thread receiver_thread_;
    std::thread audio_receiver_thread_;
    std::thread answer_timer_thread_;
    std::mutex mutex_;
    std::mutex cand_mutex_;
    std::vector<std::string> local_candidates_;
    int socket_fd_ = -1;
    int audio_socket_fd_ = -1;
    int rtp_port_ = 0;
    int audio_rtp_port_ = 0;
    uint32_t ssrc_ = 0;
    uint32_t audio_ssrc_ = 0;
    uint8_t video_pt_ = 102;
    uint8_t audio_pt_ = 111;
};

}  // namespace haus
