/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Network peers shared by the differential tests of the net units.
 *   Listener - a loopback listening socket.
 *   Tls      - a TLS layer that replays a scripted peer (chunk sizes, errors, early ends),
 *              refuses chosen sends and records what the client sent. The TCP connection under
 *              it goes to a loopback listener that the handshake drains with a reset, so
 *              thousands of connections leave no sockets waiting.
 */

#pragma once

#include "haus/net/http.h"

#include <algorithm>
#include <arpa/inet.h>
#include <cstdint>
#include <cstring>
#include <netinet/in.h>
#include <poll.h>
#include <string>
#include <sys/socket.h>
#include <unistd.h>
#include <vector>

namespace nettest {

/** A listening loopback socket; `port` 0 when the family is unavailable. */
struct Listener {
    int fd = -1;
    uint16_t port = 0;

    explicit Listener(bool v6) {
        fd = socket(v6 ? AF_INET6 : AF_INET, SOCK_STREAM, 0);
        if (fd < 0) return;
        sockaddr_storage ss{};
        socklen_t len = 0;
        if (v6) {
            auto *a = reinterpret_cast<sockaddr_in6 *>(&ss);
            a->sin6_family = AF_INET6;
            a->sin6_addr = in6addr_loopback;
            len = sizeof *a;
        } else {
            auto *a = reinterpret_cast<sockaddr_in *>(&ss);
            a->sin_family = AF_INET;
            a->sin_addr.s_addr = htonl(INADDR_LOOPBACK);
            len = sizeof *a;
        }
        if (bind(fd, reinterpret_cast<sockaddr *>(&ss), len) != 0 || listen(fd, 64) != 0 ||
            getsockname(fd, reinterpret_cast<sockaddr *>(&ss), &len) != 0) {
            close(fd);
            fd = -1;
            return;
        }
        port = ntohs(v6 ? reinterpret_cast<sockaddr_in6 *>(&ss)->sin6_port : reinterpret_cast<sockaddr_in *>(&ss)->sin_port);
    }
    ~Listener() {
        if (fd >= 0) close(fd);
    }
    Listener(const Listener &) = delete;
    Listener &operator=(const Listener &) = delete;

    /** Accepts the next connection within `ms`; -1 when none came. */
    int next(int ms) const {
        pollfd p{fd, POLLIN, 0};
        if (poll(&p, 1, ms) <= 0) return -1;
        return accept(fd, nullptr, nullptr);
    }
};

struct Tls {
    // Script.
    int handshake = 0;
    std::vector<int> sendLimits; // per send call: accept up to n bytes, <= 0 fails; past the end: all
    size_t failAt = SIZE_MAX;    // a send that would pass this many bytes in all fails
    bool sticky = false;         // and so does every send after it, as on a broken socket
    std::string reply;
    std::vector<int> steps; // per receive call: up to n bytes, 0 ends, < 0 fails
    int after = 0;          // receive calls past the end of `steps`: up to n bytes, 0 ends
    const Listener *listener = nullptr;
    // Record.
    std::string sni, sent;
    int handshakes = 0, closes = 0;
    bool broken = false;
    size_t sendCalls = 0, recvCalls = 0, at = 0;

    static Tls &self(void *ctx) { return *static_cast<Tls *>(ctx); }

    static int onConnect(void *ctx, int, const char *host) {
        Tls &t = self(ctx);
        ++t.handshakes;
        t.sni = host;
        if (t.listener != nullptr) {
            const int peer = t.listener->next(2000);
            if (peer >= 0) {
                const linger reset{1, 0};
                (void)setsockopt(peer, SOL_SOCKET, SO_LINGER, &reset, sizeof reset);
                close(peer);
            }
        }
        return t.handshake;
    }
    static int onSend(void *ctx, const uint8_t *buf, size_t len) {
        Tls &t = self(ctx);
        const int limit = t.sendCalls < t.sendLimits.size() ? t.sendLimits[t.sendCalls] : static_cast<int>(len);
        ++t.sendCalls;
        if (limit <= 0) return limit;
        const size_t n = std::min(static_cast<size_t>(limit), len);
        if (t.broken || t.sent.size() + n > t.failAt) {
            t.broken = t.sticky;
            return -1;
        }
        t.sent.append(reinterpret_cast<const char *>(buf), n);
        return static_cast<int>(n);
    }
    static int onRecv(void *ctx, uint8_t *buf, size_t cap) {
        Tls &t = self(ctx);
        const int step = t.recvCalls < t.steps.size() ? t.steps[t.recvCalls] : t.after;
        ++t.recvCalls;
        if (step <= 0) return step;
        const size_t n = std::min({static_cast<size_t>(step), cap, t.reply.size() - t.at});
        std::memcpy(buf, t.reply.data() + t.at, n);
        t.at += n;
        return static_cast<int>(n);
    }
    static void onClose(void *ctx) { ++self(ctx).closes; }

    haus_tls_ops_t ops() { return {this, onConnect, onSend, onRecv, onClose}; }

    /** The same script, with nothing recorded. */
    Tls fresh() const {
        Tls t;
        t.handshake = handshake;
        t.sendLimits = sendLimits;
        t.failAt = failAt;
        t.sticky = sticky;
        t.reply = reply;
        t.steps = steps;
        t.after = after;
        t.listener = listener;
        return t;
    }
};

} // namespace nettest
