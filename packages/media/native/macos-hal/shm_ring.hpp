// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <cstdint>
#include <cstring>
#include <cmath>
#include <new>

#if defined(__unix__) || defined(__APPLE__)
#include <csignal>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace haus::hal {

constexpr uint32_t kShmMagic = 0x48415553u; // "HAUS"
constexpr uint32_t kShmVersion = 3u;
constexpr uint32_t kMaxChannels = 12u; // Up to 7.1.4
constexpr uint32_t kRingCapacityFrames = 16384u; // power of two (~341 ms @ 48 kHz)
constexpr uint32_t kRingFrameMask = kRingCapacityFrames - 1u;
constexpr const char* kDefaultShmName = "/haus-audio-v3"; // <= 30 chars for macOS PSHMNAMLEN
// Optional ABI-v3 metadata: bit 31 marks a reported driver version (major:7/minor:8/patch:16).
// Older producers leave abi_flags=0; older consumers ignore the field.
constexpr uint32_t kDriverVersionFlag = 0x80000000u;
constexpr uint32_t kDriverVersion = kDriverVersionFlag | (1u << 24) | 2u; // 1.0.2

struct alignas(64) SharedAudioRing {
    uint32_t magic{kShmMagic};
    uint32_t version{kShmVersion};
    uint32_t struct_size{static_cast<uint32_t>(sizeof(SharedAudioRing))};
    uint32_t abi_flags{0u};
    std::atomic<uint64_t> epoch{1u};
    std::atomic<uint32_t> sample_rate{48000u};
    std::atomic<uint32_t> channels{2u};
    std::atomic<bool> io_running{false};
    std::atomic<bool> selected_as_default{false};
    std::atomic<bool> consumer_connected{false};
    std::atomic<uint32_t> producer_pid{0u};
    std::atomic<uint32_t> producer_uid{0u};
    std::atomic<uint32_t> consumer_pid{0u};
    std::atomic<uint32_t> consumer_uid{0u};
    std::atomic<float> volume_scalar{1.0f};
    std::atomic<bool> muted{false};
    // Lives inside the 7-byte alignment pad before alignas(64) write_frame so sizeof(SharedAudioRing) stays ABI-identical.
    std::atomic<uint32_t> reported_route_latency_frames{64u};
    alignas(64) std::atomic<uint64_t> write_frame{0u};
    alignas(64) std::atomic<uint64_t> read_frame{0u};
    std::atomic<uint64_t> last_host_time{0u};
    std::atomic<uint64_t> underruns{0u};
    std::atomic<uint64_t> overruns{0u};
    float samples[kRingCapacityFrames * kMaxChannels]{};

    void initialize_header() noexcept {
        magic = kShmMagic;
        version = kShmVersion;
        struct_size = static_cast<uint32_t>(sizeof(SharedAudioRing));
        abi_flags = 0u;
        epoch.fetch_add(1u, std::memory_order_acq_rel);
        sample_rate.store(48000u, std::memory_order_relaxed);
        channels.store(2u, std::memory_order_relaxed);
        io_running.store(false, std::memory_order_relaxed);
        selected_as_default.store(false, std::memory_order_relaxed);
        consumer_connected.store(false, std::memory_order_relaxed);
        producer_pid.store(0u, std::memory_order_relaxed);
        producer_uid.store(0u, std::memory_order_relaxed);
        consumer_pid.store(0u, std::memory_order_relaxed);
        consumer_uid.store(0u, std::memory_order_relaxed);
        volume_scalar.store(1.0f, std::memory_order_relaxed);
        muted.store(false, std::memory_order_relaxed);
        reported_route_latency_frames.store(64u, std::memory_order_relaxed);
        write_frame.store(0u, std::memory_order_relaxed);
        read_frame.store(0u, std::memory_order_relaxed);
        last_host_time.store(0u, std::memory_order_relaxed);
        underruns.store(0u, std::memory_order_relaxed);
        overruns.store(0u, std::memory_order_relaxed);
    }

    bool valid_abi() const noexcept {
        return magic == kShmMagic && version == kShmVersion &&
               struct_size == static_cast<uint32_t>(sizeof(SharedAudioRing));
    }

    uint32_t get_reported_latency_frames() const noexcept {
        const uint32_t v = reported_route_latency_frames.load(std::memory_order_acquire);
        return v == 0u ? 64u : std::clamp(v, 64u, 192000u);
    }

    void set_reported_latency_frames(uint32_t frames) noexcept {
        reported_route_latency_frames.store(std::clamp(frames, 64u, 192000u), std::memory_order_release);
    }

