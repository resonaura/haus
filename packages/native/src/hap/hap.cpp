/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI of the HomeKit Accessory Protocol (HAP over IP) controller: discovery advertisements,
 * persistent identity and peer records, Pair Setup, Pair Verify, encrypted sessions, streaming
 * accessory database, characteristic reads/writes/subscriptions/notifications, and admin pairing
 * management over caller-supplied buffers.
 */

#include "haus/net/hap.h"

#include "haus/camera.hpp"
#include "haus/crypto/pairing.h"
#include "haus/crypto/secure.hpp"
#include "haus/net/hap/abi.hpp"
#include "haus/net/hap/characteristics.hpp"
#include "haus/net/hap/database.hpp"
#include "haus/net/hap/discovery.hpp"
#include "haus/net/hap/record.hpp"
#include "haus/net/hap/session.hpp"
#include "haus/net/hap/setup.hpp"
#include "haus/net/hap/verify.hpp"
#include "haus/net/http.h"
#include "haus/platform/crypto.h"
#include "haus/platform/net.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <new>
#include <optional>
#include <span>
#include <string_view>

namespace {

using namespace haus::hap;

inline constexpr std::uint32_t kSessionMagic = 0x48415053U; // "HAPS"
inline constexpr std::uint32_t kHapTimeoutMs = 5000U;
inline constexpr std::size_t kReaderBuffer = 1664U;
inline constexpr std::size_t kDatabaseMaxBody = 256U * 1024U;

static_assert(sizeof(PairingWork) <= HAUS_HAP_WORK_BYTES);
static_assert(alignof(PairingWork) == 1U);
static_assert(record::kMax <= HAUS_HAP_RECORD_MAX);

static_assert(SetupCode::from("031-45-154").has_value() && SetupCode::from("03145154").has_value() &&
              !SetupCode::from("031-45-15").has_value());
static_assert([] {
    detail::Head a{}, b{}, c{};
    return detail::parseHead("HTTP/1.1 200 OK\r\nContent-Length: 42", 1024U, a) &&
           a.kind == MessageKind::Response && a.status == 200U && a.sized && a.length == 42U &&
           detail::parseHead("EVENT/1.0 200 OK\r\nTransfer-Encoding: chunked", 1024U, b) &&
           b.kind == MessageKind::Event && b.status == 200U && b.chunked &&
           !detail::parseHead("HTTP/1.1 200 OK\r\nContent-Length: 4\r\nTransfer-Encoding: chunked", 1024U, c);
}());

struct TcpStream {
    haus_socket_t fd = HAUS_INVALID_SOCKET;
    bool sendAll(std::span<const std::uint8_t> data) {
        return data.empty() || (haus_socket_valid(fd) && haus_net_send_all(fd, nullptr, data.data(), data.size()));
    }
    int recvSome(std::span<std::uint8_t> out) {
        return (!haus_socket_valid(fd) || out.empty()) ? -1 : haus_net_recv_some(fd, nullptr, out.data(), out.size());
    }
};

struct SessionState {
    std::uint32_t magic = kSessionMagic;
    TcpStream tcp;
    Session<TcpStream> session;
    std::array<std::uint8_t, kReaderBuffer> buf{};
    Reader reader;
    abi::Host host{};
    haus_hap_item_fn onEvent = nullptr;
    void *eventCtx = nullptr;

