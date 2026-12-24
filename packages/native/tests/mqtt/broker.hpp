/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Loopback MQTT 3.1.1 broker (plaintext TCP and real OpenSSL TLS 1.2+ with ECDSA P-256 SAN cert)
 * plus a fail-closed OpenSSL client TLS factory (`haus_tls_ops_t`) for lifecycle testing.
 */

#pragma once

#include "../net/accept.hpp"

#include "haus/runtime/hub.h"

#include <arpa/inet.h>
#include <atomic>
#include <cassert>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <netinet/in.h>
#include <openssl/bio.h>
#include <openssl/evp.h>
#include <openssl/pem.h>
#include <openssl/sha.h>
#include <openssl/ssl.h>
#include <openssl/x509.h>
#include <openssl/x509v3.h>
#include <poll.h>
#include <string>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <vector>

namespace mqtttest {

struct EphemeralCert {
    EVP_PKEY *pkey = nullptr;
    X509 *cert = nullptr;
    std::string pem;
    uint8_t sha256[32]{};

    explicit EphemeralCert(const char *sanDns) {
        pkey = EVP_EC_gen("P-256");
        assert(pkey != nullptr);
        cert = X509_new();
        assert(cert != nullptr);
        X509_set_version(cert, 2);
        ASN1_INTEGER_set(X509_get_serialNumber(cert), 1);
        X509_gmtime_adj(X509_getm_notBefore(cert), -60);
        X509_gmtime_adj(X509_getm_notAfter(cert), 86400);
        X509_set_pubkey(cert, pkey);
        X509_NAME *name = X509_NAME_new();
        assert(name != nullptr);
        X509_NAME_add_entry_by_txt(name, "CN", MBSTRING_ASC, reinterpret_cast<const unsigned char *>(sanDns), -1, -1, 0);
        X509_set_subject_name(cert, name);
        X509_set_issuer_name(cert, name);
        X509_NAME_free(name);
        X509V3_CTX v3ctx{};
        X509V3_set_ctx(&v3ctx, cert, cert, nullptr, nullptr, 0);
        auto addExt = [&](int nid, const char *val) {
            X509_EXTENSION *ex = X509V3_EXT_conf_nid(nullptr, &v3ctx, nid, val);
            assert(ex != nullptr);
            X509_add_ext(cert, ex, -1);
            X509_EXTENSION_free(ex);
        };
        addExt(NID_basic_constraints, "critical,CA:TRUE");
        std::string san = std::string("DNS:") + sanDns;
        addExt(NID_subject_alt_name, san.c_str());
        assert(X509_sign(cert, pkey, EVP_sha256()) > 0);
        unsigned int dlen = 0U;
        assert(X509_digest(cert, EVP_sha256(), sha256, &dlen) == 1 && dlen == 32U);
        BIO *bio = BIO_new(BIO_s_mem());
        assert(PEM_write_bio_X509(bio, cert) == 1);
        char *ptr = nullptr;
        const long n = BIO_get_mem_data(bio, &ptr);
        pem.assign(ptr, static_cast<size_t>(n));
        BIO_free(bio);
    }
    ~EphemeralCert() {
        if (cert) X509_free(cert);
        if (pkey) EVP_PKEY_free(pkey);
    }
};

struct OpenSslClient {
    haus_tls_ops_t ops{};
    SSL_CTX *ctx = nullptr;
    SSL *ssl = nullptr;
    bool hasCa = false;
    bool hasPin = false;
    uint8_t pin[32]{};

