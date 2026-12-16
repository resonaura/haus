/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Haus Native Core Node-API v8 Addon (packages/native/bindings/node/addon.cpp).
 * Exposes host-profile C++23 subsystems (StateCache + DeltaCodec, NetworkScheduler,
 * RecoveryFSM, CameraClassifier, mDNS Codec, and non-blocking async HTTP probe on libuv
 * worker threads) to Full Hub (NestJS) over a versioned ABI with opaque handles and
 * zero-copy TypedArray buffers.
 */

#include <node_api.h>

#include "haus/camera.h"
#include "haus/host/recovery.hpp"
#include "haus/host/state.hpp"
#include "haus/net/http.h"
#include "haus/net/mdns.h"
#include "scheduler.hpp"

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

namespace {

using namespace haus;
using namespace haus::node_bindings;

constexpr std::uint32_t kAbiVersion = 1U;

/* ---- State Cache + Delta Codec (haus::state::Host) ---- */

struct StateHandle {
    state::Host host;
    bool closed = false;
    explicit StateHandle(std::size_t endpoints) : host(endpoints) {}
};

void stateFinalize(napi_env, void *data, void *) { delete static_cast<StateHandle *>(data); }

StateHandle *unwrapState(napi_env env, napi_value val) {
    void *ptr = nullptr;
    if (napi_get_value_external(env, val, &ptr) != napi_ok || ptr == nullptr) {
        napi_throw_type_error(env, nullptr, "invalid state handle");
        return nullptr;
    }
    auto *h = static_cast<StateHandle *>(ptr);
    if (h->closed) {
        napi_throw_error(env, "ERR_CLOSED", "state handle is closed");
        return nullptr;
    }
    return h;
}

napi_value stateCreate(napi_env env, napi_callback_info info) {
    size_t argc = 1U;
    napi_value argv[1]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    uint32_t cap = 1024U;
    if (argc >= 1U) napi_get_value_uint32(env, argv[0], &cap);
    auto *h = new StateHandle(std::clamp<std::size_t>(cap, 8U, 65536U));
    napi_value ext = nullptr;
    if (napi_create_external(env, h, stateFinalize, nullptr, &ext) != napi_ok) {
        delete h;
        return nullptr;
    }
    return ext;
}

napi_value stateClose(napi_env env, napi_callback_info info) {
    size_t argc = 1U;
    napi_value argv[1]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    void *ptr = nullptr;
    if (argc >= 1U && napi_get_value_external(env, argv[0], &ptr) == napi_ok && ptr != nullptr) {
        auto *h = static_cast<StateHandle *>(ptr);
        if (!h->closed) {
            h->host.slots.clear();
            h->closed = true;
        }
    }
    napi_value u = nullptr;
    napi_get_undefined(env, &u);
    return u;
}

napi_value stateApplyBatch(napi_env env, napi_callback_info info) {
    size_t argc = 6U;
    napi_value argv[6]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 6U) return nullptr;
    auto *h = unwrapState(env, argv[0]);
    if (h == nullptr) return nullptr;
    napi_typedarray_type t1{}, t2{}, t3{}, t4{};
    size_t l1 = 0U, l2 = 0U, l3 = 0U, l4 = 0U;
    void *p1 = nullptr, *p2 = nullptr, *p3 = nullptr, *p4 = nullptr;
    napi_get_typedarray_info(env, argv[1], &t1, &l1, &p1, nullptr, nullptr);
    napi_get_typedarray_info(env, argv[2], &t2, &l2, &p2, nullptr, nullptr);
    napi_get_typedarray_info(env, argv[3], &t3, &l3, &p3, nullptr, nullptr);
    napi_get_typedarray_info(env, argv[4], &t4, &l4, &p4, nullptr, nullptr);
    double nowMs = 0.0;
    napi_get_value_double(env, argv[5], &nowMs);
    const size_t n = std::min({l1, l2, l3, l4});
    const auto *eps = static_cast<const std::uint32_t *>(p1);
    const auto *fields = static_cast<const std::uint8_t *>(p2);
    const auto *vals = static_cast<const std::int32_t *>(p3);
    const auto *edges = static_cast<const std::uint8_t *>(p4);
    std::uint32_t applied = 0U;
    for (size_t i = 0U; i < n; ++i) {
        if (state::apply(h->host, eps[i], fields[i], vals[i], edges[i] != 0U,
                         static_cast<std::uint64_t>(nowMs))) {
            ++applied;
        }
    }
    napi_value out = nullptr;
    napi_create_uint32(env, applied, &out);
    return out;
}