    SessionState(haus_socket_t fd, const Keys &keys, const abi::Host &h, haus_hap_item_fn fn, void *ctx)
        : tcp{fd}, session(tcp, keys), reader(buf), host(h), onEvent(fn), eventCtx(ctx) {}
};

static_assert(sizeof(SessionState) <= HAUS_HAP_SESSION_BYTES);
static_assert(alignof(SessionState) <= alignof(haus_hap_session_t));

struct WorkGuard {
    std::uint8_t *ptr;
    std::size_t len;
    ~WorkGuard() {
        if (ptr != nullptr && len > 0U) haus::crypto::zeroize(std::span<std::uint8_t>(ptr, len));
    }
};

struct IdentGuard {
    Identity &id;
    ~IdentGuard() { haus::crypto::zeroize(id); }
};

struct FdGuard {
    haus_socket_t fd = HAUS_INVALID_SOCKET;
    ~FdGuard() {
        if (haus_socket_valid(fd)) haus_platform_close(fd);
    }
    haus_socket_t release() {
        const haus_socket_t out = fd;
        fd = HAUS_INVALID_SOCKET;
        return out;
    }
};

bool failFault(haus_hap_error_t *err, haus_hap_fault_t fault) {
    abi::report(err, fault);
    return false;
}

SessionState *stateOf(haus_hap_session_t *s) {
    if (s == nullptr) return nullptr;
    auto *st = reinterpret_cast<SessionState *>(s->opaque);
    return st->magic == kSessionMagic ? st : nullptr;
}

const SessionState *stateOf(const haus_hap_session_t *s) {
    if (s == nullptr) return nullptr;
    const auto *st = reinterpret_cast<const SessionState *>(s->opaque);
    return st->magic == kSessionMagic ? st : nullptr;
}

SessionState *active(haus_hap_session_t *s, haus_hap_error_t *err) {
    if (s == nullptr) {
        abi::report(err, HAUS_HAP_INPUT);
        return nullptr;
    }
    SessionState *st = stateOf(s);
    if (st == nullptr || !st->session.alive()) {
        abi::report(err, HAUS_HAP_TRANSPORT);
        return nullptr;
    }
    return st;
}

void drop(SessionState &st) {
    st.session.end();
    if (haus_socket_valid(st.tcp.fd)) {
        haus_platform_close(st.tcp.fd);
        st.tcp.fd = HAUS_INVALID_SOCKET;
    }
}

template <class T> bool finishSession(SessionState &st, const Result<T> &r, haus_hap_error_t *err) {
    if (!r && (r.error().fault == Fault::Transport || r.error().fault == Fault::Malformed)) drop(st);
    return abi::done(r, err);
}

struct ItemSink {
    haus_hap_item_fn fn = nullptr;
    void *ctx = nullptr;
    void operator()(const Item &item) const { if (fn != nullptr) fn(ctx, &item); }
};

ItemSink eventSink(SessionState &st) { return ItemSink{st.onEvent, st.eventCtx}; }

/** Parses an EVENT/1.0 JSON body interleaved before a /pairings answer. */
bool dispatchEventBody(SessionState &st, std::span<const std::uint8_t> body) {
    ItemSink sink = eventSink(st);
    Items<ItemSink> items(sink);
    haus::json::Reader<> jr;
    const auto fed = jr.feed(body, items);
    if (fed == haus::json::Status::Malformed || fed == haus::json::Status::TooDeep) return false;
    return jr.finish(items) == haus::json::Status::Done && items.ok();
}

struct PairingEventSink {
    SessionState *st;
    bool operator()(std::span<const std::uint8_t> body) const { return dispatchEventBody(*st, body); }
};

struct PutCapture {
    std::uint64_t aid, iid;
    bool seen = false;
    std::int32_t itemStatus = status::kMissing;
    static void onItem(void *ctx, const haus_hap_item_t *it) {
        auto *cap = static_cast<PutCapture *>(ctx);
        if (it->aid == cap->aid && it->iid == cap->iid) { cap->seen = true; cap->itemStatus = it->status; }
    }
};

bool isCameraAdvert(const haus_hap_advert_t &ad) {
    if (ad.camera) return true;
    for (const std::uint32_t c : haus::camera::kCategories)
        if (ad.category == c) return true;
    return false;
}

haus_socket_t openHapSocket(const haus_net_policy_t *policy, const haus_net_addr_t *addr, haus_hap_error_t *err) {
    if (!haus_net_policy_check(policy, addr, HAUS_NET_CAP_HAP)) { abi::report(err, HAUS_HAP_POLICY); return HAUS_INVALID_SOCKET; }
    const haus_socket_t fd = haus_net_tcp_connect(policy, addr, HAUS_NET_CAP_HAP, kHapTimeoutMs);
    if (!haus_socket_valid(fd)) abi::report(err, HAUS_HAP_TRANSPORT);
    return fd;
}

bool putOne(haus_hap_session_t *s, uint64_t aid, uint64_t iid, const haus_hap_value_t *value, std::optional<bool> ev,
            haus_hap_error_t *err) {
    SessionState *st = active(s, err);
    if (st == nullptr) return false;
    const bool large = value != nullptr && value->kind == HAUS_HAP_VALUE_STRING && value->text_len > 64U;
    std::array<char, 192> smallBody{};
    char *heapBody = large ? static_cast<char *>(std::malloc(1024U)) : nullptr;
    if (large && heapBody == nullptr) return failFault(err, HAUS_HAP_TRANSPORT);
    const std::span<char> buf = large ? std::span<char>(heapBody, 1024U) : std::span<char>(smallBody);
    const std::size_t n = writeBody(aid, iid, value, ev, buf);
    if (n == 0U) { std::free(heapBody); return failFault(err, HAUS_HAP_INPUT); }
    PutCapture cap{aid, iid, false, status::kMissing};
    const auto r = exchange(st->session, st->reader, "PUT", "/characteristics", st->host.view(),
                            std::span<const char>(buf.data(), n), ItemSink{PutCapture::onItem, &cap}, eventSink(*st));
    std::free(heapBody);
    if (!r) return finishSession(*st, r, err);
    if (*r == 204U) { abi::report(err, HAUS_HAP_OK); return true; }
    if (!cap.seen) { abi::report(err, Error{Fault::Malformed, 0U, *r, 0U, status::kMissing}); return false; }
    if (cap.itemStatus != status::kSuccess) {
        abi::report(err, Error{Fault::Accessory, 0U, *r, 0U, cap.itemStatus});
        return false;
    }
    abi::report(err, HAUS_HAP_OK);
    return true;
}

} // namespace