    void reset() noexcept {
        write_frame.store(0u, std::memory_order_relaxed);
        read_frame.store(0u, std::memory_order_relaxed);
        epoch.fetch_add(1u, std::memory_order_release);
    }

    // Atomic single-authoritative-consumer claim with stale-PID crash recovery.
    bool try_claim_consumer(uint32_t pid, uint32_t uid) noexcept {
        uint32_t expected = 0u;
        if (consumer_pid.compare_exchange_strong(expected, pid, std::memory_order_acq_rel)) {
            consumer_uid.store(uid, std::memory_order_relaxed);
            consumer_connected.store(true, std::memory_order_release);
            return true;
        }
        if (expected == pid) {
            consumer_connected.store(true, std::memory_order_release);
            return true;
        }
#if defined(__unix__) || defined(__APPLE__)
        // Recover cleanly if the previous consumer crashed without releasing its slot.
        if (expected > 0u && ::kill(static_cast<pid_t>(expected), 0) != 0 && errno == ESRCH) {
            if (consumer_pid.compare_exchange_strong(expected, pid, std::memory_order_acq_rel)) {
                consumer_uid.store(uid, std::memory_order_relaxed);
                consumer_connected.store(true, std::memory_order_release);
                return true;
            }
        }
#endif
        return false;
    }

    void release_consumer(uint32_t pid) noexcept {
        uint32_t expected = pid;
        if (consumer_pid.compare_exchange_strong(expected, 0u, std::memory_order_acq_rel)) {
            consumer_uid.store(0u, std::memory_order_relaxed);
            consumer_connected.store(false, std::memory_order_release);
        }
    }

    // Real-time-safe lock-free write from CoreAudio DoIOOperation (single producer).
    uint32_t write_interleaved(const float* src, uint32_t frames, uint32_t ch) noexcept {
        if (!src || ch == 0u || ch > kMaxChannels) return 0u;
        const uint64_t w = write_frame.load(std::memory_order_relaxed);
        const uint64_t r = read_frame.load(std::memory_order_acquire);
        const uint64_t used = w - r;
        const uint64_t avail = used < kRingCapacityFrames ? (kRingCapacityFrames - used) : 0u;
        const uint32_t to_write = static_cast<uint32_t>(std::min<uint64_t>(frames, avail));
        if (to_write < frames) {
            overruns.fetch_add(1u, std::memory_order_relaxed);
        }

        const float scalar = volume_scalar.load(std::memory_order_relaxed);
        const float vol = muted.load(std::memory_order_relaxed) || !std::isfinite(scalar)
                              ? 0.0f : std::clamp(scalar, 0.0f, 1.0f);

        for (uint32_t f = 0u; f < to_write; ++f) {
            const uint32_t slot = static_cast<uint32_t>((w + f) & kRingFrameMask) * kMaxChannels;
            const uint32_t in_base = f * ch;
            for (uint32_t c = 0u; c < ch; ++c) {
                const float sample = src[in_base + c];
                std::atomic_ref<float>(samples[slot + c]).store(
                    std::isfinite(sample) ? std::clamp(sample * vol, -1.0f, 1.0f) : 0.0f,
                    std::memory_order_relaxed);
            }
        }

        write_frame.store(w + to_write, std::memory_order_release);
        return to_write;
    }

    // Lock-free read from single authoritative consumer process.
    uint32_t read_interleaved(float* dst, uint32_t frames, uint32_t ch) noexcept {
        if (!dst || ch == 0u || ch > kMaxChannels) return 0u;
        const uint64_t r = read_frame.load(std::memory_order_relaxed);
        const uint64_t w = write_frame.load(std::memory_order_acquire);
        const uint64_t avail = w >= r && w - r <= kRingCapacityFrames ? (w - r) : 0u;
        const uint32_t to_read = static_cast<uint32_t>(std::min<uint64_t>(frames, avail));
        if (to_read < frames) {
            underruns.fetch_add(1u, std::memory_order_relaxed);
        }

        for (uint32_t f = 0u; f < to_read; ++f) {
            const uint32_t slot = static_cast<uint32_t>((r + f) & kRingFrameMask) * kMaxChannels;
            const uint32_t out_base = f * ch;
            for (uint32_t c = 0u; c < ch; ++c) {
                dst[out_base + c] = std::atomic_ref<float>(samples[slot + c]).load(std::memory_order_relaxed);
            }
        }
        if (to_read < frames) {
            std::fill_n(dst + to_read * ch, (frames - to_read) * ch, 0.0f);
        }

        read_frame.store(r + to_read, std::memory_order_release);
        return to_read;
    }
};

