/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The accessory side of the HAP test's wire: a loopback listener, HTTP/1.1 messages read and
 * written as text, TLV8 built and read without the core's code, and the encrypted session's
 * frames, with the faults the cases switch on.
 */

#pragma once

#include "haus/crypto/pairing.h"

#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <optional>
#include <string>
#include <vector>

namespace hapt {

using Bytes = std::vector<std::uint8_t>;

[[noreturn]] inline void die(const char *what) {
    std::fprintf(stderr, "hap test accessory: %s\n", what);
    std::abort();
}

inline void need(bool ok, const char *what) {
    if (!ok) die(what);
}

/** A loopback listener on a free port. */
struct Listener {
    int fd = -1;
    std::uint16_t port = 0U;

    Listener() {
        fd = socket(AF_INET, SOCK_STREAM, 0);
        need(fd >= 0, "socket");
        const int yes = 1;
        (void)setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof yes);
        sockaddr_in sin{};
        sin.sin_family = AF_INET;
        sin.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        need(bind(fd, reinterpret_cast<sockaddr *>(&sin), sizeof sin) == 0, "bind");
        socklen_t len = sizeof sin;
        need(getsockname(fd, reinterpret_cast<sockaddr *>(&sin), &len) == 0, "getsockname");
        need(listen(fd, 8) == 0, "listen");
        port = ntohs(sin.sin_port);
    }
    Listener(const Listener &) = delete;
    Listener &operator=(const Listener &) = delete;
    ~Listener() { close(fd); }
};

// ---- TLV8, written for the accessory without the core's reader ----------------------------

inline void tlvAdd(Bytes &out, std::uint8_t type, const std::uint8_t *v, std::size_t n) {
    std::size_t off = 0U;
    do {
        const std::size_t chunk = n - off > 255U ? 255U : n - off;
        out.push_back(type);
        out.push_back(static_cast<std::uint8_t>(chunk));
        out.insert(out.end(), v + off, v + off + chunk);
        off += chunk;
    } while (off < n);
}
inline void tlvAdd(Bytes &out, std::uint8_t type, const Bytes &v) { tlvAdd(out, type, v.data(), v.size()); }
inline void tlvAdd(Bytes &out, std::uint8_t type, const std::string &v) {
    tlvAdd(out, type, reinterpret_cast<const std::uint8_t *>(v.data()), v.size());
}
inline void tlvByte(Bytes &out, std::uint8_t type, std::uint8_t v) { tlvAdd(out, type, &v, 1U); }

/** The first item of `type` with the fragments that follow it joined. */
inline std::optional<Bytes> tlvGet(const Bytes &in, std::uint8_t type) {
    std::optional<Bytes> got;
    std::size_t pos = 0U;
    bool joining = false;
    while (pos + 2U <= in.size()) {
        const std::uint8_t t = in[pos], n = in[pos + 1U];
        if (pos + 2U + n > in.size()) return std::nullopt;
        if (t == type && (!got || joining)) {
            if (!got) got = Bytes{};
            got->insert(got->end(), in.begin() + static_cast<std::ptrdiff_t>(pos + 2U),
                        in.begin() + static_cast<std::ptrdiff_t>(pos + 2U + n));
            joining = n == 255U;
        } else {
            if (got) return got;
            joining = false;
        }
        pos += 2U + n;
    }
    return got;
}

// ---- HTTP messages --------------------------------------------------------------------------

struct Request {
    std::string method, path, head;
    Bytes body;
};

inline std::string text(const Bytes &b) { return {b.begin(), b.end()}; }

/** Takes one request off the front of `buf`, if it is complete. */
inline std::optional<Request> takeRequest(Bytes &buf) {
    const std::string s = text(buf);
    const auto end = s.find("\r\n\r\n");
    if (end == std::string::npos) return std::nullopt;
    Request r;
    r.head = s.substr(0, end);
    const auto sp1 = r.head.find(' '), sp2 = r.head.find(' ', sp1 + 1U);
    need(sp1 != std::string::npos && sp2 != std::string::npos, "request line");
    r.method = r.head.substr(0, sp1);
    r.path = r.head.substr(sp1 + 1U, sp2 - sp1 - 1U);
    std::size_t length = 0U;
    if (const auto cl = r.head.find("Content-Length: "); cl != std::string::npos)
        length = std::strtoul(r.head.c_str() + cl + 16U, nullptr, 10);
    if (s.size() < end + 4U + length) return std::nullopt;
    r.body.assign(buf.begin() + static_cast<std::ptrdiff_t>(end + 4U),
                  buf.begin() + static_cast<std::ptrdiff_t>(end + 4U + length));
    buf.erase(buf.begin(), buf.begin() + static_cast<std::ptrdiff_t>(end + 4U + length));
    return r;
}