extern "C" {

bool haus_hap_identity_create(const char *id, haus_hap_identity_t *out) {
    if (id == nullptr || out == nullptr) return false;
    std::memset(out, 0, sizeof *out);
    const std::size_t len = strnlen(id, HAUS_HAP_ID_MAX + 1U);
    const auto parsed = len <= HAUS_HAP_ID_MAX ? Id::from(std::string_view(id, len)) : std::nullopt;
    if (!parsed) return false;
    if (!haus_hap_ed25519_keygen(out->seed, out->pub)) {
        haus::crypto::zeroize(*out);
        return false;
    }
    abi::copyId(*parsed, out->id);
    return true;
}

size_t haus_hap_identity_encode(const haus_hap_identity_t *in, uint8_t *out, size_t cap) {
    if (in == nullptr || out == nullptr) return 0U;
    auto me = abi::identityOf(*in);
    if (!me) return 0U;
    IdentGuard guard{*me};
    return record::encode(*me, std::span<std::uint8_t>(out, cap));
}

bool haus_hap_identity_decode(const uint8_t *in, size_t len, haus_hap_identity_t *out) {
    if (out == nullptr || (in == nullptr && len > 0U)) return false;
    std::memset(out, 0, sizeof *out);
    auto me = record::identity(std::span<const std::uint8_t>(in, len));
    if (!me) return false;
    IdentGuard guard{*me};
    std::array<std::uint8_t, 32> derived{};
    if (!haus_platform_ed25519_public(derived.data(), me->seed.data()) || !haus::crypto::equal(derived, me->pub))
        return false;
    abi::copyId(me->id, out->id);
    std::memcpy(out->seed, me->seed.data(), 32U);
    std::memcpy(out->pub, me->pub.data(), 32U);
    return true;
}

size_t haus_hap_peer_encode(const haus_hap_peer_t *in, uint8_t *out, size_t cap) {
    if (in == nullptr || out == nullptr) return 0U;
    const auto peer = abi::peerOf(*in);
    return peer ? record::encode(*peer, std::span<std::uint8_t>(out, cap)) : 0U;
}

bool haus_hap_peer_decode(const uint8_t *in, size_t len, haus_hap_peer_t *out) {
    if (out == nullptr || (in == nullptr && len > 0U)) return false;
    std::memset(out, 0, sizeof *out);
    const auto peer = record::accessory(std::span<const std::uint8_t>(in, len));
    if (!peer) return false;
    abi::peerOut(*peer, *out);
    return true;
}

bool haus_hap_advert_read(const haus_mdns_service_t *svc, haus_hap_advert_t *out) {
    if (svc == nullptr || out == nullptr) return false;
    std::memset(out, 0, sizeof *out);
    const auto lookup = [&](const char *key) -> std::optional<std::string_view> {
        const char *v = haus_mdns_txt_find(svc, key);
        return v != nullptr ? std::optional<std::string_view>(v) : std::nullopt;
    };
    const auto ad = advert(lookup);
    if (!ad) return false;
    abi::copyId(ad->id, out->id);
    out->config_number = ad->configNumber;
    out->state_number = ad->stateNumber;
    out->category = ad->category;
    out->features = ad->features;
    out->status_flags = ad->status;
    out->paired = ad->paired();
    out->hardware_auth = ad->hardwareAuth();
    out->camera = ad->camera();
    return true;
}

bool haus_hap_pair_setup(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const haus_hap_identity_t *me,
                         const char *setup_code, const haus_hap_advert_t *advert, void *work, size_t work_len,
                         haus_hap_peer_t *out, haus_hap_error_t *err) {
    if (out != nullptr) std::memset(out, 0, sizeof *out);
    if (policy == nullptr || addr == nullptr || me == nullptr || setup_code == nullptr || work == nullptr ||
        work_len < sizeof(PairingWork) || out == nullptr || addr->port == 0U)
        return failFault(err, HAUS_HAP_INPUT);
    auto code = SetupCode::from(std::string_view(setup_code, strnlen(setup_code, 16U)));
    struct CodeGuard {
        std::optional<SetupCode> &c;
        ~CodeGuard() {
            if (c) haus::crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(&*c), sizeof(*c)));
        }
    } codeGuard{code};
    auto ident = abi::identityOf(*me);
    const auto host = abi::hostOf(*addr);
    if (!code || !ident || !host) {
        if (ident) haus::crypto::zeroize(*ident);
        return failFault(err, HAUS_HAP_INPUT);
    }
    IdentGuard identGuard{*ident};
    SetupOptions opt{host->view(), false, std::nullopt};
    if (advert != nullptr) {
        if (isCameraAdvert(*advert)) return failFault(err, HAUS_HAP_CAMERA);
        const auto expect = abi::idOf(advert->id);
        if (!expect) return failFault(err, HAUS_HAP_INPUT);
        opt.expect = *expect;
        opt.withAuth = advert->hardware_auth;
    }
    FdGuard sock{openHapSocket(policy, addr, err)};
    if (!haus_socket_valid(sock.fd)) return false;
    auto *raw = static_cast<std::uint8_t *>(work);
    std::memset(raw, 0, sizeof(PairingWork));
    WorkGuard workGuard{raw, sizeof(PairingWork)};
    auto *pw = ::new (work) PairingWork{};
    TcpStream tcp{sock.fd};
    const auto res = pairSetup(tcp, *ident, *code, opt, *pw);
    if (!res) {
        abi::report(err, res.error());
        return false;
    }
    abi::peerOut(*res, *out);
    abi::report(err, HAUS_HAP_OK);
    return true;
}

