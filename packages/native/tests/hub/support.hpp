/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Support fixtures for the Wave 2G.1 mixed Matter/HomeKit coexistence & benchmark suite.
 */

#pragma once

#include "../hap/accessory.hpp"

#include "haus/api/router.h"
#include "haus/runtime/hub.h"
#include "haus/sched/runner.hpp"

#include <atomic>
#include <cassert>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace coex {

using Clock = std::chrono::steady_clock;

inline uint64_t nowUs() {
    return static_cast<uint64_t>(
        std::chrono::duration_cast<std::chrono::microseconds>(Clock::now().time_since_epoch()).count());
}
inline uint64_t nowMs() { return nowUs() / 1000ULL; }

struct MemFlash {
    std::vector<uint8_t> data;
    uint32_t sectors;
    explicit MemFlash(uint32_t sec) : data(sec * 4096U, 0xFFU), sectors(sec) {}
    haus_block_flash_ops_t ops() {
        return {
            this,
            4096U,
            sectors,
            [](void *c, uint32_t off, uint8_t *dst, size_t n) -> bool {
                auto &f = *static_cast<MemFlash *>(c);
                if (off + n > f.data.size()) return false;
                std::memcpy(dst, f.data.data() + off, n);
                return true;
            },
            [](void *c, uint32_t off, const uint8_t *src, size_t n) -> bool {
                auto &f = *static_cast<MemFlash *>(c);
                if (off + n > f.data.size()) return false;
                for (size_t i = 0U; i < n; ++i) f.data[off + i] &= src[i];
                return true;
            },
            [](void *c, uint32_t sec) -> bool {
                auto &f = *static_cast<MemFlash *>(c);
                if (sec >= f.sectors) return false;
                std::memset(f.data.data() + sec * 4096U, 0xFF, 4096U);
                return true;
            },
        };
    }
};

struct MatterSim {
    std::mutex mu;
    std::atomic<uint32_t> writeCount{0U};
    std::atomic<uint32_t> readCount{0U};
    std::atomic<uint32_t> delayUs{0U};
    std::atomic<uint64_t> failNodeId{0ULL};
    std::atomic<uint64_t> slowNodeId{0ULL};
    std::atomic<uint32_t> slowNodeMs{0U};
    std::map<uint64_t, int32_t> onOff;
    std::map<uint64_t, std::vector<int32_t>> seqLog;

    static bool writeCmd(void *c, uint64_t nid, uint16_t, uint16_t, int32_t arg) {
        auto &s = *static_cast<MatterSim *>(c);
        const uint32_t d = s.delayUs.load(std::memory_order_relaxed);
        if (d > 0U) std::this_thread::sleep_for(std::chrono::microseconds(d));
        if (s.slowNodeId.load(std::memory_order_relaxed) == nid)
            std::this_thread::sleep_for(std::chrono::milliseconds(s.slowNodeMs.load(std::memory_order_relaxed)));
        s.writeCount.fetch_add(1U, std::memory_order_relaxed);
        if (s.failNodeId.load(std::memory_order_relaxed) == nid) return false;
        std::lock_guard<std::mutex> g(s.mu);
        s.onOff[nid] = arg;
        s.seqLog[nid].push_back(arg);
        return true;
    }

    haus_matter_port_t port() {
        haus_matter_port_t p{};
        p.ctx = this;
        p.is_ready = [](void *) -> bool { return true; };
        p.write_cmd = &MatterSim::writeCmd;
        p.write_on_off = [](void *c, uint64_t nid, uint16_t ep, bool on) -> bool {
            return MatterSim::writeCmd(c, nid, ep, HAUS_CMD_SET_ON_OFF, on ? 1 : 0);
        };
        p.read_state = [](void *c, uint64_t nid, uint16_t, uint32_t, haus_matter_read_result_t *out) -> bool {
            auto &s = *static_cast<MatterSim *>(c);
            s.readCount.fetch_add(1U, std::memory_order_relaxed);
            if (s.failNodeId.load(std::memory_order_relaxed) == nid) return false;
            std::lock_guard<std::mutex> g(s.mu);
            out->count = 1U;
            out->props[0] = HAUS_PROP_ON_OFF;
            out->vals[0] = s.onOff[nid];
            return true;
        };
        p.read_on_off = [](void *c, uint64_t nid, uint16_t, bool *outOn) -> bool {
            auto &s = *static_cast<MatterSim *>(c);
            std::lock_guard<std::mutex> g(s.mu);
            *outOn = s.onOff[nid] != 0;
            return true;
        };
        return p;
    }
};

inline haus_api_response_t callApi(haus_hub_t &hub, const char *method, const char *path, const std::string &body,
                                   const char *bearer = nullptr, uint64_t tMs = 2000ULL, bool softap = false) {
    haus_api_request_t req{};
    req.method = method;
    req.path = path;
    req.body = body.empty() ? nullptr : body.c_str();
    req.body_len = body.size();
    req.bearer_token = bearer;
    req.from_softap = softap;
    haus_api_response_t res{};
    haus_api_handle(&hub, &req, &res, tMs);
    return res;
}

inline std::string jsonField(const haus_api_response_t &res, const std::string &key) {
    const std::string body(res.body, res.body_len);
    const std::string pat = "\"" + key + "\":\"";
    const size_t pos = body.find(pat);
    if (pos == std::string::npos) return {};
    const size_t start = pos + pat.size();
    const size_t end = body.find('"', start);
    return end == std::string::npos ? std::string{} : body.substr(start, end - start);
}

