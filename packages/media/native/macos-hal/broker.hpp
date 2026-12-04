// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once
#ifdef __APPLE__
#include "shm_ring.hpp"
#include "../ipc/protocol.hpp"
#include <SystemConfiguration/SystemConfiguration.h>
#include <sys/un.h>
#include <poll.h>
#include <array>
#include <bit>
#include <chrono>
#include <functional>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>

namespace haus::hal {
inline uid_t console_user() {
    uid_t uid = static_cast<uid_t>(-1);
    CFStringRef name = SCDynamicStoreCopyConsoleUser(nullptr, &uid, nullptr);
    if (!name) return static_cast<uid_t>(-1);
    const bool login = CFEqual(name, CFSTR("loginwindow"));
    CFRelease(name);
    return login || uid == 0 ? static_cast<uid_t>(-1) : uid;
}

/** Control-thread bridge only: no socket work or allocation in WriteMix. SHM stays 0600. */
class PcmBroker {
    std::atomic<bool> stopping_{false}, busy_{false};
    std::atomic<int> client_{-1};
    std::mutex client_mutex_;
    int listener_{-1};
    std::string path_;
    std::thread listener_thread_, stream_thread_;
    std::function<uid_t()> console_;

    static bool event(int fd, const std::string& json) {
        return ipc::record(fd, ipc::status, json.data(), static_cast<uint32_t>(json.size()));
    }
    static void unavailable(int fd, const char* reason) {
        event(fd, std::string("{\"type\":\"unavailable\",\"reason\":\"") + reason + "\"}");
    }
    bool authorized(int fd, uid_t& uid, pid_t& pid) const {
        gid_t gid{};
        socklen_t size = sizeof(pid);
        return ::getpeereid(fd, &uid, &gid) == 0 &&
            ::getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) == 0 &&
            size == sizeof(pid) && pid > 0 && uid == console_();
    }
    void stream(int fd, SharedAudioRing& ring) {
        uid_t uid{};
        pid_t pid{};
        if (!authorized(fd, uid, pid)) { unavailable(fd, "driver_peer_not_authorized"); return; }
        ipc::Request request;
        if (!ipc::receive(fd, &request, sizeof(request)) || request.magic_value != ipc::magic ||
            request.version_value != ipc::version) return;
        const auto rate = ring.sample_rate.load();
        const auto channels = ring.channels.load();
        auto epoch = ring.epoch.load();
        if (!ring.valid_abi() || request.rate != rate || request.channels != channels ||
            channels == 0 || channels > kMaxChannels) {
            unavailable(fd, "driver_format_mismatch"); return;
        }
        if (!ring.try_claim_consumer(static_cast<uint32_t>(pid), uid)) {
            unavailable(fd, "consumer_already_active"); return;
        }
        struct Lease {
            SharedAudioRing& ring; uint32_t pid;
            ~Lease() { ring.release_consumer(pid); }
        } lease{ring, static_cast<uint32_t>(pid)};
        const auto write = ring.write_frame.load();
        const auto read = ring.read_frame.load();
        const auto stale = write >= read ? write - read : 0;
        ring.read_frame.store(write, std::memory_order_release);
        uint64_t total = 0, max_backlog = 0;
        auto report = [&](const char* type) {
            const auto w = ring.write_frame.load(), r = ring.read_frame.load();
            const auto v = std::atomic_ref<uint32_t>(ring.abi_flags).load();
            std::ostringstream json;
            json << "{\"type\":\"" << type << "\",\"reason\":\"shm_capture\",\"backend\":\"driver-ipc\","
                "\"channel\":\"console-broker\",\"sampleFormat\":\"float32le\",\"sampleRate\":" << rate
                << ",\"channels\":" << channels << ",\"driverUid\":\"com.haus.audio.device.default\","
                "\"selectedDriverUid\":\"com.haus.audio.device.default\",\"driverVersion\":\""
                << ((v >> 24) & 0x7f) << '.' << ((v >> 16) & 0xff) << '.' << (v & 0xffff)
                << "\",\"ipcAbiVersion\":" << ring.version << ",\"epoch\":" << epoch
                << ",\"readFrame\":" << r << ",\"writeFrame\":" << w
                << ",\"ringOccupancyFrames\":" << (w >= r ? w-r : 0)
                << ",\"maxRingOccupancyFrames\":" << max_backlog << ",\"staleFrames\":" << stale
                << ",\"producerRunning\":" << (ring.io_running.load() ? "true" : "false")
                << ",\"consumerConnected\":true,\"overruns\":" << ring.overruns.load()
                << ",\"underruns\":" << ring.underruns.load()
                << ",\"lastHostTime\":" << ring.last_host_time.load() << '}';
            return event(fd, json.str());
        };
        if (!report("ready")) return;
        auto next_report = std::chrono::steady_clock::now() + std::chrono::seconds(1);
        std::array<float, 256 * kMaxChannels> samples{};
        std::array<uint8_t, 12 + sizeof(samples)> packet{};
        while (!stopping_.load()) {
            // Recheck before each packet, including after backpressure. No irrevocable FD export.
            if (uid != console_()) { unavailable(fd, "driver_console_changed"); break; }
            if (ring.sample_rate.load() != rate ||
                ring.channels.load() != channels || ring.consumer_pid.load() != static_cast<uint32_t>(pid)) {
                unavailable(fd, "driver_state_changed"); break;
            }
            // StartIO resets this same producer's cursors; retain the output PTS timeline.
            epoch = ring.epoch.load(std::memory_order_acquire);
            pollfd peer{fd, POLLIN, 0};
            if (::poll(&peer, 1, 0) > 0) break; // EOF or unrequested client bytes.
            const auto w = ring.write_frame.load(), r = ring.read_frame.load();
            const auto available = w >= r ? w-r : 0;
            max_backlog = std::max(max_backlog, available);
            if (std::chrono::steady_clock::now() >= next_report) {
                if (!report("capture_telemetry")) break;
                next_report = std::chrono::steady_clock::now() + std::chrono::seconds(1);
            }
            if (!available) { std::this_thread::sleep_for(std::chrono::milliseconds(2)); continue; }
            auto frames = static_cast<uint32_t>(std::min<uint64_t>(available, 256));
            if (request.max_frames) frames = static_cast<uint32_t>(std::min<uint64_t>(frames, request.max_frames-total));
            frames = ring.read_interleaved(samples.data(), frames, channels);
            if (ring.epoch.load() != epoch) {
                ring.read_frame.store(0, std::memory_order_release);
                continue;
            }
            const uint32_t payload = 8 + frames * channels * sizeof(float);
            const double pts = static_cast<double>(total) / rate;
            std::memcpy(packet.data(), &payload, 4);
            std::memcpy(packet.data()+4, &pts, 8);
            std::memcpy(packet.data()+12, samples.data(), frames * channels * sizeof(float));
            if (uid != console_() || !ipc::record(fd, ipc::pcm, packet.data(), payload+4)) break;
            total += frames;
            if (request.max_frames && total >= request.max_frames) break;
        }
        event(fd, "{\"type\":\"capture_stopped\",\"frames\":" + std::to_string(total) + "}");
    }
public:
    ~PcmBroker() { stop(); }
    bool start(SharedAudioRing& ring, std::string path, std::function<uid_t()> console = console_user) {
        stop();
        if (path.empty() || path.size() >= sizeof(sockaddr_un::sun_path)) return false;
        console_ = std::move(console);
        path_ = std::move(path);
        struct stat existing{};
        if (::lstat(path_.c_str(), &existing) == 0) {
            if (!S_ISSOCK(existing.st_mode) || existing.st_uid != ::geteuid()) return false;
            // A fixed per-daemon pathname is an ownership lock. Never steal a live endpoint.
            const int probe = ::socket(AF_UNIX, SOCK_STREAM, 0);
            sockaddr_un address{}; address.sun_family = AF_UNIX;
            std::strcpy(address.sun_path, path_.c_str());
            const int connected = ipc::connect(probe, reinterpret_cast<sockaddr*>(&address), sizeof(address));
            const int connect_error = errno;
            ::close(probe);
            if (connected == 0 || connect_error != ECONNREFUSED) return false;
            if (::unlink(path_.c_str()) != 0) return false;
        } else if (errno != ENOENT) return false;
        listener_ = ::socket(AF_UNIX, SOCK_STREAM, 0);
        if (listener_ < 0) return false;
        if (::fcntl(listener_, F_SETFD, FD_CLOEXEC) != 0) { ::close(listener_); listener_ = -1; return false; }
        sockaddr_un address{}; address.sun_family = AF_UNIX;
        std::strcpy(address.sun_path, path_.c_str());
        if (::bind(listener_, reinterpret_cast<sockaddr*>(&address), sizeof(address)) != 0) {
            ::close(listener_); listener_ = -1; return false;
        }
        // Connection permission is not capture permission: kernel peer identity gates every stream.
        if (::chmod(path_.c_str(), 0666) != 0 || ::listen(listener_, 8) != 0) { stop(); return false; }
        stopping_.store(false);
        listener_thread_ = std::thread([this, &ring] {
            while (!stopping_.load()) {
                pollfd waiting{listener_, POLLIN, 0};
                if (::poll(&waiting, 1, 100) <= 0) continue;
                const int fd = ::accept(listener_, nullptr, nullptr);
                if (fd < 0) continue;
                if (::fcntl(fd, F_SETFD, FD_CLOEXEC) != 0) { ::close(fd); continue; }
                const int yes = 1;
                ::setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, sizeof(yes));
                const timeval timeout{0, 250000};
                ::setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
                ::setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
                const int capacity = 16384;
                ::setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &capacity, sizeof(capacity));
                if (busy_.exchange(true)) { unavailable(fd, "consumer_already_active"); ::close(fd); continue; }
                if (stream_thread_.joinable()) stream_thread_.join();
                client_.store(fd);
                try {
                    stream_thread_ = std::thread([this, fd, &ring] {
                        try { stream(fd, ring); }
                        catch (...) { unavailable(fd, "driver_broker_capture_failed"); }
                        {
                            std::lock_guard guard(client_mutex_);
                            client_.store(-1);
                            ::close(fd);
                        }
                        busy_.store(false);
                    });
                } catch (...) {
                    unavailable(fd, "driver_broker_worker_failed");
                    client_.store(-1); ::close(fd); busy_.store(false);
                }
            }
        });
        return true;
    }
    void stop() {
        stopping_.store(true);
        if (listener_thread_.joinable()) listener_thread_.join();
        {
            std::lock_guard guard(client_mutex_);
            if (const int fd = client_.load(); fd >= 0) ::shutdown(fd, SHUT_RDWR);
        }
        if (stream_thread_.joinable()) stream_thread_.join();
        if (listener_ >= 0) { ::close(listener_); listener_ = -1; ::unlink(path_.c_str()); }
        busy_.store(false);
    }
};
} // namespace haus::hal
#endif