/** A response or notification, sized or chunked. */
inline Bytes message(const std::string &start, const std::string &type, const Bytes &body, bool chunked) {
    std::string head = start + "\r\n";
    if (!type.empty()) head += "Content-Type: " + type + "\r\n";
    Bytes out;
    if (!chunked) {
        head += "Content-Length: " + std::to_string(body.size()) + "\r\n\r\n";
        out.assign(head.begin(), head.end());
        out.insert(out.end(), body.begin(), body.end());
        return out;
    }
    head += "Transfer-Encoding: chunked\r\n\r\n";
    out.assign(head.begin(), head.end());
    for (std::size_t off = 0U; off < body.size(); off += 7U) { // small chunks, so they cross frames
        const std::size_t n = body.size() - off < 7U ? body.size() - off : 7U;
        char size[16];
        std::snprintf(size, sizeof size, "%zx\r\n", n);
        out.insert(out.end(), size, size + std::strlen(size));
        out.insert(out.end(), body.begin() + static_cast<std::ptrdiff_t>(off),
                   body.begin() + static_cast<std::ptrdiff_t>(off + n));
        out.push_back('\r');
        out.push_back('\n');
    }
    const std::string last = "0\r\n\r\n";
    out.insert(out.end(), last.begin(), last.end());
    return out;
}

inline Bytes bytes(const std::string &s) { return {s.begin(), s.end()}; }

// ---- the connection: plain, then framed ----------------------------------------------------

/** One accepted connection with the accessory's side of the session keys. */
struct Conn {
    int fd = -1;
    bool secure = false;
    std::array<std::uint8_t, 32> readKey{}, writeKey{}; // controller to accessory, and back
    std::uint64_t rx = 0U, tx = 0U;
    Bytes in;                  // plaintext received, not yet taken
    std::size_t frameMax = 1024U;
    bool oversize = false;     // the next frame claims more than 1024 bytes

    explicit Conn(int f) : fd(f) {}

    static std::array<std::uint8_t, 12> nonce(std::uint64_t n) {
        std::array<std::uint8_t, 12> out{};
        for (std::size_t i = 0; i < 8U; ++i) out[4U + i] = static_cast<std::uint8_t>(n >> (8U * i));
        return out;
    }

    bool rawRecv(std::uint8_t *dst, std::size_t n) {
        std::size_t got = 0U;
        while (got < n) {
            const auto r = recv(fd, dst + got, n - got, 0);
            if (r <= 0) return false;
            got += static_cast<std::size_t>(r);
        }
        return true;
    }

    void rawSend(const Bytes &b) {
        std::size_t off = 0U;
        while (off < b.size()) {
            const auto r = send(fd, b.data() + off, b.size() - off, 0);
            if (r <= 0) return; // the controller went away
            off += static_cast<std::size_t>(r);
        }
    }

    /** More plaintext from the controller; false at its end. */
    bool pull() {
        if (!secure) {
            std::uint8_t buf[2048];
            const auto r = recv(fd, buf, sizeof buf, 0);
            if (r <= 0) return false;
            in.insert(in.end(), buf, buf + r);
            return true;
        }
        std::uint8_t aad[2];
        if (!rawRecv(aad, 2U)) return false;
        const std::size_t n = aad[0] | (static_cast<std::size_t>(aad[1]) << 8U);
        need(n >= 1U && n <= 1024U, "controller frame length");
        Bytes sealed(n + 16U), plain(n);
        if (!rawRecv(sealed.data(), sealed.size())) return false;
        const auto iv = nonce(rx++);
        need(haus_hap_aead_decrypt(readKey.data(), iv.data(), aad, 2U, sealed.data(), n, sealed.data() + n,
                                   plain.data()),
             "controller frame tag");
        in.insert(in.end(), plain.begin(), plain.end());
        return true;
    }

    std::optional<Request> request() {
        for (;;) {
            if (auto r = takeRequest(in)) return r;
            if (!pull()) return std::nullopt;
        }
    }

    void put(const Bytes &msg) {
        if (!secure) {
            rawSend(msg);
            return;
        }
        for (std::size_t off = 0U; off < msg.size();) {
            const std::size_t n = msg.size() - off < frameMax ? msg.size() - off : frameMax;
            Bytes frame(2U + n + 16U);
            const std::size_t claimed = oversize ? 1025U : n;
            frame[0] = static_cast<std::uint8_t>(claimed & 0xffU);
            frame[1] = static_cast<std::uint8_t>(claimed >> 8U);
            const auto iv = nonce(tx++);
            need(haus_hap_aead_encrypt(writeKey.data(), iv.data(), frame.data(), 2U, msg.data() + off, n,
                                       frame.data() + 2U, frame.data() + 2U + n),
                 "accessory frame seal");
            rawSend(frame);
            off += n;
        }
    }
};

} // namespace hapt