bool haus_hap_pair_verify(const haus_net_policy_t *policy, const haus_net_addr_t *addr, const haus_hap_identity_t *me,
                          const haus_hap_peer_t *peer, void *work, size_t work_len, haus_hap_item_fn on_event,
                          void *event_ctx, haus_hap_session_t *out, haus_hap_error_t *err) {
    if (out != nullptr) std::memset(out, 0, sizeof *out);
    if (policy == nullptr || addr == nullptr || me == nullptr || peer == nullptr || work == nullptr ||
        work_len < sizeof(PairingWork) || out == nullptr || addr->port == 0U)
        return failFault(err, HAUS_HAP_INPUT);
    auto ident = abi::identityOf(*me);
    const auto target = abi::peerOf(*peer);
    const auto host = abi::hostOf(*addr);
    if (!ident || !target || !host) {
        if (ident) haus::crypto::zeroize(*ident);
        return failFault(err, HAUS_HAP_INPUT);
    }
    IdentGuard identGuard{*ident};
    FdGuard sock{openHapSocket(policy, addr, err)};
    if (!haus_socket_valid(sock.fd)) return false;
    auto *raw = static_cast<std::uint8_t *>(work);
    std::memset(raw, 0, sizeof(PairingWork));
    WorkGuard workGuard{raw, sizeof(PairingWork)};
    auto *pw = ::new (work) PairingWork{};
    TcpStream tcp{sock.fd};
    auto res = pairVerify(tcp, *ident, *target, host->view(), *pw);
    if (!res) {
        abi::report(err, res.error());
        return false;
    }
    Keys keys = *res;
    haus::crypto::zeroize(*res);
    ::new (out->opaque) SessionState(sock.release(), keys, *host, on_event, event_ctx);
    haus::crypto::zeroize(keys);
    abi::report(err, HAUS_HAP_OK);
    return true;
}