    static int onConnect(void *raw, haus_socket_t fd, const char *sni) {
        auto *c = static_cast<OpenSslClient *>(raw);
        if (!c || !sni || !sni[0]) return -1;
        c->ssl = SSL_new(c->ctx);
        if (!c->ssl) return -1;
        SSL_set_fd(c->ssl, fd);
        SSL_set_tlsext_host_name(c->ssl, sni);
        X509_VERIFY_PARAM *vp = SSL_get0_param(c->ssl);
        if (!vp || X509_VERIFY_PARAM_set1_host(vp, sni, std::strlen(sni)) != 1) return -1;
        if (SSL_connect(c->ssl) != 1) return -1;
        X509 *peer = SSL_get1_peer_certificate(c->ssl);
        if (!peer) return -1;
        bool ok = true;
        if (c->hasCa) ok = SSL_get_verify_result(c->ssl) == X509_V_OK;
        else {
            // Pin-only mode still enforces hostname check & valid dates, only bypassing self-signed CA error.
            const long vr = SSL_get_verify_result(c->ssl);
            ok = (vr == X509_V_OK || vr == X509_V_ERR_DEPTH_ZERO_SELF_SIGNED_CERT ||
                  vr == X509_V_ERR_SELF_SIGNED_CERT_IN_CHAIN);
        }
        if (ok && c->hasPin) {
            uint8_t d[32]{};
            unsigned int dl = 0U;
            ok = X509_digest(peer, EVP_sha256(), d, &dl) == 1 && dl == 32U && std::memcmp(d, c->pin, 32U) == 0;
        }
        X509_free(peer);
        return ok ? 0 : -1;
    }
    static int onSend(void *raw, const uint8_t *b, size_t n) {
        auto *c = static_cast<OpenSslClient *>(raw);
        return (c && c->ssl) ? SSL_write(c->ssl, b, static_cast<int>(n)) : -1;
    }
    static int onRecv(void *raw, uint8_t *b, size_t n) {
        auto *c = static_cast<OpenSslClient *>(raw);
        if (!c || !c->ssl) return -1;
        const int r = SSL_read(c->ssl, b, static_cast<int>(n));
        if (r > 0) return r;
        return SSL_get_error(c->ssl, r) == SSL_ERROR_ZERO_RETURN ? 0 : -1;
    }
    static void onClose(void *raw) {
        auto *c = static_cast<OpenSslClient *>(raw);
        if (c && c->ssl) { SSL_shutdown(c->ssl); SSL_free(c->ssl); c->ssl = nullptr; }
    }
    static bool isPending(void *raw) {
        auto *c = static_cast<OpenSslClient *>(raw);
        return c && c->ssl && SSL_pending(c->ssl) > 0;
    }
};

inline haus_tls_ops_t *createOpenSslClient(void *, const haus_tls_client_cfg_t *cfg) {
    if (!cfg || (!cfg->has_sha256_pin && (!cfg->ca_pem || cfg->ca_pem_len == 0U))) return nullptr;
    auto *c = new OpenSslClient{};
    c->ctx = SSL_CTX_new(TLS_client_method());
    if (!c->ctx) { delete c; return nullptr; }
    SSL_CTX_set_min_proto_version(c->ctx, TLS1_2_VERSION);
    if (cfg->ca_pem && cfg->ca_pem_len > 0U) {
        BIO *bio = BIO_new_mem_buf(cfg->ca_pem, static_cast<int>(cfg->ca_pem_len));
        X509 *ca = bio ? PEM_read_bio_X509(bio, nullptr, nullptr, nullptr) : nullptr;
        BIO_free(bio);
        if (!ca || X509_STORE_add_cert(SSL_CTX_get_cert_store(c->ctx), ca) != 1) {
            if (ca) X509_free(ca);
            SSL_CTX_free(c->ctx); delete c; return nullptr;
        }
        X509_free(ca);
        SSL_CTX_set_verify(c->ctx, SSL_VERIFY_PEER, nullptr);
        c->hasCa = true;
    } else {
        // Verify hostname/pin in onConnect after handshake so self-signed pinned certs still check SANs.
        SSL_CTX_set_verify(c->ctx, SSL_VERIFY_NONE, nullptr);
    }
    if (cfg->has_sha256_pin) { std::memcpy(c->pin, cfg->sha256_pin, 32U); c->hasPin = true; }
    c->ops = {c, OpenSslClient::onConnect, OpenSslClient::onSend, OpenSslClient::onRecv, OpenSslClient::onClose};
    return &c->ops;
}

inline void destroyOpenSslClient(void *, haus_tls_ops_t *ops) {
    if (!ops || !ops->tls_ctx) return;
    auto *c = static_cast<OpenSslClient *>(ops->tls_ctx);
    OpenSslClient::onClose(c);
    if (c->ctx) SSL_CTX_free(c->ctx);
    delete c;
}

struct BrokerMsg {
    std::string topic;
    std::string payload;
    uint8_t qos = 0;
    bool retain = false;
    bool dup = false;
    uint16_t pktId = 0;
};

class LoopbackBroker {
public:
    bool useTls = false;
    std::string wantUser, wantPass;
    std::atomic<int> connections{0}, pings{0}, disconnects{0}, tlsFails{0}, pubacks{0};
    std::atomic<bool> forceDrop{false}, stopFlag{false};
    std::mutex mu;
    std::string lastWillTopic, lastWillPayload;
    std::vector<std::string> subscribed, unsubscribed;
    std::vector<BrokerMsg> received, outbound;

