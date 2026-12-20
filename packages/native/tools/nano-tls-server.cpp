/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Portable TLS/HTTPS host runner for the real C++23 Haus Nano runtime (Wave 1 §9).
 * Boots haus_hub_t on file-backed NOR flash images, persists its ECDSA P-256 X.509 certificate
 * encrypted in haus_domain_store_t, serves real TLS 1.2/1.3 HTTPS via OpenSSL on separate STA
 * and SoftAP listeners, and speaks real HTTP to local Shelly/WLED LAN devices.
 */

#include "haus/api/router.h"
#ifdef __APPLE__
#include <malloc/malloc.h>
#endif
#include "haus/runtime/hub.h"
#include "haus/sched/runner.hpp"
#include "nano-tls-identity.hpp"

#include <arpa/inet.h>
#include <atomic>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <netinet/in.h>
#include <openssl/ssl.h>
#include <poll.h>
#include <string>
#include <string_view>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>

namespace {

using namespace haus::tls_runner;

volatile sig_atomic_t gStop = 0;
void onSignal(int) { gStop = 1; }

int bindLoopback(std::uint16_t &outPort) {
    const int fd = ::socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    int one = 1;
    (void)::setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
    sockaddr_in sin{};
    sin.sin_family = AF_INET;
    sin.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    sin.sin_port = 0;
    if (::bind(fd, reinterpret_cast<sockaddr *>(&sin), sizeof sin) != 0 || ::listen(fd, 16) != 0) {
        ::close(fd);
        return -1;
    }
    socklen_t slen = sizeof sin;
    if (::getsockname(fd, reinterpret_cast<sockaddr *>(&sin), &slen) != 0) {
        ::close(fd);
        return -1;
    }
    outPort = ntohs(sin.sin_port);
    return fd;
}

const char *statusText(std::uint16_t s) {
    switch (s) {
    case 200: return "OK";
    case 201: return "Created";
    case 202: return "Accepted";
    case 304: return "Not Modified";
    case 400: return "Bad Request";
    case 401: return "Unauthorized";
    case 403: return "Forbidden";
    case 404: return "Not Found";
    case 409: return "Conflict";
    case 428: return "Precondition Required";
    case 429: return "Too Many Requests";
    case 502: return "Bad Gateway";
    case 503: return "Service Unavailable";
    case 504: return "Gateway Timeout";
    default: return "OK";
    }
}

std::string jsonEscape(std::string_view s) {
    std::string out;
    out.reserve(s.size() + 8U);
    for (char c : s) {
        if (c == '\\') out += "\\\\";
        else if (c == '"') out += "\\\"";
        else if (c == '\n') out += "\\n";
        else if (c == '\r') out += "\\r";
        else out.push_back(c);
    }
    return out;
}

std::string findHeader(std::string_view hdrs, std::string_view keyLower) {
    std::size_t pos = 0U;
    while (pos < hdrs.size()) {
        std::size_t eol = hdrs.find("\r\n", pos);
        if (eol == std::string_view::npos) eol = hdrs.size();
        const std::string_view line = hdrs.substr(pos, eol - pos);
        const std::size_t colon = line.find(':');
        if (colon != std::string_view::npos && colon == keyLower.size()) {
            bool match = true;
            for (std::size_t i = 0U; i < colon; ++i) {
                char a = line[i];
                if (a >= 'A' && a <= 'Z') a = static_cast<char>(a + ('a' - 'A'));
                if (a != keyLower[i]) {
                    match = false;
                    break;
                }
            }
            if (match) {
                std::size_t v = colon + 1U;
                while (v < line.size() && (line[v] == ' ' || line[v] == '\t')) ++v;
                return std::string(line.substr(v));
            }
        }
        pos = eol + 2U;
    }
    return {};
}

void serveTlsClient(int cfd, SSL_CTX *ctx, haus_hub_t &hub, std::mutex &hubMu, bool fromSoftAp,
                    std::uint64_t nowMs) {
    timeval tv{12, 0};
    (void)::setsockopt(cfd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
    (void)::setsockopt(cfd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof tv);
    SSL *ssl = SSL_new(ctx);
    if (!ssl) {
        ::close(cfd);
        return;
    }
    SSL_set_fd(ssl, cfd);
    if (SSL_accept(ssl) != 1) {
        SSL_free(ssl);
        ::close(cfd);
        return;
    }

    std::string raw;
    char buf[1024];
    std::size_t hdrEnd = std::string::npos;
    std::size_t contentLen = 0U;
    while (raw.size() < 16384U) {
        const int n = SSL_read(ssl, buf, sizeof buf);
        if (n <= 0) break;
        raw.append(buf, static_cast<std::size_t>(n));
        if (hdrEnd == std::string::npos) {
            hdrEnd = raw.find("\r\n\r\n");
            if (hdrEnd != std::string::npos) {
                const std::string cl = findHeader(std::string_view(raw.data(), hdrEnd), "content-length");
                if (!cl.empty()) contentLen = static_cast<std::size_t>(std::strtoul(cl.c_str(), nullptr, 10));
            }
        }
        if (hdrEnd != std::string::npos && raw.size() >= hdrEnd + 4U + contentLen) break;
    }

    if (hdrEnd != std::string::npos) {
        const std::string_view head(raw.data(), hdrEnd);
        const std::size_t firstEol = head.find("\r\n");
        const std::string_view reqLine = head.substr(0U, firstEol);
        const std::size_t sp1 = reqLine.find(' ');
        const std::size_t sp2 = sp1 == std::string_view::npos ? std::string_view::npos : reqLine.find(' ', sp1 + 1U);
        if (sp1 != std::string_view::npos && sp2 != std::string_view::npos) {
            const std::string method(reqLine.substr(0U, sp1));
            const std::string_view target = reqLine.substr(sp1 + 1U, sp2 - sp1 - 1U);
            const std::size_t qpos = target.find('?');
            const std::string path(qpos == std::string_view::npos ? target : target.substr(0U, qpos));
            const std::string query(qpos == std::string_view::npos ? std::string_view{} : target.substr(qpos + 1U));
            const std::string_view hdrPart =
                firstEol == std::string_view::npos ? std::string_view{} : head.substr(firstEol + 2U);
            const std::string authHdr = findHeader(hdrPart, "authorization");
            const std::string inm = findHeader(hdrPart, "if-none-match");
            std::string bearer;
            if (authHdr.size() > 7U && std::strncmp(authHdr.c_str(), "Bearer ", 7U) == 0) bearer = authHdr.substr(7U);
            const std::string body = raw.substr(hdrEnd + 4U, contentLen);

            haus_api_request_t req{};
            req.method = method.c_str();
            req.path = path.c_str();
            req.query = query.empty() ? nullptr : query.c_str();
            req.bearer_token = bearer.empty() ? nullptr : bearer.c_str();
            req.if_none_match = inm.empty() ? nullptr : inm.c_str();
            req.body = body.empty() ? nullptr : body.c_str();
            req.body_len = body.size();
            req.from_softap = fromSoftAp;

            auto *res = new haus_api_response_t{};
            {
                std::lock_guard<std::mutex> lk(hubMu);
                haus_api_handle(&hub, &req, res, nowMs);
            }

            std::string reply = "HTTP/1.1 " + std::to_string(res->status) + " " + statusText(res->status) + "\r\n";
            reply += "Content-Type: application/json\r\n";
            if (res->etag[0] != '\0') reply += "ETag: " + std::string(res->etag) + "\r\n";
            reply += "Content-Length: " + std::to_string(res->body_len) + "\r\n";
            reply += "Connection: close\r\n\r\n";
            reply.append(res->body, res->body_len);
            std::size_t sent = 0U;
            while (sent < reply.size()) {
                const int w = SSL_write(ssl, reply.data() + sent, static_cast<int>(reply.size() - sent));
                if (w <= 0) break;
                sent += static_cast<std::size_t>(w);
            }
            delete res;
        }
    }
    SSL_shutdown(ssl);
    SSL_free(ssl);
    ::close(cfd);
}

std::uint64_t steadyNowMs() {
    using namespace std::chrono;
    return static_cast<std::uint64_t>(duration_cast<milliseconds>(steady_clock::now().time_since_epoch()).count());
}

} // namespace

int main(int argc, char **argv) {
    std::signal(SIGINT, onSignal);
    std::signal(SIGTERM, onSignal);
    std::signal(SIGPIPE, SIG_IGN);

    std::string flashPath = "/tmp/haus-nano-tls.bin";
    for (int i = 1; i + 1 < argc; ++i) {
        if (std::strcmp(argv[i], "--flash") == 0) flashPath = argv[++i];
    }

    FileNorFlash domainFlash;
    FileNorFlash journalFlash;
    if (!domainFlash.openPath(flashPath, 32U) || !journalFlash.openPath(flashPath + ".journal", 8U)) {
        std::fprintf(stderr, "failed to open flash images\n");
        return 1;
    }
    std::uint8_t storageKey[32]{};
    if (!loadOrCreateStorageKey(flashPath + ".nvskey", storageKey)) {
        std::fprintf(stderr, "failed to open storage key\n");
        return 1;
    }

    auto *hub = new haus_hub_t{};
    haus_hub_config_t cfg{};
    cfg.domain_flash = domainFlash.ops();
    cfg.journal_flash = journalFlash.ops();
    std::memcpy(cfg.storage_key, storageKey, sizeof storageKey);
    cfg.trust_domain = HAUS_DOMAIN_PROD;
    cfg.allow_loopback = true;

    const std::uint64_t bootWallSteady = steadyNowMs();
    std::atomic<std::uint64_t> simOffsetMs{10000ULL};
    auto currentMs = [&]() -> std::uint64_t {
        return simOffsetMs.load(std::memory_order_relaxed) + (steadyNowMs() - bootWallSteady);
    };

    if (!haus_hub_boot(hub, &cfg, currentMs())) {
        std::fprintf(stderr, "haus_hub_boot failed\n");
        return 1;
    }
    (void)haus_clock_sync_wall(&hub->clock, 1790000000LL);
    if (!hub->auth.wifi.configured) (void)haus_auth_begin_softap(&hub->auth, currentMs(), 600000ULL, false);
    else {
        haus_wifi_rec_set_provisioned(&hub->wifi_rec, true);
        haus_hub_on_wifi_got_ip(hub, currentMs(), false);
    }

    std::mutex hubMu;
    haus::sched::HostRunner runner(*hub, hubMu, HAUS_EXEC_DEFAULT_WORKERS, currentMs);
    runner.start();
    std::atomic<int> activeClients{0};
    int rejected = 0, peak = 0;
#if defined(HAUS_EMBEDDED_COMPACT)
    constexpr int kMaxConcurrentTls = 4;
#else
    constexpr int kMaxConcurrentTls = 8;
#endif

    TlsIdentity tlsId;
    if (!loadOrCreateTlsIdentity(hub->store, hub->auth.identity.hub_id, tlsId)) {
        std::fprintf(stderr, "TLS identity generation failed\n");
        return 1;
    }
    std::snprintf(hub->auth.identity.tls_fingerprint, sizeof hub->auth.identity.tls_fingerprint, "%s",
                  tlsId.fingerprintHex.c_str());

    SSL_CTX *ctx = SSL_CTX_new(TLS_server_method());
    if (!ctx || SSL_CTX_set_min_proto_version(ctx, TLS1_2_VERSION) != 1 ||
        SSL_CTX_use_certificate(ctx, tlsId.cert) != 1 || SSL_CTX_use_PrivateKey(ctx, tlsId.pkey) != 1 ||
        SSL_CTX_check_private_key(ctx) != 1) {
        std::fprintf(stderr, "SSL_CTX init failed\n");
        return 1;
    }
    auto dispatchClient = [&](int cfd, bool fromSoftAp) {
        const int previous = activeClients.fetch_add(1);
        if (previous >= kMaxConcurrentTls) {
            ++rejected;
            activeClients.fetch_sub(1);
            ::close(cfd);
            return;
        }
        if (previous + 1 > peak) peak = previous + 1;
        std::thread([&, cfd, fromSoftAp]() {
            serveTlsClient(cfd, ctx, *hub, hubMu, fromSoftAp, currentMs());
            activeClients.fetch_sub(1);
        }).detach();
    };

    std::uint16_t staPort = 0U, apPort = 0U;
    const int staFd = bindLoopback(staPort);
    int apFd = !hub->auth.wifi.configured ? bindLoopback(apPort) : -1;
    if (staFd < 0 || (!hub->auth.wifi.configured && apFd < 0)) {
        std::fprintf(stderr, "socket bind failed\n");
        return 1;
    }

    std::printf("{\"ready\":true,\"staPort\":%u,\"apPort\":%u,\"hubId\":\"%s\",\"homeId\":\"%s\","
                "\"setupPop\":\"%s\",\"tlsFingerprint\":\"%s\",\"provisioned\":%s,"
                "\"certPem\":\"%s\",\"mdnsTxt\":{\"protocol\":\"1\",\"hubId\":\"%s\",\"homeId\":\"%s\","
                "\"product\":\"nano-s3\",\"tls\":\"1\",\"fingerprint\":\"%s\"}}\n",
                static_cast<unsigned>(staPort), static_cast<unsigned>(apPort), hub->auth.identity.hub_id,
                hub->auth.identity.home_id, hub->auth.identity.setup_pop, tlsId.fingerprintHex.c_str(),
                hub->auth.wifi.configured ? "true" : "false", jsonEscape(tlsId.certPem).c_str(),
                hub->auth.identity.hub_id, hub->auth.identity.home_id, tlsId.fingerprintHex.c_str());
    std::fflush(stdout);

    std::string stdinBuf;
    while (!gStop) {
        {
            std::lock_guard<std::mutex> lk(hubMu);
            if (apFd >= 0 && hub->auth.wifi.configured) {
                ::close(apFd);
                apFd = -1;
                haus_wifi_rec_set_provisioned(&hub->wifi_rec, true);
                haus_hub_on_wifi_got_ip(hub, currentMs(), false);
            }
        }
        pollfd pfds[3]{};
        int nfds = 0;
        pfds[nfds++] = {staFd, POLLIN, 0};
        const int apIdx = apFd >= 0 ? nfds : -1;
        if (apFd >= 0) pfds[nfds++] = {apFd, POLLIN, 0};
        const int inIdx = nfds;
        pfds[nfds++] = {STDIN_FILENO, POLLIN, 0};

        if (::poll(pfds, static_cast<nfds_t>(nfds), 25) < 0) continue;

        if ((pfds[0].revents & POLLIN) != 0) {
            const int cfd = ::accept(staFd, nullptr, nullptr);
            if (cfd >= 0) dispatchClient(cfd, false);
        }
        if (apIdx >= 0 && (pfds[apIdx].revents & POLLIN) != 0) {
            const int cfd = ::accept(apFd, nullptr, nullptr);
            if (cfd >= 0) dispatchClient(cfd, true);
        }
        if ((pfds[inIdx].revents & POLLIN) != 0) {
            char tmp[256];
            const ssize_t n = ::read(STDIN_FILENO, tmp, sizeof tmp);
            if (n == 0) break;
            if (n > 0) {
                stdinBuf.append(tmp, static_cast<std::size_t>(n));
                std::size_t nl = std::string::npos;
                while ((nl = stdinBuf.find('\n')) != std::string::npos) {
                    const std::string line = stdinBuf.substr(0U, nl);
                    stdinBuf.erase(0U, nl + 1U);
                    if (line == "stats") {
                        std::size_t bytes = 0;
#ifdef __APPLE__
                        malloc_statistics_t stats{};
                        malloc_zone_statistics(nullptr, &stats);
                        bytes = stats.size_in_use;
#endif
                        std::printf("{\"event\":\"stats\",\"active\":%d,\"peak\":%d,\"rejected\":%d,"
                                    "\"heapBytes\":%zu,\"responseBytes\":%zu,\"sessionBytes\":%zu}\n",
                                    activeClients.load(), peak, rejected, bytes, sizeof(haus_api_response_t),
                                    sizeof(haus_client_session_t));
                        std::fflush(stdout);
                    } else if (line.rfind("tick ", 0U) == 0U) {
                        simOffsetMs.fetch_add(std::strtoull(line.c_str() + 5U, nullptr, 10));
                        std::uint32_t runs = 0U;
                        {
                            std::lock_guard<std::mutex> lk(hubMu);
                            runs = haus_hub_tick_enqueue(hub, currentMs(), 4U);
                        }
                        runner.wake();
                        std::printf("{\"event\":\"tick\",\"runs\":%u,\"nowMs\":%llu}\n", runs,
                                    static_cast<unsigned long long>(currentMs()));
                        std::fflush(stdout);
                    } else if (line.rfind("poll ", 0U) == 0U) {
                        const std::uint32_t id = static_cast<std::uint32_t>(std::strtoul(line.c_str() + 5U, nullptr, 10));
                        bool ok = false;
                        {
                            std::lock_guard<std::mutex> lk(hubMu);
                            ok = haus_hub_poll_device(hub, id, currentMs());
                        }
                        runner.wake();
                        (void)runner.waitIdle(500U);
                        std::printf("{\"event\":\"poll\",\"deviceId\":%u,\"ok\":%s}\n", id, ok ? "true" : "false");
                        std::fflush(stdout);
                    } else if (line == "wifi_down") {
                        bool lanReady = false;
                        {
                            std::lock_guard<std::mutex> lk(hubMu);
                            (void)haus_hub_on_wifi_lost(hub, HAUS_REC_REASON_AP_GONE, currentMs());
                            lanReady = haus_wifi_rec_lan_ready(&hub->wifi_rec);
                        }
                        std::printf("{\"event\":\"wifi_down\",\"lanReady\":%s}\n", lanReady ? "true" : "false");
                        std::fflush(stdout);
                    } else if (line == "wifi_up") {
                        bool lanReady = false;
                        {
                            std::lock_guard<std::mutex> lk(hubMu);
                            haus_hub_on_wifi_got_ip(hub, currentMs(), false);
                            (void)haus_hub_tick_enqueue(hub, currentMs(), 4U);
                            lanReady = haus_wifi_rec_lan_ready(&hub->wifi_rec);
                        }
                        runner.wake();
                        (void)runner.waitIdle(500U);
                        std::printf("{\"event\":\"wifi_up\",\"lanReady\":%s}\n", lanReady ? "true" : "false");
                        std::fflush(stdout);
                    } else if (line == "shutdown") {
                        gStop = 1;
                    }
                }
            }
        }
    }

    // Drain active detached TLS handlers cleanly before destroying hub & SSL_CTX.
    while (activeClients.load() > 0)
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    runner.stop();
    haus_hub_shutdown(hub);
    delete hub;
    if (apFd >= 0) ::close(apFd);
    ::close(staFd);
    SSL_CTX_free(ctx);
    domainFlash.closeFile();
    journalFlash.closeFile();
    return 0;
}