napi_value stateEncodeDelta(napi_env env, napi_callback_info info) {
    size_t argc = 1U;
    napi_value argv[1]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 1U) return nullptr;
    auto *h = unwrapState(env, argv[0]);
    if (h == nullptr) return nullptr;
    std::vector<std::uint8_t> scratch(std::max<std::size_t>(4096U, h->host.slots.size() * 48U));
    const std::size_t written = state::encode(h->host, scratch);
    void *data = nullptr;
    napi_value ab = nullptr, ta = nullptr;
    napi_create_arraybuffer(env, written, &data, &ab);
    if (written > 0U && data != nullptr) std::memcpy(data, scratch.data(), written);
    napi_create_typedarray(env, napi_uint8_array, written, ab, 0U, &ta);
    return ta;
}

napi_value stateDecodeDelta(napi_env env, napi_callback_info info) {
    size_t argc = 1U;
    napi_value argv[1]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 1U) return nullptr;
    void *ptr = nullptr;
    size_t len = 0U;
    napi_typedarray_type tt{};
    if (napi_get_typedarray_info(env, argv[0], &tt, &len, &ptr, nullptr, nullptr) != napi_ok || ptr == nullptr)
        return nullptr;
    std::vector<haus_decoded_delta_ep_t> eps(512U);
    auto decoded = state::decode(std::span<const std::uint8_t>(static_cast<const std::uint8_t *>(ptr), len), eps);
    if (!decoded.has_value()) {
        napi_value n = nullptr;
        napi_get_null(env, &n);
        return n;
    }
    napi_value obj = nullptr, arr = nullptr, v = nullptr;
    napi_create_object(env, &obj);
    napi_create_uint32(env, decoded->homeRevision, &v);
    napi_set_named_property(env, obj, "homeRevision", v);
    napi_create_array_with_length(env, decoded->endpoints, &arr);
    for (size_t i = 0U; i < decoded->endpoints; ++i) {
        napi_value item = nullptr, vals = nullptr;
        napi_create_object(env, &item);
        napi_create_uint32(env, eps[i].endpoint_id, &v);
        napi_set_named_property(env, item, "endpointId", v);
        napi_create_uint32(env, eps[i].ep_rev, &v);
        napi_set_named_property(env, item, "rev", v);
        napi_create_uint32(env, eps[i].changed_mask, &v);
        napi_set_named_property(env, item, "changedMask", v);
        napi_create_array_with_length(env, HAUS_STATE_FIELDS_PER_EP, &vals);
        for (size_t f = 0U; f < HAUS_STATE_FIELDS_PER_EP; ++f) {
            napi_create_int32(env, eps[i].values[f], &v);
            napi_set_element(env, vals, static_cast<uint32_t>(f), v);
        }
        napi_set_named_property(env, item, "values", vals);
        napi_set_element(env, arr, static_cast<uint32_t>(i), item);
    }
    napi_set_named_property(env, obj, "endpoints", arr);
    return obj;
}