inline uint32_t jsonUInt(const haus_api_response_t &res, const std::string &key) {
    const std::string body(res.body, res.body_len);
    const std::string pat = "\"" + key + "\":";
    const size_t pos = body.find(pat);
    if (pos == std::string::npos) return 0U;
    return static_cast<uint32_t>(std::strtoul(body.c_str() + pos + pat.size(), nullptr, 10));
}

struct CoexHub {
    MemFlash dom{64U};
    MemFlash jrn{16U};
    MatterSim matter;
    haus_hub_t hub{};
    std::mutex mu;
    std::unique_ptr<haus::sched::HostRunner> runner;

    void start(uint8_t workers = 0U) {
        haus_hub_config_t cfg{};
        cfg.domain_flash = dom.ops();
        cfg.journal_flash = jrn.ops();
        cfg.trust_domain = HAUS_DOMAIN_DEV;
        for (size_t i = 0U; i < sizeof cfg.storage_key; ++i) cfg.storage_key[i] = static_cast<uint8_t>(0x41U + i);
        cfg.allow_loopback = true;
        cfg.exec_max_workers = workers;
        cfg.matter = matter.port();
        assert(haus_hub_boot(&hub, &cfg, nowMs()));
        const uint8_t wc = workers != 0U ? workers : HAUS_EXEC_DEFAULT_WORKERS;
        runner = std::make_unique<haus::sched::HostRunner>(hub, mu, wc, nowMs);
        {
            std::lock_guard<std::mutex> g(mu);
            haus_hub_on_wifi_got_ip(&hub, nowMs(), true);
        }
        runner->start();
    }

    std::string pairClient(const char *clientId, const char *clientName, bool owner = false) {
        std::lock_guard<std::mutex> g(mu);
        const uint64_t t = nowMs();
        const auto idRes = callApi(hub, "GET", "/api/auth/identity", "", nullptr, t);
        assert(idRes.status == 200U);
        const std::string hubId = jsonField(idRes, "hubId");
        const std::string homeId = jsonField(idRes, "homeId");
        if (!hub.auth.wifi.configured) {
            assert(haus_auth_begin_softap(&hub.auth, t, 60000ULL, false));
            const std::string prov = std::string("{\"ssid\":\"LabWiFi\",\"password\":\"SecretPass1234\",\"pop\":\"") +
                                     hub.auth.identity.setup_pop + "\"}";
            assert(callApi(hub, "POST", "/api/provisioning/wifi", prov, nullptr, t, true).status == 200U);
        }
        const auto ch = callApi(hub, "POST", "/api/auth/challenge",
                                std::string("{\"clientName\":\"") + clientName + "\"}", nullptr, t);
        assert(ch.status == 201U);
        const std::string sid = jsonField(ch, "sessionId");
        const std::string nonce = jsonField(ch, "nonce");
        std::string extra;
        if (owner) {
            extra = std::string("\"setupPop\":\"") + hub.auth.identity.setup_pop + "\",";
        } else {
            assert(haus_auth_decide_challenge(&hub.auth, sid.c_str(), true, HAUS_ROLE_MEMBER));
            extra = std::string("\"challengeCode\":\"") + hub.auth.challenge.code + "\",";
        }
        const std::string confBody = "{\"sessionId\":\"" + sid + "\"," + extra + "\"nonce\":\"" + nonce +
                                     "\",\"clientId\":\"" + clientId + "\",\"clientName\":\"" + clientName +
                                     "\",\"expectedHubId\":\"" + hubId + "\",\"expectedHomeId\":\"" + homeId + "\"}";
        const auto conf = callApi(hub, "POST", "/api/auth/confirm", confBody, nullptr, t);
        assert(conf.status == 201U);
        const auto paired =
            callApi(hub, "POST", "/api/auth/pair", "{\"grantId\":\"" + jsonField(conf, "grantId") + "\"}", nullptr, t);
        assert(paired.status == 200U);
        return jsonField(paired, "sessionToken");
    }

    uint32_t addMatter(uint64_t nodeId, const char *name) {
        std::lock_guard<std::mutex> g(mu);
        haus_hub_device_spec_t sp{};
        sp.proto = HAUS_PROTO_MATTER_WIFI;
        sp.addr = haus_addr_ipv4(192U, 168U, 1U, static_cast<uint8_t>(20U + (nodeId % 200U)), 5540U);
        sp.name = name;
        char sid[24]{};
        std::snprintf(sid, sizeof sid, "m:%llu:1", static_cast<unsigned long long>(nodeId));
        sp.stable_id = sid;
        sp.matter_node_id = nodeId;
        sp.channel = 1U;
        uint32_t id = 0U;
        return haus_hub_device_add(&hub, &sp, nowMs(), &id, nullptr) == HAUS_ADMIT_OK ? id : 0U;
    }

    bool waitAction(uint64_t actionId, haus_action_t &out, uint32_t timeoutMs = 4000U) {
        return runner->waitAction(actionId, timeoutMs, out);
    }

    void stop() {
        if (runner) runner->stop();
        haus_hub_shutdown(&hub);
    }
};

} // namespace coex
