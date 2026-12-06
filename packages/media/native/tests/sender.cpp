// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#ifdef NDEBUG
#undef NDEBUG
#endif
#include "rtsp/sender.hpp"
#include <array>
#include <cassert>
#include <future>

using namespace std::chrono_literals;

static std::array<int, 2> sockets() {
    std::array<int, 2> result{};
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, result.data()) == 0);
    int capacity = 1024;
    assert(setsockopt(result[0], SOL_SOCKET, SO_SNDBUF, &capacity, sizeof(capacity)) == 0);
    return result;
}

int main() {
    auto slow = sockets(), fast = sockets();
    const std::vector<uint8_t> pixels(60000, 0x53);
    const std::string response = "RTSP/1.0 200 OK\r\nCSeq: 7\r\n\r\n";
    {
        haus::RtspSender blocked(slow[0], 128 * 1024), healthy(fast[0]);
        assert(blocked.packet(0, pixels.data(), pixels.size()));
        std::this_thread::sleep_for(20ms);
        // A consumer which never reads must neither stall a different client nor reorder
        // that client's control responses and interleaved video/audio packets.
        auto received = std::async(std::launch::async, [&] {
            std::vector<uint8_t> bytes(response.size() + pixels.size() + 4);
            size_t filled = 0;
            while (filled < bytes.size()) {
                auto count = recv(fast[1], bytes.data() + filled, bytes.size() - filled, 0);
                if (count <= 0) break;
                filled += static_cast<size_t>(count);
            }
            bytes.resize(filled);
            return bytes;
        });
        assert(healthy.response({reinterpret_cast<const uint8_t*>(response.data()), response.size()}));
        assert(healthy.packet(2, pixels.data(), pixels.size()));
        assert(received.wait_for(200ms) == std::future_status::ready);
        auto bytes = received.get();
        assert(bytes.size() == response.size() + pixels.size() + 4);
        assert(std::equal(response.begin(), response.end(), bytes.begin()));
        assert(bytes[response.size()] == '$' && bytes[response.size() + 1] == 2);
        assert(std::equal(pixels.begin(), pixels.end(), bytes.begin() + response.size() + 4));

        const auto started = std::chrono::steady_clock::now();
        bool accepted = true;
        for (unsigned i = 0; i < 10 && accepted; ++i)
            accepted = blocked.packet(0, pixels.data(), pixels.size());
        assert(!accepted); // Bounded overflow disconnects this reader; no stale packets are replayed.
        assert(std::chrono::steady_clock::now() - started < 200ms);
        assert(!blocked.packet(0, pixels.data(), pixels.size()));
    }
    // The sender owns a duplicate of the original socket. Destroying it must never close
    // an unrelated descriptor which happened to reuse the original descriptor number.
    std::array<int, 2> replacement{};
    {
        haus::RtspSender sender(slow[0]);
        close(slow[0]);
        replacement = sockets();
    }
    const uint8_t value = 9;
    assert(send(replacement[0], &value, 1, MSG_NOSIGNAL) == 1);
    uint8_t observed = 0;
    assert(recv(replacement[1], &observed, 1, 0) == 1 && observed == value);
    close(replacement[0]); close(replacement[1]);
    close(slow[1]); close(fast[0]); close(fast[1]);
}