#if defined(__unix__) || defined(__APPLE__)
class ShmRingMapping {
  public:
    ShmRingMapping() = default;
    ~ShmRingMapping() { close(); }

    ShmRingMapping(const ShmRingMapping&) = delete;
    ShmRingMapping& operator=(const ShmRingMapping&) = delete;

    // Hardened open: rejects symlinks (O_NOFOLLOW), non-regular files, hard-link precreation,
    // world-readable/world-writable modes (0007), and foreign untrusted owners.
    bool open(const char* name_or_path, bool create_if_missing) noexcept {
        close();
        if (!name_or_path || !name_or_path[0]) {
            name_or_path = kDefaultShmName;
        }
        const size_t len = std::strlen(name_or_path);
        const bool is_posix_shm =
            (name_or_path[0] == '/' && std::strchr(name_or_path + 1, '/') == nullptr);

        int fd = -1;
        bool created = false;
        const uid_t my_uid = ::geteuid();
        // New mappings are private to their service/user. Cross-user delivery needs an authorized broker.
        const mode_t mode = 0600;

        if (is_posix_shm) {
            if (len > 30u) return false;
            if (create_if_missing) {
                fd = ::shm_open(name_or_path, O_CREAT | O_EXCL | O_RDWR, mode);
                if (fd >= 0) {
                    created = true;
                } else if (errno == EEXIST) {
                    fd = ::shm_open(name_or_path, O_RDWR, mode);
                }
            } else {
                fd = ::shm_open(name_or_path, O_RDWR, mode);
            }
            if (fd < 0) return false;
            struct stat st{};
            if (::fstat(fd, &st) != 0) {
                ::close(fd);
                return false;
            }
            if ((st.st_mode & 0007u) != 0u ||
                (st.st_uid != my_uid && st.st_uid != 0u && st.st_uid != 202u)) {
                ::close(fd);
                return false;
            }
            if (static_cast<size_t>(st.st_size) < sizeof(SharedAudioRing)) {
                if (!created || ::ftruncate(fd, static_cast<off_t>(sizeof(SharedAudioRing))) != 0) {
                    ::close(fd);
                    return false;
                }
                created = true;
            }
        } else {
            const int base_flags = O_RDWR | O_NOFOLLOW | O_CLOEXEC;
            if (create_if_missing) {
                fd = ::open(name_or_path, base_flags | O_CREAT | O_EXCL, mode);
                if (fd >= 0) {
                    created = true;
                } else if (errno == EEXIST) {
                    fd = ::open(name_or_path, base_flags, mode);
                }
            } else {
                fd = ::open(name_or_path, base_flags, mode);
            }
            if (fd < 0) return false;
            struct stat st{};
            if (::fstat(fd, &st) != 0) {
                ::close(fd);
                return false;
            }
            // Reject symlinks, FIFOs, devices, hard-linked precreated files, and world-accessible modes.
            if (!S_ISREG(st.st_mode) || st.st_nlink > 1 || (st.st_mode & 0007u) != 0u) {
                ::close(fd);
                return false;
            }
            // Allow current user, root (0), or macOS _coreaudiod (uid 202).
            if (st.st_uid != my_uid && st.st_uid != 0u && st.st_uid != 202u) {
                ::close(fd);
                return false;
            }
            if (static_cast<size_t>(st.st_size) < sizeof(SharedAudioRing)) {
                if (!created || ::ftruncate(fd, static_cast<off_t>(sizeof(SharedAudioRing))) != 0) {
                    ::close(fd);
                    return false;
                }
                created = true;
            }
        }

        void* addr = ::mmap(
            nullptr,
            sizeof(SharedAudioRing),
            PROT_READ | PROT_WRITE,
            MAP_SHARED,
            fd,
            0
        );
        if (addr == MAP_FAILED) {
            ::close(fd);
            return false;
        }

        auto* r = static_cast<SharedAudioRing*>(addr);
        if (created) {
            new (r) SharedAudioRing{};
        } else if (!r->valid_abi()) {
            // Never overwrite a live/older producer's header while trying to attach.
            ::munmap(addr, sizeof(SharedAudioRing));
            ::close(fd);
            return false;
        }
        fd_ = fd;
        ring_ = r;
        return true;
    }

    void close() noexcept {
        if (ring_) {
            ::munmap(ring_, sizeof(SharedAudioRing));
            ring_ = nullptr;
        }
        if (fd_ >= 0) {
            ::close(fd_);
            fd_ = -1;
        }
    }

    SharedAudioRing* ring() const noexcept { return ring_; }

  private:
    int fd_{-1};
    SharedAudioRing* ring_{nullptr};
};
#endif

} // namespace haus::hal