bool haus_hap_session_alive(const haus_hap_session_t *s) {
    const SessionState *st = stateOf(s);
    return st != nullptr && st->session.alive();
}
bool haus_hap_session_has_pending(const haus_hap_session_t *s) {
    const SessionState *st = stateOf(s);
    return st != nullptr && st->session.alive() && (st->reader.pending() > 0U || st->session.buffered());
}
void haus_hap_session_set_event_cb(haus_hap_session_t *s, haus_hap_item_fn on_event, void *event_ctx) {
    if (SessionState *st = stateOf(s)) { st->onEvent = on_event; st->eventCtx = event_ctx; }
}
void haus_hap_session_close(haus_hap_session_t *s) {
    SessionState *st = stateOf(s);
    if (st == nullptr) return;
    drop(*st);
    st->~SessionState();
    haus::crypto::zeroize(std::span<std::uint8_t>(s->opaque));
}

bool haus_hap_accessories(haus_hap_session_t *s, haus_hap_characteristic_t *table, size_t cap, size_t *count,
                          haus_hap_census_t *census, haus_hap_error_t *err) {
    if (count != nullptr) *count = 0U;
    if (census != nullptr) *census = haus_hap_census_t{};
    if (cap > 0U && table == nullptr) return failFault(err, HAUS_HAP_INPUT);
    SessionState *st = active(s, err);
    if (st == nullptr) return false;
    Database db(std::span<Characteristic>(table, cap));
    const auto r = accessories(st->session, st->reader, st->host.view(), db, eventSink(*st), kDatabaseMaxBody);
    if (!finishSession(*st, r, err)) return false;
    if (count != nullptr) *count = db.kept().size();
    if (census != nullptr) *census = db.census();
    return true;
}

bool haus_hap_read(haus_hap_session_t *s, const uint64_t (*ids)[2], size_t count, haus_hap_item_fn fn, void *ctx,
                   haus_hap_error_t *err) {
    SessionState *st = active(s, err);
    if (st == nullptr) return false;
    if (ids == nullptr || count == 0U || fn == nullptr) return failFault(err, HAUS_HAP_INPUT);
    const bool large = count > 8U;
    std::array<char, 128> smallPath{};
    char *heapPath = large ? static_cast<char *>(std::malloc(512U)) : nullptr;
    if (large && heapPath == nullptr) return failFault(err, HAUS_HAP_TRANSPORT);
    const std::span<char> pathBuf = large ? std::span<char>(heapPath, 512U) : std::span<char>(smallPath);
    const std::size_t pathLen = readPath(
        count, [&](std::size_t i) -> std::pair<std::uint64_t, std::uint64_t> { return {ids[i][0], ids[i][1]}; },
        pathBuf);
    if (pathLen == 0U) { std::free(heapPath); return failFault(err, HAUS_HAP_INPUT); }
    const auto r = exchange(st->session, st->reader, "GET", std::string_view(pathBuf.data(), pathLen), st->host.view(), {},
                            ItemSink{fn, ctx}, eventSink(*st));
    std::free(heapPath);
    if (!r) return finishSession(*st, r, err);
    if (*r == 204U) { drop(*st); return failFault(err, HAUS_HAP_MALFORMED); }
    abi::report(err, HAUS_HAP_OK);
    return true;
}