napi_value stateStats(napi_env env, napi_callback_info info) {
    size_t argc = 1U;
    napi_value argv[1]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 1U) return nullptr;
    auto *h = unwrapState(env, argv[0]);
    if (h == nullptr) return nullptr;
    napi_value obj = nullptr, v = nullptr;
    napi_create_object(env, &obj);
    auto setU32 = [&](const char *k, std::uint32_t val) {
        napi_create_uint32(env, val, &v);
        napi_set_named_property(env, obj, k, v);
    };
    setU32("homeRevision", h->host.home_revision);
    setU32("deltaPacketsEmitted", h->host.delta_packets_emitted);
    setU32("skippedUnchanged", h->host.skipped_unchanged);
    setU32("rejectedStale", h->host.rejected_stale);
    setU32("edgeEventsPreserved", h->host.edge_events_preserved);
    return obj;
}

/* ---- Wi-Fi / Network Recovery FSM (haus::recovery::Host) ---- */

struct RecHandle {
    recovery::Host host;
    bool closed = false;
    RecHandle(std::size_t q, std::uint64_t now, std::uint32_t seed, bool prov)
        : host(q, recovery::Clock{now}, seed, prov) {}
};

void recFinalize(napi_env, void *data, void *) { delete static_cast<RecHandle *>(data); }

RecHandle *unwrapRec(napi_env env, napi_value val) {
    void *ptr = nullptr;
    if (napi_get_value_external(env, val, &ptr) != napi_ok || ptr == nullptr) return nullptr;
    auto *h = static_cast<RecHandle *>(ptr);
    return h->closed ? nullptr : h;
}

napi_value recCreate(napi_env env, napi_callback_info info) {
    size_t argc = 4U;
    napi_value argv[4]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    uint32_t q = 64U, seed = 1U;
    double nowMs = 0.0;
    bool prov = true;
    if (argc >= 1U) napi_get_value_uint32(env, argv[0], &q);
    if (argc >= 2U) napi_get_value_double(env, argv[1], &nowMs);
    if (argc >= 3U) napi_get_value_uint32(env, argv[2], &seed);
    if (argc >= 4U) napi_get_value_bool(env, argv[3], &prov);
    auto *h = new RecHandle(std::clamp<std::size_t>(q, 4U, 4096U), static_cast<std::uint64_t>(nowMs), seed, prov);
    napi_value ext = nullptr;
    napi_create_external(env, h, recFinalize, nullptr, &ext);
    return ext;
}

napi_value recClose(napi_env env, napi_callback_info info) {
    size_t argc = 1U;
    napi_value argv[1]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    void *ptr = nullptr;
    if (argc >= 1U && napi_get_value_external(env, argv[0], &ptr) == napi_ok && ptr != nullptr) {
        auto *h = static_cast<RecHandle *>(ptr);
        h->host.queue.clear();
        h->closed = true;
    }
    napi_value u = nullptr;
    napi_get_undefined(env, &u);
    return u;
}

napi_value recOnFailure(napi_env env, napi_callback_info info) {
    size_t argc = 3U;
    napi_value argv[3]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    auto *h = argc >= 3U ? unwrapRec(env, argv[0]) : nullptr;
    if (h == nullptr) return nullptr;
    uint32_t reason = 0U;
    double nowMs = 0.0;
    napi_get_value_uint32(env, argv[1], &reason);
    napi_get_value_double(env, argv[2], &nowMs);
    const auto d = recovery::onFailure(h->host, static_cast<haus_rec_reason_t>(reason),
                                       recovery::Clock{static_cast<std::uint64_t>(nowMs)});
    napi_value obj = nullptr, v = nullptr;
    napi_create_object(env, &obj);
    napi_create_string_utf8(env, haus_wifi_rec_state_name(d.state), NAPI_AUTO_LENGTH, &v);
    napi_set_named_property(env, obj, "state", v);
    napi_create_uint32(env, static_cast<uint32_t>(d.escalation), &v);
    napi_set_named_property(env, obj, "escalation", v);
    napi_create_uint32(env, d.next_retry_delay_ms, &v);
    napi_set_named_property(env, obj, "nextRetryDelayMs", v);
    napi_get_boolean(env, d.credentials_preserved, &v);
    napi_set_named_property(env, obj, "credentialsPreserved", v);
    return obj;
}

