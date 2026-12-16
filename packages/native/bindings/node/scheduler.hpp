/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Node-API bindings for the host-profile Network Scheduler (haus/host/scheduler.hpp).
 * Uses opaque external handles with GC finalizers + explicit close(), and TypedArrays for
 * zero-allocation batched poll collection.
 */

#pragma once

#include <node_api.h>

#include "haus/host/scheduler.hpp"

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <vector>

namespace haus::node_bindings {

struct SchedHandle {
    scheduler::Host host;
    bool closed = false;
    explicit SchedHandle(const scheduler::Capacity &cap) : host(cap) {}
};

inline void schedFinalize(napi_env, void *data, void *) {
    delete static_cast<SchedHandle *>(data);
}

inline SchedHandle *unwrapSched(napi_env env, napi_value val) {
    void *ptr = nullptr;
    if (napi_get_value_external(env, val, &ptr) != napi_ok || ptr == nullptr) {
        napi_throw_type_error(env, nullptr, "invalid scheduler handle");
        return nullptr;
    }
    auto *h = static_cast<SchedHandle *>(ptr);
    if (h->closed) {
        napi_throw_error(env, "ERR_CLOSED", "scheduler handle is closed");
        return nullptr;
    }
    return h;
}

inline napi_value napiSchedulerCreate(napi_env env, napi_callback_info info) {
    size_t argc = 2U;
    napi_value argv[2]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    uint32_t taskCap = 512U, pollCap = 512U;
    if (argc >= 1U) napi_get_value_uint32(env, argv[0], &taskCap);
    if (argc >= 2U) napi_get_value_uint32(env, argv[1], &pollCap);
    scheduler::Capacity cap{};
    cap.tasks = std::clamp<std::size_t>(taskCap, 8U, 65536U);
    cap.polls = std::clamp<std::size_t>(pollCap, 8U, 65536U);
    cap.lanes = {16U, 8U, 8U, 8U, 8U, 4U};
    auto *h = new SchedHandle(cap);
    napi_value ext = nullptr;
    if (napi_create_external(env, h, schedFinalize, nullptr, &ext) != napi_ok) {
        delete h;
        return nullptr;
    }
    return ext;
}

inline napi_value napiSchedulerClose(napi_env env, napi_callback_info info) {
    size_t argc = 1U;
    napi_value argv[1]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    void *ptr = nullptr;
    if (argc >= 1U && napi_get_value_external(env, argv[0], &ptr) == napi_ok && ptr != nullptr) {
        auto *h = static_cast<SchedHandle *>(ptr);
        if (!h->closed) {
            h->host.tasks.clear();
            h->host.polls.clear();
            h->closed = true;
        }
    }
    napi_value undef = nullptr;
    napi_get_undefined(env, &undef);
    return undef;
}

inline napi_value napiSchedulerSetWan(napi_env env, napi_callback_info info) {
    size_t argc = 2U;
    napi_value argv[2]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 2U) return nullptr;
    auto *h = unwrapSched(env, argv[0]);
    if (h == nullptr) return nullptr;
    bool wan = true;
    napi_get_value_bool(env, argv[1], &wan);
    h->host.wan_online = wan ? 1U : 0U;
    napi_value undef = nullptr;
    napi_get_undefined(env, &undef);
    return undef;
}

inline napi_value napiSchedulerSetDegrade(napi_env env, napi_callback_info info) {
    size_t argc = 2U;
    napi_value argv[2]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 2U) return nullptr;
    auto *h = unwrapSched(env, argv[0]);
    if (h == nullptr) return nullptr;
    uint32_t lvl = 0U;
    napi_get_value_uint32(env, argv[1], &lvl);
    h->host.degrade_level = static_cast<haus_degrade_level_t>(lvl);
    napi_value undef = nullptr;
    napi_get_undefined(env, &undef);
    return undef;
}

inline napi_value napiSchedulerRegisterPoll(napi_env env, napi_callback_info info) {
    size_t argc = 6U;
    napi_value argv[6]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 6U) return nullptr;
    auto *h = unwrapSched(env, argv[0]);
    if (h == nullptr) return nullptr;
    uint32_t ep = 0U, lane = 0U;
    bool safety = false, push = false;
    double nowMs = 0.0;
    napi_get_value_uint32(env, argv[1], &ep);
    napi_get_value_uint32(env, argv[2], &lane);
    napi_get_value_bool(env, argv[3], &safety);
    napi_get_value_bool(env, argv[4], &push);
    napi_get_value_double(env, argv[5], &nowMs);
    const bool ok = scheduler::registerPoll(h->host, ep, static_cast<haus_sched_lane_t>(lane), safety, push,
                                            static_cast<std::uint64_t>(nowMs));
    napi_value out = nullptr;
    napi_get_boolean(env, ok, &out);
    return out;
}

