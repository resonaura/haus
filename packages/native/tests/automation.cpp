/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the C++23 rule engine: its C ABI build, its host profile and the C11
 * engine it replaced (tests/reference/automation.c, linked under ref_* names) run one random
 * stream of rule, scene, state, event and clock operations (tests/automation/). Commands
 * re-enter the engines. After every operation the three must agree on results, every table
 * entry, the diagnostics ring, the commands sent and the resulting device state. A large host
 * then runs with capacities the embedded tables cannot hold.
 */

#include "automation/directed.hpp"
#include "automation/generate.hpp"

#include <memory>

namespace {

using namespace autotest;

struct Totals {
    uint64_t ops = 0, launched = 0, rejected = 0, history = 0;
} totals;

void run(uint64_t seed, const Engines &engines, bool oracle) {
    gSeed = seed;
    gStep = -1;
    Random rng{seed | 1U};
    const uint32_t ids = rng.chance(3) ? 120U : 24U; // 120 ids overflow the pools
    std::vector<haus_rule_t> catalog;
    for (int i = 0; i < 32; ++i) catalog.push_back(rule(rng, ids, !oracle));
    static constexpr int64_t kStarts[] = {kZone.dst_start_utc_s - 4 * 3600, kZone.dst_end_utc_s - 4 * 3600,
                                          HAUS_MIN_TRUSTED_UTC_S + 86400 * 100};
    int64_t utc = kStarts[rng.below(3)] + static_cast<int64_t>(rng.below(6 * 3600));
    Trio t(engines.abi, engines.ref, engines.host, rng.below(100000), rng.chance(8) ? 0 : utc);
    t.oracle = oracle;
    for (World *w : t.worlds()) w->catalog = &catalog;
    World &abi = t.abi;
    World &ref = t.ref;
    autom::Host &hostEngine = engines.host;
    uint64_t seq = 0U;
    uint64_t utcMs = 0U; // wall time elapsed since the last sync, for re-syncs
    for (gStep = 0; gStep < 2000; ++gStep) {
        ++totals.ops;
        const uint32_t pick = rng.below(100);
        const uint64_t trigger = rng.chance(6) && seq > 0U ? seq : ++seq; // replays exercise dedup
        if (pick < 12U) {
            const haus_rule_t r = rng.chance(4) ? catalog[rng.below(32)] : rule(rng, ids, !oracle);
            if (!t.each("register rule", [&](World &w) { return onRule(w, r); })) ++totals.rejected;
        } else if (pick < 15U) {
            const haus_scene_t s = scene(rng);
            t.each("register scene", [&](World &w) { return onScene(w, s); });
        } else if (pick < 18U) {
            const uint32_t id = rng.below(ids + 1U);
            t.each("cancel rule", [&](World &w) { return onCancel(w, id); });
        } else if (pick < 20U) {
            const uint32_t id = rng.below(ids + 1U);
            t.each("unregister rule", [&](World &w) { return onUnregister(w, id); });
        } else if (pick < 45U) {
            const uint32_t ep = rng.below(kEndpoints + 2U); // 0 is rejected, 9 has no state
            const uint16_t prop = property(rng);
            const auto next = static_cast<int32_t>(rng.below(4));
            t.each("dispatch state", [&](World &w) {
                int32_t prev = next ^ 1;
                if (ep >= 1U && ep <= kEndpoints) {
                    prev = cell(w, ep, prop);
                    cell(w, ep, prop) = next;
                }
                const uint32_t n = onState(w, ep, prop, prev, next, trigger);
                totals.launched += w.impl == Impl::Abi ? n : 0U;
                return n;
            });
        } else if (pick < 60U) {
            const uint32_t type = rng.below(7);
            const uint32_t ep = rng.below(kEndpoints + 2U);
            t.each("dispatch event", [&](World &w) { return onEvent(w, type, ep, trigger); });
        } else if (pick < 90U) {
            static constexpr uint64_t kMinute = 60000U;
            const uint64_t delta = rng.chance(2)   ? rng.below(2500)
                                   : rng.chance(2) ? kMinute
                                   : rng.chance(2) ? kMinute * rng.below(9)
                                                   : 3600000ULL * rng.below(5);
            utcMs += delta;
            t.each("tick", [&](World &w) {
                haus_clock_advance_mono(&w.clock, w.clock.mono_ms + delta);
                return onTick(w);
            });
        } else if (pick < 93U) {
            const bool lose = rng.chance(2);
            const int64_t wall = utc + static_cast<int64_t>(utcMs / 1000U) + (rng.chance(4) ? 3600 : 0);
            for (World *w : t.worlds()) {
                if (lose) haus_clock_mark_ntp_lost(&w->clock);
                else haus_clock_sync_wall(&w->clock, wall);
            }
            if (!lose) {
                utc = wall;
                utcMs = 0U;
            }
        } else if (pick < 96U) {
            t.each("tick in place", [](World &w) { return onTick(w); });
        } else {
            const uint32_t active = haus_auto_active_rule_count(abi.c);
            check(active == autom::activeRules(hostEngine) && (!oracle || active == ref_auto_active_rule_count(ref.c)),
                  "active rule count");
            const haus_arena_usage_t a = haus_auto_arena_usage(abi.c);
            const haus_arena_usage_t r = oracle ? ref_auto_arena_usage(ref.c) : autom::usage(hostEngine);
            check(a.rules_used == r.rules_used && a.triggers_used == r.triggers_used &&
                      a.conds_used == r.conds_used && a.steps_used == r.steps_used,
                  "arena usage");
            const uint32_t offset = rng.below(HAUS_MAX_HISTORY + 2U);
            haus_history_record_t x{};
            const bool got = haus_auto_history_latest(abi.c, offset, &x);
            const haus_history_record_t *h = autom::history(hostEngine, offset);
            check(got == (h != nullptr) && (!got || same(x, *h)), "history latest (host)");
            if (oracle) {
                haus_history_record_t y{};
                check(got == ref_auto_history_latest(ref.c, offset, &y) && (!got || same(x, y)), "history latest");
            }
        }
        t.compare();
        if (!oracle) {
            queueSound(*abi.c);
            queueSound(hostEngine);
        }
    }
    totals.history += abi.c->history_count;
}

/** Capacities the embedded tables cannot hold: full pools, compaction, many parallel runs. */
void large() {
    gSeed = 0;
    gStep = -3;
    autom::Capacity capacity;
    capacity.rules = 3000;
    capacity.triggers = 6000;
    capacity.conditions = 3000;
    capacity.steps = 9000;
    capacity.runs = 64;
    capacity.history = 1024;
    capacity.dedup = 1024;
    const auto big = std::make_unique<autom::Host>(capacity);
    World w{Impl::Host};
    w.host = big.get();
    haus_clock_init(&w.clock, 1000, &kZone);
    // Every command succeeds here, so run slots free only on completion.
    const haus_auto_ports_t accepting{
        &w, [](void *, uint32_t, uint16_t, int32_t *out) { return *out = 0, true; },
        [](void *ctx, uint64_t, const haus_device_cmd_t *) {
            ++static_cast<World *>(ctx)->ordinal;
            return HAUS_CMD_OK;
        }};
    check(autom::init(*big, &w.clock, &w.diag, accepting), "large init");
    const auto make = [](uint32_t id) {
        haus_rule_t r{};
        r.rule_id = id;
        r.enabled = 1U;
        r.trigger_count = 2U;
        r.triggers[0].kind = HAUS_TRIG_EVENT;
        r.triggers[0].u.event = {1U + id % 5U, 0U};
        r.triggers[1].kind = HAUS_TRIG_EVENT;
        r.triggers[1].u.event = {6U, id};
        r.cond_count = 1U;
        r.conditions[0].kind = HAUS_COND_STATE;
        r.conditions[0].u.state = {1U, HAUS_OP_GTE, 1U, 0};
        r.step_count = 3U;
        r.steps[0].kind = HAUS_STEP_DEVICE_CMD;
        r.steps[0].u.cmd = {kEndpoints + 1U, 1U, 0U, static_cast<int32_t>(id)};
        r.steps[1].kind = HAUS_STEP_DELAY;
        r.steps[1].u.delay_ms = 1000U;
        r.steps[2].kind = HAUS_STEP_DEVICE_CMD;
        r.steps[2].u.cmd = {kEndpoints + 1U, 2U, 0U, static_cast<int32_t>(id)};
        return r;
    };
    for (uint32_t id = 1; id <= 3000; ++id) check(autom::registerRule(*big, make(id)), "large register");
    check(!autom::registerRule(*big, make(3001)), "rule table full");
    haus_arena_usage_t u = autom::usage(*big);
    check(u.rules_used == 3000 && u.triggers_used == 6000 && u.conds_used == 3000 && u.steps_used == 9000,
          "large usage");
    for (uint32_t id = 1; id <= 3000; id += 2) check(autom::unregisterRule(*big, id), "large unregister");
    u = autom::usage(*big);
    check(u.rules_used == 1500 && u.triggers_used == 3000 && u.steps_used == 4500, "compacted usage");
    for (const haus_rule_slot_t &slot : big->rules) {
        if (slot.in_use == 0U) continue;
        const haus_step_t &first = big->step_pool[slot.step_off];
        const haus_trigger_t &own = big->trig_pool[slot.trig_off + 1U];
        check(first.u.cmd.arg_i32 == static_cast<int32_t>(slot.rule_id) && own.u.event.endpoint_id == slot.rule_id,
              "compaction kept every slice with its rule");
    }
    // Event type 1 matches ids ≡ 0 (mod 5) among the 1500 even ids (300 rules); 64 run slots.
    check(autom::dispatchEvent(*big, 1U, 0U, 7U) == 64U, "large launch");
    check(w.ordinal == 64U, "first commands");
    haus_clock_advance_mono(&w.clock, 2000);
    check(autom::tick(*big) == 64U && w.ordinal == 128U && big->history_count == 64U, "large completion");
    check(autom::dispatchEvent(*big, 6U, 2U, 8U) == 1U, "own event reaches one rule");
}

} // namespace

int main() {
    const auto abi = std::make_unique<haus_auto_engine_t>();
    const auto ref = std::make_unique<haus_auto_engine_t>();
    const auto host = std::make_unique<autom::Host>();
    const Engines engines{*abi, *ref, *host};
    directed(engines);
    // Two in three seeds compare with the C11 engine; the rest exercise queued mode.
    for (uint64_t seed = 1; seed <= 200; ++seed) run(seed * 0xA24BAED4963EE407ULL, engines, seed % 3U != 0U);
    large();
    std::printf("automation differential passed: %llu ops, %llu runs launched by state, %llu commands, "
                "%llu rejected rules, %llu history records, directed edges; C ABI == host == C11; "
                "large host OK\n",
                static_cast<unsigned long long>(totals.ops), static_cast<unsigned long long>(totals.launched),
                static_cast<unsigned long long>(gCommands), static_cast<unsigned long long>(totals.rejected),
                static_cast<unsigned long long>(totals.history));
    return 0;
}