    /// Waits for the acknowledgements: the broker reads them in its own thread after they are sent.
    bool acknowledged(int count) const {
        for (int i = 0; i < 200 && pubacks.load() < count; ++i) {
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
        }
        return pubacks.load() >= count;
    }

    explicit LoopbackBroker(const EphemeralCert *cert = nullptr) {
        if (cert) {
            useTls = true;
            sctx_ = SSL_CTX_new(TLS_server_method());
            assert(sctx_ != nullptr);
            assert(SSL_CTX_use_certificate(sctx_, cert->cert) == 1);
            assert(SSL_CTX_use_PrivateKey(sctx_, cert->pkey) == 1);
        }
        lfd_ = socket(AF_INET, SOCK_STREAM, 0);
        int one = 1;
        setsockopt(lfd_, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
        sockaddr_in sin{};
        sin.sin_family = AF_INET;
        sin.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        assert(bind(lfd_, reinterpret_cast<sockaddr *>(&sin), sizeof sin) == 0 && listen(lfd_, 8) == 0);
        socklen_t sl = sizeof sin;
        assert(getsockname(lfd_, reinterpret_cast<sockaddr *>(&sin), &sl) == 0);
        port_ = ntohs(sin.sin_port);
        th_ = std::thread([this] { run(); });
    }
    ~LoopbackBroker() { stop(); }

    uint16_t port() const { return port_; }
    void queuePublish(const std::string &topic, const std::string &payload, uint8_t qos = 0, bool retain = false,
                      bool dup = false, uint16_t pktId = 0) {
        std::lock_guard<std::mutex> lk(mu);
        outbound.push_back({topic, payload, qos, retain, dup, pktId});
    }
    void stop() {
        stopFlag = true;
        if (th_.joinable()) th_.join();
        if (lfd_ >= 0) { shutdown(lfd_, SHUT_RDWR); close(lfd_); lfd_ = -1; }
        if (sctx_) { SSL_CTX_free(sctx_); sctx_ = nullptr; }
    }

private:
    static bool rwAll(int fd, SSL *ssl, const uint8_t *b, size_t n) {
        size_t off = 0;
        while (off < n) {
            const int r = ssl ? SSL_write(ssl, b + off, static_cast<int>(n - off))
                              : static_cast<int>(send(fd, b + off, n - off, 0));
            if (r <= 0) return false;
            off += static_cast<size_t>(r);
        }
        return true;
    }
    static bool rdExact(int fd, SSL *ssl, uint8_t *b, size_t n) {
        size_t off = 0;
        while (off < n) {
            const int r = ssl ? SSL_read(ssl, b + off, static_cast<int>(n - off))
                              : static_cast<int>(recv(fd, b + off, n - off, 0));
            if (r <= 0) return false;
            off += static_cast<size_t>(r);
        }
        return true;
    }
    static std::string rdStr(const std::vector<uint8_t> &b, size_t &at) {
        if (at + 2 > b.size()) return {};
        const size_t len = (static_cast<size_t>(b[at]) << 8) | b[at + 1];
        at += 2;
        if (at + len > b.size()) return {};
        std::string s(reinterpret_cast<const char *>(b.data() + at), len);
        at += len;
        return s;
    }
    static void encodePublish(const BrokerMsg &m, std::vector<uint8_t> &pkt) {
        std::vector<uint8_t> body;
        body.push_back(static_cast<uint8_t>(m.topic.size() >> 8));
        body.push_back(static_cast<uint8_t>(m.topic.size() & 0xFF));
        body.insert(body.end(), m.topic.begin(), m.topic.end());
        if (m.qos == 1) { body.push_back(static_cast<uint8_t>(m.pktId >> 8)); body.push_back(static_cast<uint8_t>(m.pktId & 0xFF)); }
        body.insert(body.end(), m.payload.begin(), m.payload.end());
        pkt.clear();
        pkt.push_back(static_cast<uint8_t>(0x30U | (m.dup ? 0x08U : 0U) | (m.qos << 1U) | (m.retain ? 1U : 0U)));
        size_t rem = body.size();
        do { uint8_t d = static_cast<uint8_t>(rem % 128U); rem /= 128U; if (rem) d |= 0x80U; pkt.push_back(d); } while (rem);
        pkt.insert(pkt.end(), body.begin(), body.end());
    }

    void handleClient(int cfd) {
        timeval tv{0, 50000};
        setsockopt(cfd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
        SSL *ssl = nullptr;
        if (useTls) {
            ssl = SSL_new(sctx_);
            SSL_set_fd(ssl, cfd);
            if (SSL_accept(ssl) != 1) { ++tlsFails; SSL_free(ssl); close(cfd); return; }
        }
        auto closeConn = [&]() { if (ssl) { SSL_shutdown(ssl); SSL_free(ssl); } close(cfd); };
        auto readPkt = [&](uint8_t &hdr, std::vector<uint8_t> &body) -> int {
            if (!(ssl && SSL_pending(ssl) > 0)) {
                pollfd p{cfd, POLLIN, 0};
                const int pr = poll(&p, 1, 20);
                if (pr == 0) return 0;
                if (pr < 0) return -1;
            }
            if (!rdExact(cfd, ssl, &hdr, 1)) return -1;
            size_t len = 0, mult = 1;
            for (int i = 0; i < 4; ++i) {
                uint8_t b = 0;
                if (!rdExact(cfd, ssl, &b, 1)) return -1;
                len += static_cast<size_t>(b & 0x7FU) * mult;
                if (!(b & 0x80U)) break;
                mult *= 128U;
            }
            body.resize(len);
            if (len > 0 && !rdExact(cfd, ssl, body.data(), len)) return -1;
            return 1;
        };

        uint8_t hdr = 0;
        std::vector<uint8_t> body;
        int rc = 0;
        for (int tries = 0; tries < 50 && !stopFlag && rc == 0; ++tries) rc = readPkt(hdr, body);
        if (rc <= 0 || (hdr & 0xF0U) != 0x10U || body.size() < 10) { closeConn(); return; }
        const uint8_t flags = body[7];
        size_t at = 10;
        (void)rdStr(body, at); // clientId
        std::string wt, wp, user, pass;
        if (flags & 0x04U) { wt = rdStr(body, at); wp = rdStr(body, at); }
        if (flags & 0x80U) user = rdStr(body, at);
        if (flags & 0x40U) pass = rdStr(body, at);
        const bool authOk = (wantUser.empty() || (user == wantUser && pass == wantPass));
        const uint8_t connack[4] = {0x20, 2, 0, static_cast<uint8_t>(authOk ? 0 : 5)};
        if (!rwAll(cfd, ssl, connack, 4) || !authOk) { closeConn(); return; }
        ++connections;
        { std::lock_guard<std::mutex> lk(mu); lastWillTopic = wt; lastWillPayload = wp; }

        while (!stopFlag) {
            if (forceDrop.exchange(false)) break;
            std::vector<BrokerMsg> toSend;
            { std::lock_guard<std::mutex> lk(mu); toSend.swap(outbound); }
            for (const auto &m : toSend) {
                std::vector<uint8_t> pkt;
                encodePublish(m, pkt);
                if (!rwAll(cfd, ssl, pkt.data(), pkt.size())) { closeConn(); return; }
            }
            const int r = readPkt(hdr, body);
            if (r == 0) continue;
            if (r < 0) break;
            const uint8_t type = hdr & 0xF0U;
            if (type == 0x80U && body.size() >= 5) { // SUBSCRIBE
                const uint16_t pid = static_cast<uint16_t>((body[0] << 8) | body[1]);
                size_t p = 2;
                const std::string filt = rdStr(body, p);
                { std::lock_guard<std::mutex> lk(mu); subscribed.push_back(filt); }
                const uint8_t ack[5] = {0x90, 3, static_cast<uint8_t>(pid >> 8), static_cast<uint8_t>(pid & 0xFF), 1};
                if (!rwAll(cfd, ssl, ack, 5)) break;
            } else if (type == 0xA0U && body.size() >= 4) { // UNSUBSCRIBE
                const uint16_t pid = static_cast<uint16_t>((body[0] << 8) | body[1]);
                size_t p = 2;
                const std::string filt = rdStr(body, p);
                { std::lock_guard<std::mutex> lk(mu); unsubscribed.push_back(filt); }
                const uint8_t ack[4] = {0xB0, 2, static_cast<uint8_t>(pid >> 8), static_cast<uint8_t>(pid & 0xFF)};
                if (!rwAll(cfd, ssl, ack, 4)) break;
            } else if (type == 0x30U && body.size() >= 2) { // PUBLISH
                size_t p = 0;
                const std::string tp = rdStr(body, p);
                const uint8_t qos = (hdr >> 1U) & 3U;
                uint16_t pid = 0;
                if (qos == 1 && p + 2 <= body.size()) { pid = static_cast<uint16_t>((body[p] << 8) | body[p + 1]); p += 2; }
                const std::string pl(reinterpret_cast<const char *>(body.data() + p), body.size() - p);
                { std::lock_guard<std::mutex> lk(mu); received.push_back({tp, pl, qos, (hdr & 1U) != 0U, false, pid}); }
                if (qos == 1) {
                    const uint8_t ack[4] = {0x40, 2, static_cast<uint8_t>(pid >> 8), static_cast<uint8_t>(pid & 0xFF)};
                    if (!rwAll(cfd, ssl, ack, 4)) break;
                }
            } else if (type == 0xC0U) { // PINGREQ
                ++pings;
                const uint8_t pong[2] = {0xD0, 0};
                if (!rwAll(cfd, ssl, pong, 2)) break;
            } else if (type == 0x40U && body.size() == 2) { // PUBACK
                ++pubacks;
            } else if (type == 0xE0U) { // DISCONNECT
                ++disconnects;
                break;
            }
        }
        closeConn();
    }

    void run() {
        while (!stopFlag) {
            pollfd p{lfd_, POLLIN, 0};
            if (poll(&p, 1, 25) <= 0) continue;
            const int cfd = acceptAtOnce(lfd_);
            if (cfd >= 0) handleClient(cfd);
        }
    }

    int lfd_ = -1;
    uint16_t port_ = 0;
    SSL_CTX *sctx_ = nullptr;
    std::thread th_;
};

} // namespace mqtttest
