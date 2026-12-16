/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Node-API bindings for Wi-Fi/Network Recovery FSM (haus/host/recovery.hpp). */

#pragma once

#include <node_api.h>

#include "haus/host/recovery.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace haus::node_bindings {

struct RecHandle {
    recovery::Host host;
    bool closed = false;
    RecHandle(std::size_t q, std::uint64_t now, std::uint32_t seed, bool prov)
        : host(q, recovery::Clock{now}, seed, prov) {}
};

inline void recFinalize(napi_env, void *data, void *) { delete static_cast<RecHandle *>(data); }

inline RecHandle *unwrapRec(napi_env env, napi_value val) {
    void *ptr = nullptr;
    if (napi_get_value_external(env, val, &ptr) != napi_ok || ptr == nullptr) {
        napi_throw_type_error(env, nullptr, "invalid recovery handle");
        return nullptr;
    }
    auto *h = static_cast<RecHandle *>(ptr);
    if (h->closed) {
        napi_throw_error(env, "ERR_CLOSED", "recovery handle is closed");
        return nullptr;
    }
    return h;
}

inline napi_value napiRecCreate(napi_env env, napi_callback_info info) {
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
    if (!std::isfinite(nowMs) || nowMs < 0.0) {
        napi_throw_type_error(env, nullptr, "nowMs must be finite and non-negative");
        return nullptr;
    }
    auto *h = new RecHandle(std::clamp<std::size_t>(q, 4U, 4096U), static_cast<std::uint64_t>(nowMs), seed, prov);
    napi_value ext = nullptr;
    if (napi_create_external(env, h, recFinalize, nullptr, &ext) != napi_ok) {
        delete h;
        return nullptr;
    }
    return ext;
}

inline napi_value napiRecClose(napi_env env, napi_callback_info info) {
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

inline napi_value napiRecOnFailure(napi_env env, napi_callback_info info) {
    size_t argc = 3U;
    napi_value argv[3]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    auto *h = argc >= 3U ? unwrapRec(env, argv[0]) : nullptr;
    if (h == nullptr) return nullptr;
    uint32_t reason = 0U;
    double nowMs = 0.0;
    if (napi_get_value_uint32(env, argv[1], &reason) != napi_ok ||
        napi_get_value_double(env, argv[2], &nowMs) != napi_ok || !std::isfinite(nowMs) || nowMs < 0.0) {
        napi_throw_type_error(env, nullptr, "invalid recovery onFailure args");
        return nullptr;
    }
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

inline napi_value napiRecOnGotIp(napi_env env, napi_callback_info info) {
    size_t argc = 3U;
    napi_value argv[3]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    auto *h = argc >= 3U ? unwrapRec(env, argv[0]) : nullptr;
    if (h == nullptr) return nullptr;
    double nowMs = 0.0;
    bool wan = true;
    if (napi_get_value_double(env, argv[1], &nowMs) != napi_ok ||
        napi_get_value_bool(env, argv[2], &wan) != napi_ok || !std::isfinite(nowMs) || nowMs < 0.0) {
        napi_throw_type_error(env, nullptr, "invalid recovery onGotIp args");
        return nullptr;
    }
    const auto st = recovery::onGotIp(h->host, wan);
    napi_value out = nullptr;
    napi_create_string_utf8(env, haus_wifi_rec_state_name(st), NAPI_AUTO_LENGTH, &out);
    return out;
}

} // namespace haus::node_bindings
