/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The simulated world of the rule-engine differential test: one per engine (C ABI build, C11
 * oracle, host profile), with device state, the commands sent and ports that re-enter the
 * engine. Results and re-entry depend only on the seed and the call ordinal.
 */

#pragma once

#include "haus/host/automation.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <vector>

extern "C" {
bool ref_auto_init(haus_auto_engine_t *eng, haus_clock_t *clock, haus_diag_ring_t *diag, haus_auto_ports_t ports);
bool ref_auto_register_scene(haus_auto_engine_t *eng, const haus_scene_t *scene);
bool ref_auto_register_rule(haus_auto_engine_t *eng, const haus_rule_t *rule);
bool ref_auto_unregister_rule(haus_auto_engine_t *eng, uint32_t rule_id);
uint32_t ref_auto_cancel_rule(haus_auto_engine_t *eng, uint32_t rule_id);
uint32_t ref_auto_dispatch_state(haus_auto_engine_t *eng, uint32_t endpoint_id, uint16_t property_id,
                                 int32_t prev_value, int32_t next_value, uint64_t trigger_seq);
uint32_t ref_auto_dispatch_event(haus_auto_engine_t *eng, uint32_t event_type_id, uint32_t endpoint_id,
                                 uint64_t trigger_seq);
uint32_t ref_auto_tick(haus_auto_engine_t *eng);
uint32_t ref_auto_active_rule_count(const haus_auto_engine_t *eng);
haus_arena_usage_t ref_auto_arena_usage(const haus_auto_engine_t *eng);
bool ref_auto_history_latest(const haus_auto_engine_t *eng, uint32_t offset, haus_history_record_t *out);
}

namespace autotest {

namespace autom = haus::automation;

struct Random {
    uint64_t state;
    uint64_t next() {
        state ^= state >> 12U;
        state ^= state << 25U;
        state ^= state >> 27U;
        return state * 2685821657736338717ULL;
    }
    uint32_t below(uint32_t bound) { return static_cast<uint32_t>(next() % bound); }
    bool chance(uint32_t oneIn) { return below(oneIn) == 0U; }
};

inline uint64_t mix(uint64_t x) {
    x ^= x >> 33U;
    x *= 0xff51afd7ed558ccdULL;
    x ^= x >> 33U;
    return x;
}

inline uint64_t gSeed = 0;
inline int gStep = 0;

[[noreturn]] inline void fail(const char *what) {
    std::fprintf(stderr, "automation differential FAILED: seed=%llu step=%d %s\n",
                 static_cast<unsigned long long>(gSeed), gStep, what);
    std::exit(1);
}

inline void check(bool ok, const char *what) {
    if (!ok) fail(what);
}

enum class Impl { Abi, Ref, Host };

struct Call {
    uint64_t key;
    uint32_t endpoint;
    uint16_t command;
    int32_t arg;
    bool operator==(const Call &) const = default;
};

constexpr uint32_t kEndpoints = 8U;      // device endpoints 1..8; 7 cannot be read
constexpr uint32_t kUnreadable = 7U;

struct World {
    explicit World(Impl which) : impl(which) {}