bool haus_hap_write(haus_hap_session_t *s, uint64_t aid, uint64_t iid, const haus_hap_value_t *v, haus_hap_error_t *e) {
    return v != nullptr ? putOne(s, aid, iid, v, std::nullopt, e) : failFault(e, HAUS_HAP_INPUT);
}
bool haus_hap_subscribe(haus_hap_session_t *s, uint64_t aid, uint64_t iid, bool en, haus_hap_error_t *e) {
    return putOne(s, aid, iid, nullptr, en, e);
}
bool haus_hap_poll_event(haus_hap_session_t *s, uint32_t timeout_ms, haus_hap_error_t *err) {
    SessionState *st = active(s, err);
    if (st == nullptr) return false;
    if (st->reader.pending() == 0U && !st->session.buffered()) {
        const int ready = haus_platform_wait_readable(st->tcp.fd, timeout_ms);
        if (ready == 0) return failFault(err, HAUS_HAP_IDLE);
        if (ready < 0) { drop(*st); return failFault(err, HAUS_HAP_TRANSPORT); }
    }
    return finishSession(*st, nextEvent(st->session, st->reader, eventSink(*st)), err);
}
bool haus_hap_pairing_add(haus_hap_session_t *s, const haus_hap_peer_t *peer, haus_hap_error_t *err) {
    SessionState *st = active(s, err);
    if (st == nullptr) return false;
    const auto p = peer != nullptr ? abi::peerOf(*peer) : std::nullopt;
    if (!p) return failFault(err, HAUS_HAP_INPUT);
    std::array<std::uint8_t, 192> req{};
    return finishSession(*st, addPairing(st->session, st->reader, *p, st->host.view(), req, PairingEventSink{st}), err);
}
bool haus_hap_pairing_remove(haus_hap_session_t *s, const char *id, haus_hap_error_t *err) {
    SessionState *st = active(s, err);
    if (st == nullptr) return false;
    const std::size_t len = id != nullptr ? strnlen(id, HAUS_HAP_ID_MAX + 1U) : HAUS_HAP_ID_MAX + 1U;
    const auto parsed = len <= HAUS_HAP_ID_MAX ? Id::from(std::string_view(id, len)) : std::nullopt;
    if (!parsed) return failFault(err, HAUS_HAP_INPUT);
    std::array<std::uint8_t, 128> req{};
    return finishSession(*st, removePairing(st->session, st->reader, *parsed, st->host.view(), req, PairingEventSink{st}), err);
}

bool haus_hap_pairing_list(haus_hap_session_t *s, haus_hap_peer_t *out, size_t cap, size_t *count,
                           haus_hap_error_t *err) {
    if (count != nullptr) *count = 0U;
    SessionState *st = active(s, err);
    if (st == nullptr) return false;
    if (cap > 0U && out == nullptr) return failFault(err, HAUS_HAP_INPUT);
    std::size_t written = 0U;
    bool overflow = false;
    const auto onPeer = [&](const Peer &p) {
        if (written < cap) abi::peerOut(p, out[written]);
        else overflow = true;
        ++written;
    };
    std::array<std::uint8_t, 32> req{};
    const auto r = listPairings(st->session, st->reader, st->host.view(), req, onPeer, PairingEventSink{st});
    if (!finishSession(*st, r, err)) return false;
    if (count != nullptr) *count = *r;
    return overflow ? failFault(err, HAUS_HAP_INPUT) : true;
}

} // extern "C"