napi_value recOnGotIp(napi_env env, napi_callback_info info) {
    size_t argc = 3U;
    napi_value argv[3]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    auto *h = argc >= 3U ? unwrapRec(env, argv[0]) : nullptr;
    if (h == nullptr) return nullptr;
    double nowMs = 0.0;
    bool wan = true;
    napi_get_value_double(env, argv[1], &nowMs);
    napi_get_value_bool(env, argv[2], &wan);
    const auto st = recovery::onGotIp(h->host, wan);
    napi_value out = nullptr;
    napi_create_string_utf8(env, haus_wifi_rec_state_name(st), NAPI_AUTO_LENGTH, &out);
    return out;
}

/* ---- Camera Classifier & mDNS Codec ---- */

std::string getStr(napi_env env, napi_value v) {
    size_t len = 0U;
    if (napi_get_value_string_utf8(env, v, nullptr, 0U, &len) != napi_ok) return {};
    std::string s(len, '\0');
    napi_get_value_string_utf8(env, v, s.data(), len + 1U, &len);
    return s;
}

napi_value cameraClassifyAdvert(napi_env env, napi_callback_info info) {
    size_t argc = 3U;
    napi_value argv[3]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    const std::string svc = argc >= 1U ? getStr(env, argv[0]) : "";
    const std::string dt = argc >= 2U ? getStr(env, argv[1]) : "";
    const std::string ci = argc >= 3U ? getStr(env, argv[2]) : "";
    const std::uint32_t signals = haus_camera_classify_advert(svc.empty() ? nullptr : svc.c_str(),
                                                              dt.empty() ? nullptr : dt.c_str(),
                                                              ci.empty() ? nullptr : ci.c_str());
    napi_value out = nullptr;
    napi_create_uint32(env, signals, &out);
    return out;
}

napi_value mdnsBuildQuery(napi_env env, napi_callback_info info) {
    size_t argc = 2U;
    napi_value argv[2]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 1U) return nullptr;
    const std::string fqdn = getStr(env, argv[0]);
    uint32_t qtype = HAUS_DNS_TYPE_PTR;
    if (argc >= 2U) napi_get_value_uint32(env, argv[1], &qtype);
    std::uint8_t buf[256]{};
    const std::size_t n = haus_mdns_build_query(fqdn.c_str(), static_cast<uint16_t>(qtype), buf, sizeof buf);
    void *data = nullptr;
    napi_value ab = nullptr, ta = nullptr;
    napi_create_arraybuffer(env, n, &data, &ab);
    if (n > 0U && data != nullptr) std::memcpy(data, buf, n);
    napi_create_typedarray(env, napi_uint8_array, n, ab, 0U, &ta);
    return ta;
}

/* ---- Non-blocking Async HTTP Probe via libuv worker thread (§14.1) ---- */

struct ProbeWork {
    napi_async_work work = nullptr;
    napi_deferred deferred = nullptr;
    haus_net_addr_t addr{};
    std::string path;
    std::uint32_t timeoutMs = 2000U;
    bool allowLoopback = false;
    bool ok = false;
    int statusCode = 0;
    std::string body;
};

void probeExecute(napi_env, void *data) {
    auto *w = static_cast<ProbeWork *>(data);
    haus_net_policy_t pol{};
    haus_net_policy_default(&pol);
    pol.allow_loopback = w->allowLoopback;
    haus_http_response_t resp{};
    w->ok = haus_http_request(&pol, &w->addr, "GET", w->path.c_str(), nullptr, nullptr, 0U, nullptr, w->timeoutMs,
                              &resp);
    if (w->ok) {
        w->statusCode = resp.status_code;
        w->body.assign(resp.body, resp.body_len);
    }
}