inline napi_value napiSchedulerNotifyCommand(napi_env env, napi_callback_info info) {
    size_t argc = 3U;
    napi_value argv[3]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 3U) return nullptr;
    auto *h = unwrapSched(env, argv[0]);
    if (h == nullptr) return nullptr;
    uint32_t ep = 0U;
    double nowMs = 0.0;
    napi_get_value_uint32(env, argv[1], &ep);
    napi_get_value_double(env, argv[2], &nowMs);
    scheduler::notifyCommand(h->host, ep, static_cast<std::uint64_t>(nowMs));
    napi_value undef = nullptr;
    napi_get_undefined(env, &undef);
    return undef;
}

inline napi_value napiSchedulerNotifyUi(napi_env env, napi_callback_info info) {
    size_t argc = 3U;
    napi_value argv[3]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 3U) return nullptr;
    auto *h = unwrapSched(env, argv[0]);
    if (h == nullptr) return nullptr;
    uint32_t ep = 0U;
    double nowMs = 0.0;
    napi_get_value_uint32(env, argv[1], &ep);
    napi_get_value_double(env, argv[2], &nowMs);
    scheduler::notifyUi(h->host, ep, static_cast<std::uint64_t>(nowMs));
    napi_value undef = nullptr;
    napi_get_undefined(env, &undef);
    return undef;
}

inline napi_value napiSchedulerRecordResult(napi_env env, napi_callback_info info) {
    size_t argc = 5U;
    napi_value argv[5]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 5U) return nullptr;
    auto *h = unwrapSched(env, argv[0]);
    if (h == nullptr) return nullptr;
    uint32_t ep = 0U;
    double nowMs = 0.0;
    bool ok = false, changed = false;
    napi_get_value_uint32(env, argv[1], &ep);
    napi_get_value_double(env, argv[2], &nowMs);
    napi_get_value_bool(env, argv[3], &ok);
    napi_get_value_bool(env, argv[4], &changed);
    const std::uint32_t nextInterval =
        scheduler::recordResult(h->host, ep, static_cast<std::uint64_t>(nowMs), ok, changed);
    napi_value out = nullptr;
    napi_create_uint32(env, nextInterval, &out);
    return out;
}

inline napi_value napiSchedulerCollectDue(napi_env env, napi_callback_info info) {
    size_t argc = 3U;
    napi_value argv[3]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 2U) return nullptr;
    auto *h = unwrapSched(env, argv[0]);
    if (h == nullptr) return nullptr;
    double nowMs = 0.0;
    uint32_t maxOut = 256U;
    napi_get_value_double(env, argv[1], &nowMs);
    if (argc >= 3U) napi_get_value_uint32(env, argv[2], &maxOut);
    maxOut = std::clamp<uint32_t>(maxOut, 1U, 4096U);
    std::vector<std::uint32_t> due(maxOut);
    const std::size_t n = scheduler::collectDue(h->host, static_cast<std::uint64_t>(nowMs), due);
    void *bufData = nullptr;
    napi_value ab = nullptr, ta = nullptr;
    napi_create_arraybuffer(env, n * sizeof(std::uint32_t), &bufData, &ab);
    if (n > 0U && bufData != nullptr) std::memcpy(bufData, due.data(), n * sizeof(std::uint32_t));
    napi_create_typedarray(env, napi_uint32_array, n, ab, 0U, &ta);
    return ta;
}

inline napi_value napiSchedulerStats(napi_env env, napi_callback_info info) {
    size_t argc = 1U;
    napi_value argv[1]{};
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 1U) return nullptr;
    auto *h = unwrapSched(env, argv[0]);
    if (h == nullptr) return nullptr;
    napi_value obj = nullptr, v = nullptr;
    napi_create_object(env, &obj);
    auto setU32 = [&](const char *k, std::uint32_t val) {
        napi_create_uint32(env, val, &v);
        napi_set_named_property(env, obj, k, v);
    };
    setU32("enqueued", h->host.enqueued);
    setU32("executed", h->host.executed);
    setU32("coalesced", h->host.coalesced);
    setU32("shedBackpressure", h->host.shed_backpressure);
    setU32("expiredTtl", h->host.expired_ttl);
    setU32("suppressedWanPolls", h->host.suppressed_wan_polls);
    return obj;
}

} // namespace haus::node_bindings