    Impl impl;
    haus_auto_engine_t *c = nullptr;
    autom::Host *host = nullptr;
    haus_clock_t clock{};
    haus_diag_ring_t diag{};
    std::array<int32_t, kEndpoints * 4U> state{};
    std::vector<Call> calls; // since the last comparison
    uint64_t ordinal = 0U;   // commands ever sent
    uint32_t depth = 0U;
    const std::vector<haus_rule_t> *catalog = nullptr;
    // Directed scenarios: every command succeeds, cascades on one in `cascadeEvery` commands
    // up to `cascadeDepth` nested callbacks.
    bool accept = false;
    uint32_t cascadeEvery = 4U;
    uint32_t cascadeDepth = 2U;
};

inline int32_t &cell(World &w, uint32_t endpoint, uint16_t property) {
    return w.state[(endpoint - 1U) * 4U + ((property - 1U) & 3U)];
}

inline uint32_t onState(World &w, uint32_t ep, uint16_t prop, int32_t prev, int32_t next, uint64_t seq) {
    if (w.impl == Impl::Abi) return haus_auto_dispatch_state(w.c, ep, prop, prev, next, seq);
    if (w.impl == Impl::Ref) return ref_auto_dispatch_state(w.c, ep, prop, prev, next, seq);
    return autom::dispatchState(*w.host, ep, prop, prev, next, seq);
}
inline uint32_t onEvent(World &w, uint32_t type, uint32_t ep, uint64_t seq) {
    if (w.impl == Impl::Abi) return haus_auto_dispatch_event(w.c, type, ep, seq);
    if (w.impl == Impl::Ref) return ref_auto_dispatch_event(w.c, type, ep, seq);
    return autom::dispatchEvent(*w.host, type, ep, seq);
}
inline uint32_t onTick(World &w) {
    if (w.impl == Impl::Abi) return haus_auto_tick(w.c);
    if (w.impl == Impl::Ref) return ref_auto_tick(w.c);
    return autom::tick(*w.host);
}
inline bool onRule(World &w, const haus_rule_t &r) {
    if (w.impl == Impl::Abi) return haus_auto_register_rule(w.c, &r);
    if (w.impl == Impl::Ref) return ref_auto_register_rule(w.c, &r);
    return autom::registerRule(*w.host, r);
}
inline bool onScene(World &w, const haus_scene_t &s) {
    if (w.impl == Impl::Abi) return haus_auto_register_scene(w.c, &s);
    if (w.impl == Impl::Ref) return ref_auto_register_scene(w.c, &s);
    return autom::registerScene(*w.host, s);
}
inline uint32_t onCancel(World &w, uint32_t id) {
    if (w.impl == Impl::Abi) return haus_auto_cancel_rule(w.c, id);
    if (w.impl == Impl::Ref) return ref_auto_cancel_rule(w.c, id);
    return autom::cancelRule(*w.host, id);
}
inline bool onUnregister(World &w, uint32_t id) {
    if (w.impl == Impl::Abi) return haus_auto_unregister_rule(w.c, id);
    if (w.impl == Impl::Ref) return ref_auto_unregister_rule(w.c, id);
    return autom::unregisterRule(*w.host, id);
}

inline bool readState(void *ctx, uint32_t ep, uint16_t prop, int32_t *out) {
    World &w = *static_cast<World *>(ctx);
    if (ep == 0U || ep > kEndpoints || ep == kUnreadable) return false;
    *out = cell(w, ep, prop);
    return true;
}

/** Results and re-entry depend only on the call ordinal, so equal engines see equal worlds. */
inline haus_cmd_result_t dispatch(void *ctx, uint64_t key, const haus_device_cmd_t *cmd) {
    World &w = *static_cast<World *>(ctx);
    const uint64_t n = w.ordinal++;
    w.calls.push_back({key, cmd->endpoint_id, cmd->command_id, cmd->arg_i32});
    const uint64_t h = mix(gSeed * 0x9E3779B97F4A7C15ULL + n);
    static constexpr haus_cmd_result_t kResults[16] = {
        HAUS_CMD_OK, HAUS_CMD_OK, HAUS_CMD_OK, HAUS_CMD_OK, HAUS_CMD_OK, HAUS_CMD_OK,
        HAUS_CMD_OK, HAUS_CMD_OK, HAUS_CMD_OK, HAUS_CMD_OK, HAUS_CMD_OK, HAUS_CMD_FAILED_PRE_TX,
        HAUS_CMD_FAILED_PRE_TX, HAUS_CMD_FAILED, HAUS_CMD_UNCERTAIN_ACK, HAUS_CMD_OK};
    const haus_cmd_result_t result = w.accept ? HAUS_CMD_OK : kResults[h & 15U];
    if (result != HAUS_CMD_OK || cmd->endpoint_id == 0U || cmd->endpoint_id > kEndpoints) return result;
    const auto prop = static_cast<uint16_t>(1U + ((h >> 8U) & 3U));
    int32_t &value = cell(w, cmd->endpoint_id, prop);
    const int32_t prev = value;
    value = cmd->arg_i32;
    if (w.depth >= w.cascadeDepth) return result;
    ++w.depth;
    if (((h >> 12U) % w.cascadeEvery) == 0U) onState(w, cmd->endpoint_id, prop, prev, value, 1000000U + n);
    if (((h >> 20U) % 61U) == 0U && w.catalog != nullptr && !w.catalog->empty()) {
        const haus_rule_t &rule = (*w.catalog)[(h >> 28U) % w.catalog->size()];
        switch ((h >> 40U) % 3U) {
        case 0: onRule(w, rule); break;
        case 1: onCancel(w, rule.rule_id); break;
        default: onUnregister(w, rule.rule_id); break;
        }
    }
    --w.depth;
    return result;
}

} // namespace autotest