void probeComplete(napi_env env, napi_status, void *data) {
    auto *w = static_cast<ProbeWork *>(data);
    napi_value obj = nullptr, v = nullptr;
    napi_create_object(env, &obj);
    napi_get_boolean(env, w->ok, &v);
    napi_set_named_property(env, obj, "ok", v);
    napi_create_int32(env, w->statusCode, &v);
    napi_set_named_property(env, obj, "statusCode", v);
    napi_create_string_utf8(env, w->body.c_str(), w->body.size(), &v);
    napi_set_named_property(env, obj, "body", v);
    napi_resolve_deferred(env, w->deferred, obj);
    napi_delete_async_work(env, w->work);
    delete w;
}

napi_value probeHttpAsync(napi_env env, napi_callback_info info) {
    size_t argc = 5U;
    napi_value argv[5]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 3U) return nullptr;
    const std::string ip = getStr(env, argv[0]);
    uint32_t port = 80U, timeoutMs = 2000U;
    bool allowLoopback = false;
    napi_get_value_uint32(env, argv[1], &port);
    const std::string path = getStr(env, argv[2]);
    if (argc >= 4U) napi_get_value_uint32(env, argv[3], &timeoutMs);
    if (argc >= 5U) napi_get_value_bool(env, argv[4], &allowLoopback);

    unsigned a = 0U, b = 0U, c = 0U, d = 0U;
    if (std::sscanf(ip.c_str(), "%u.%u.%u.%u", &a, &b, &c, &d) != 4 || a > 255 || b > 255 || c > 255 || d > 255) {
        napi_throw_type_error(env, nullptr, "invalid IPv4 address");
        return nullptr;
    }
    auto *w = new ProbeWork{};
    w->addr = haus_addr_ipv4(static_cast<uint8_t>(a), static_cast<uint8_t>(b), static_cast<uint8_t>(c),
                             static_cast<uint8_t>(d), static_cast<uint16_t>(port));
    w->path = path;
    w->timeoutMs = timeoutMs;
    w->allowLoopback = allowLoopback;

    napi_value promise = nullptr, name = nullptr;
    napi_create_promise(env, &w->deferred, &promise);
    napi_create_string_utf8(env, "haus_probe_http", NAPI_AUTO_LENGTH, &name);
    napi_create_async_work(env, nullptr, name, probeExecute, probeComplete, w, &w->work);
    napi_queue_async_work(env, w->work);
    return promise;
}

} // namespace

NAPI_MODULE_INIT() {
    napi_value ver = nullptr;
    napi_create_uint32(env, kAbiVersion, &ver);
    napi_set_named_property(env, exports, "abiVersion", ver);

    const napi_property_descriptor props[] = {
        {"stateCreate", nullptr, stateCreate, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"stateClose", nullptr, stateClose, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"stateApplyBatch", nullptr, stateApplyBatch, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"stateEncodeDelta", nullptr, stateEncodeDelta, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"stateDecodeDelta", nullptr, stateDecodeDelta, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"stateStats", nullptr, stateStats, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"schedulerCreate", nullptr, napiSchedulerCreate, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"schedulerClose", nullptr, napiSchedulerClose, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"schedulerSetWan", nullptr, napiSchedulerSetWan, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"schedulerSetDegrade", nullptr, napiSchedulerSetDegrade, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"schedulerRegisterPoll", nullptr, napiSchedulerRegisterPoll, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"schedulerNotifyCommand", nullptr, napiSchedulerNotifyCommand, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"schedulerNotifyUi", nullptr, napiSchedulerNotifyUi, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"schedulerRecordResult", nullptr, napiSchedulerRecordResult, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"schedulerCollectDue", nullptr, napiSchedulerCollectDue, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"schedulerStats", nullptr, napiSchedulerStats, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"recoveryCreate", nullptr, recCreate, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"recoveryClose", nullptr, recClose, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"recoveryOnFailure", nullptr, recOnFailure, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"recoveryOnGotIp", nullptr, recOnGotIp, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"cameraClassifyAdvert", nullptr, cameraClassifyAdvert, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"mdnsBuildQuery", nullptr, mdnsBuildQuery, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"probeHttpAsync", nullptr, probeHttpAsync, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    napi_define_properties(env, exports, sizeof props / sizeof props[0], props);
    return exports;
}
