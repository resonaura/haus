/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#pragma once

#include <string>
#include <memory>
#include <mutex>
#include <unordered_map>
#include <atomic>
#include "session.hpp"
#include "homekit/stream.hpp"
#include "mpegts/stream.hpp"
#include "webrtc/browser_peer.hpp"

namespace haus {

class IpcServer {
public:
    IpcServer();
    ~IpcServer();

    void run_stdio();
    void send_event(const std::string& json_str);

private:
    void handle_command(const std::string& line);

    std::atomic<bool> running_{false};
    std::mutex cout_mutex_;
    std::mutex sessions_mutex_;
    std::unordered_map<std::string, std::unique_ptr<StreamSession>> sessions_;
    std::unordered_map<std::string, std::unique_ptr<BrowserPeer>> viewers_;
    std::unordered_map<std::string, std::unique_ptr<HomeKitStream>> homekit_streams_;
    std::unordered_map<std::string, std::unique_ptr<MpegTsStream>> mpegts_streams_;
    std::unordered_map<std::string, std::shared_ptr<RTSPServer>> relays_;
};

}  // namespace haus
