/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "automation.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

typedef struct {
    int32_t states[16];
    uint32_t dispatch_count;
    uint32_t last_endpoint;
    uint16_t last_cmd;
    int32_t last_arg;
    haus_cmd_result_t next_result;
    bool fail_once_pre_tx;
    haus_auto_engine_t *cascade_engine;
    bool trigger_cascade;
    uint64_t cascade_seq;
} test_env_t;

static bool env_read_state(void *ctx, uint32_t ep, uint16_t prop, int32_t *out) {
    (void)prop;
    test_env_t *e = (test_env_t *)ctx;
    if (ep >= 16U) return false;
    *out = e->states[ep];
    return true;
}

static haus_cmd_result_t env_dispatch(void *ctx, uint64_t key, const haus_device_cmd_t *cmd) {
    (void)key;
    test_env_t *e = (test_env_t *)ctx;
    e->dispatch_count++;
    e->last_endpoint = cmd->endpoint_id;
    e->last_cmd = cmd->command_id;
    e->last_arg = cmd->arg_i32;
    if (e->fail_once_pre_tx) {
        e->fail_once_pre_tx = false;
        return HAUS_CMD_FAILED_PRE_TX;
    }
    if (e->next_result != HAUS_CMD_OK) {
        haus_cmd_result_t r = e->next_result;
        e->next_result = HAUS_CMD_OK;
        return r;
    }
    if (e->trigger_cascade && e->cascade_engine) {
        haus_auto_dispatch_state(e->cascade_engine, 5U, 1U, 0, 1, ++e->cascade_seq);
    }
    return HAUS_CMD_OK;
}

static haus_rule_t make_basic_state_rule(uint32_t id, uint32_t trig_ep, uint32_t act_ep) {
    haus_rule_t r;
    memset(&r, 0, sizeof(r));
    r.rule_id = id;
    r.enabled = 1U;
    r.mode = HAUS_MODE_SINGLE;
    r.trigger_count = 1U;
    r.triggers[0].kind = HAUS_TRIG_STATE;
    r.triggers[0].u.state.endpoint_id = trig_ep;
    r.triggers[0].u.state.property_id = 1U;
    r.triggers[0].u.state.flags = HAUS_TRIG_FLAG_MATCH_TO;
    r.triggers[0].u.state.to_value = 1;
    r.step_count = 1U;
    r.steps[0].kind = HAUS_STEP_DEVICE_CMD;
    r.steps[0].u.cmd.endpoint_id = act_ep;
    r.steps[0].u.cmd.command_id = 10U;
    r.steps[0].u.cmd.arg_i32 = 1;
    return r;
}

static void test_invalid_schedules_and_rules(haus_auto_engine_t *eng) {
    haus_rule_t bad = make_basic_state_rule(900U, 1U, 2U);
    bad.triggers[0].kind = HAUS_TRIG_TIME;
    bad.triggers[0].u.time.hour = 24U;
    bad.triggers[0].u.time.minute = 0U;
    bad.triggers[0].u.time.weekdays_mask = 0x7fU;
    assert(!haus_auto_register_rule(eng, &bad));

    bad.triggers[0].u.time.hour = 10U;
    bad.triggers[0].u.time.minute = 60U;
    assert(!haus_auto_register_rule(eng, &bad));

    bad.triggers[0].u.time.minute = 30U;
    bad.triggers[0].u.time.weekdays_mask = 0U;
    assert(!haus_auto_register_rule(eng, &bad));

    bad.triggers[0].u.time.weekdays_mask = 0x80U;
    assert(!haus_auto_register_rule(eng, &bad));
}

static void test_dst_ntp_and_catchup(void) {
    // 2026 US Mountain Time (UTC-7 standard, UTC-6 DST):
    // Spring forward: 2026-03-08 02:00 MST = 1772960400 -> 03:00 MDT
    // Fall back:      2026-11-01 02:00 MDT = 1793520000 -> 01:00 MST
    const int64_t spring_utc = 1772960400LL;
    const int64_t fall_utc = 1793520000LL;
    haus_tz_rule_t tz = {
        .std_offset_min = -420,
        .dst_offset_min = -360,
        .dst_enabled = true,
        .dst_start_utc_s = spring_utc,
        .dst_end_utc_s = fall_utc,
    };
    haus_clock_t clk;
    haus_clock_init(&clk, 1000ULL, &tz);
    haus_diag_ring_t diag;
    haus_diag_init(&diag);
    test_env_t env;
    memset(&env, 0, sizeof(env));
    haus_auto_engine_t eng;
    haus_auto_ports_t ports = {.ctx = &env, .read_state = env_read_state, .dispatch_cmd = env_dispatch};
    assert(haus_auto_init(&eng, &clk, &diag, ports));

    haus_rule_t r_skip = make_basic_state_rule(1U, 1U, 2U);
    r_skip.triggers[0].kind = HAUS_TRIG_TIME;
    r_skip.triggers[0].u.time.hour = 2U;
    r_skip.triggers[0].u.time.minute = 30U;
    r_skip.triggers[0].u.time.weekdays_mask = 0x7fU;
    r_skip.triggers[0].u.time.dst_gap_policy = HAUS_DST_GAP_SKIP;
    r_skip.steps[0].u.cmd.arg_i32 = 101;
    assert(haus_auto_register_rule(&eng, &r_skip));

    haus_rule_t r_shift = r_skip;
    r_shift.rule_id = 2U;
    r_shift.triggers[0].u.time.dst_gap_policy = HAUS_DST_GAP_SHIFT_FORWARD;
    r_shift.steps[0].u.cmd.arg_i32 = 102;
    assert(haus_auto_register_rule(&eng, &r_shift));

    haus_rule_t r_fall = r_skip;
    r_fall.rule_id = 3U;
    r_fall.triggers[0].u.time.hour = 1U;
    r_fall.triggers[0].u.time.minute = 30U;
    r_fall.steps[0].u.cmd.arg_i32 = 103;
    assert(haus_auto_register_rule(&eng, &r_fall));

    // Rule 6: 08:15 daily — verifies bounded missed-minute catch-up if tick jumps 08:14 -> 08:16.
    haus_rule_t r_catch = r_skip;
    r_catch.rule_id = 6U;
    r_catch.triggers[0].u.time.hour = 8U;
    r_catch.triggers[0].u.time.minute = 15U;
    r_catch.steps[0].u.cmd.arg_i32 = 106;
    assert(haus_auto_register_rule(&eng, &r_catch));

    haus_rule_t r_off = make_basic_state_rule(4U, 3U, 4U);
    r_off.step_count = 2U;
    r_off.steps[0].kind = HAUS_STEP_DELAY;
    r_off.steps[0].u.delay_ms = 5000U;
    r_off.steps[1].kind = HAUS_STEP_DEVICE_CMD;
    r_off.steps[1].u.cmd.endpoint_id = 4U;
    r_off.steps[1].u.cmd.command_id = 20U;
    r_off.steps[1].u.cmd.arg_i32 = 77;
    assert(haus_auto_register_rule(&eng, &r_off));

    // Before NTP sync: time triggers do not fire; offline state + monotonic delay still works.
    assert(!haus_clock_wall_trusted(&clk));
    assert(haus_auto_tick(&eng) == 0U);
    assert(haus_auto_dispatch_state(&eng, 3U, 1U, 0, 1, 1ULL) == 1U);
    assert(env.dispatch_count == 0U);
    assert(haus_clock_advance_mono(&clk, 6000ULL));
    assert(haus_auto_tick(&eng) == 1U);
    assert(env.dispatch_count == 1U && env.last_arg == 77);
    assert(!haus_clock_sync_wall(&clk, 1000LL));

    // Spring-forward: 01:59 MST -> 03:00 MDT. Shift fires once, skip stays silent.
    assert(haus_clock_sync_wall(&clk, spring_utc - 60LL));
    env.dispatch_count = 0U;
    assert(haus_auto_tick(&eng) == 0U);
    assert(haus_clock_advance_mono(&clk, clk.mono_ms + 60000ULL));
    assert(haus_auto_tick(&eng) == 1U);
    assert(env.dispatch_count == 1U && env.last_arg == 102);

    // Missed-minute catch-up on normal day: tick at 08:14 MDT, next tick jumps to 08:16 MDT.
    // 2026-03-08 08:14 MDT = spring_utc + (5*3600 + 14*60).
    assert(haus_clock_sync_wall(&clk, spring_utc + 5LL * 3600LL + 14LL * 60LL));
    env.dispatch_count = 0U;
    assert(haus_auto_tick(&eng) == 0U);
    assert(haus_clock_advance_mono(&clk, clk.mono_ms + 120000ULL)); // jumps to 08:16 MDT
    assert(haus_auto_tick(&eng) == 1U);
    assert(env.dispatch_count == 1U && env.last_arg == 106);
    assert(haus_clock_advance_mono(&clk, clk.mono_ms + 60000ULL)); // 08:17 MDT: no refire
    assert(haus_auto_tick(&eng) == 0U && env.dispatch_count == 1U);

    // Fall-back repeat hour: 01:30 MDT fires once, second 01:30 MST does NOT refire.
    assert(haus_clock_sync_wall(&clk, fall_utc - 1800LL));
    env.dispatch_count = 0U;
    assert(haus_auto_tick(&eng) == 1U && env.dispatch_count == 1U && env.last_arg == 103);
    assert(haus_clock_advance_mono(&clk, clk.mono_ms + 3600000ULL));
    haus_local_time_t lt;
    assert(haus_clock_local_time(&clk, &lt) && lt.hour == 1U && lt.minute == 30U && !lt.is_dst);
    assert(haus_auto_tick(&eng) == 0U && env.dispatch_count == 1U);

    // NTP loss fails time conditions closed.
    haus_rule_t r_tcond = make_basic_state_rule(5U, 8U, 9U);
    r_tcond.cond_count = 1U;
    r_tcond.conditions[0].kind = HAUS_COND_TIME;
    r_tcond.conditions[0].u.time.after_min = 0U;
    r_tcond.conditions[0].u.time.before_min = 1439U;
    assert(haus_auto_register_rule(&eng, &r_tcond));

    haus_clock_mark_ntp_lost(&clk);
    env.dispatch_count = 0U;
    assert(haus_auto_dispatch_state(&eng, 8U, 1U, 0, 1, 99ULL) == 0U && env.dispatch_count == 0U);
    haus_history_record_t rec;
    assert(haus_auto_history_latest(&eng, 0U, &rec) && rec.status == HAUS_RUN_SKIPPED_CONDITION);
}

int main(void) {
#if defined(HAUS_EMBEDDED_COMPACT)
    assert(sizeof(haus_auto_engine_t) <= 16384U);
#else
    assert(sizeof(haus_auto_engine_t) <= 38912U);
#endif
    haus_clock_t clk;
    haus_clock_init(&clk, 1000ULL, NULL);
    haus_diag_ring_t diag;
    haus_diag_init(&diag);
    test_env_t env;
    memset(&env, 0, sizeof(env));
    haus_auto_engine_t eng;
    haus_auto_ports_t ports = {.ctx = &env, .read_state = env_read_state, .dispatch_cmd = env_dispatch};
    assert(haus_auto_init(&eng, &clk, &diag, ports));

    test_invalid_schedules_and_rules(&eng);

    haus_scene_t sc;
    memset(&sc, 0, sizeof(sc));
    sc.scene_id = 7U;
    sc.action_count = 2U;
    sc.actions[0] = (haus_device_cmd_t){.endpoint_id = 2U, .command_id = 1U, .idempotent = 1U, .arg_i32 = 1};
    sc.actions[1] = (haus_device_cmd_t){.endpoint_id = 3U, .command_id = 2U, .idempotent = 1U, .arg_i32 = 50};
    assert(haus_auto_register_scene(&eng, &sc));

    haus_rule_t r_scene;
    memset(&r_scene, 0, sizeof(r_scene));
    r_scene.rule_id = 10U;
    r_scene.enabled = 1U;
    r_scene.mode = HAUS_MODE_SINGLE;
    r_scene.trigger_count = 1U;
    r_scene.triggers[0].kind = HAUS_TRIG_EVENT;
    r_scene.triggers[0].u.event.event_type_id = 55U;
    r_scene.cond_count = 1U;
    r_scene.conditions[0].kind = HAUS_COND_STATE;
    r_scene.conditions[0].u.state.endpoint_id = 1U;
    r_scene.conditions[0].u.state.op = HAUS_OP_EQ;
    r_scene.conditions[0].u.state.value = 1;
    r_scene.step_count = 1U;
    r_scene.steps[0].kind = HAUS_STEP_SCENE;
    r_scene.steps[0].u.scene_id = 7U;
    assert(haus_auto_register_rule(&eng, &r_scene));

    env.states[1] = 0;
    assert(haus_auto_dispatch_event(&eng, 55U, 0U, 500ULL) == 0U && env.dispatch_count == 0U);
    env.states[1] = 1;
    assert(haus_auto_dispatch_event(&eng, 55U, 0U, 501ULL) == 1U && env.dispatch_count == 2U);
    assert(haus_auto_dispatch_event(&eng, 55U, 0U, 501ULL) == 1U && env.dispatch_count == 2U);
    haus_history_record_t hist;
    assert(haus_auto_history_latest(&eng, 0U, &hist) && hist.status == HAUS_RUN_DEDUPED &&
           hist.commands_deduped == 2U);

    haus_rule_t r_delay = make_basic_state_rule(20U, 2U, 6U);
    r_delay.mode = HAUS_MODE_RESTART;
    r_delay.step_count = 2U;
    r_delay.steps[0].kind = HAUS_STEP_DELAY;
    r_delay.steps[0].u.delay_ms = 10000U;
    r_delay.steps[1].kind = HAUS_STEP_DEVICE_CMD;
    r_delay.steps[1].u.cmd = (haus_device_cmd_t){.endpoint_id = 6U, .command_id = 9U, .arg_i32 = 1};
    assert(haus_auto_register_rule(&eng, &r_delay));

    env.dispatch_count = 0U;
    assert(haus_auto_dispatch_state(&eng, 2U, 1U, 0, 1, 600ULL) == 1U);
    assert(haus_clock_advance_mono(&clk, 6000ULL));
    assert(haus_auto_dispatch_state(&eng, 2U, 1U, 0, 1, 601ULL) == 1U);
    assert(haus_clock_advance_mono(&clk, 12000ULL) && haus_auto_tick(&eng) == 0U && env.dispatch_count == 0U);
    assert(haus_auto_cancel_rule(&eng, 20U) == 1U);
    assert(haus_clock_advance_mono(&clk, 20000ULL) && haus_auto_tick(&eng) == 0U && env.dispatch_count == 0U);

    haus_rule_t r_q = r_delay;
    r_q.rule_id = 21U;
    r_q.mode = HAUS_MODE_QUEUED;
    r_q.triggers[0].u.state.endpoint_id = 7U;
    r_q.steps[0].u.delay_ms = 1000U;
    assert(haus_auto_register_rule(&eng, &r_q));
    for (uint64_t seq = 1; seq <= HAUS_MAX_QUEUE_PER_RULE + 3U; ++seq) {
        haus_auto_dispatch_state(&eng, 7U, 1U, 0, 1, 700ULL + seq);
    }
    assert(eng.queue_drops == 2ULL);
    assert(haus_auto_cancel_rule(&eng, 21U) == HAUS_MAX_QUEUE_PER_RULE + 1U);

    haus_rule_t r_rep = make_basic_state_rule(30U, 9U, 10U);
    r_rep.step_count = 3U;
    r_rep.steps[0].kind = HAUS_STEP_REPEAT_BEGIN;
    r_rep.steps[0].u.repeat_count = 3U;
    r_rep.steps[1].kind = HAUS_STEP_DEVICE_CMD;
    r_rep.steps[1].u.cmd = (haus_device_cmd_t){.endpoint_id = 10U, .command_id = 3U, .arg_i32 = 1};
    r_rep.steps[2].kind = HAUS_STEP_REPEAT_END;
    assert(haus_auto_register_rule(&eng, &r_rep));
    env.dispatch_count = 0U;
    assert(haus_auto_dispatch_state(&eng, 9U, 1U, 0, 1, 800ULL) == 1U && env.dispatch_count == 3U);

    r_rep.steps[0].u.repeat_count = HAUS_MAX_LOOP_ITERATIONS + 1U;
    assert(haus_auto_register_rule(&eng, &r_rep));
    env.dispatch_count = 0U;
    assert(haus_auto_dispatch_state(&eng, 9U, 1U, 0, 1, 801ULL) == 1U && env.dispatch_count == 0U);
    assert(haus_auto_history_latest(&eng, 0U, &hist) && hist.status == HAUS_RUN_LOOP_LIMIT);

    haus_rule_t r_cas = make_basic_state_rule(31U, 5U, 11U);
    r_cas.mode = HAUS_MODE_PARALLEL;
    r_cas.max_parallel = (uint8_t)HAUS_MAX_ACTIVE_RUNS;
    assert(haus_auto_register_rule(&eng, &r_cas));
    env.cascade_engine = &eng;
    env.trigger_cascade = true;
    env.dispatch_count = 0U;
    haus_auto_dispatch_state(&eng, 5U, 1U, 0, 1, 900ULL);
    env.trigger_cascade = false;
    assert(env.dispatch_count == HAUS_MAX_CASCADE_DEPTH);

    haus_rule_t r_lock = make_basic_state_rule(40U, 12U, 13U);
    r_lock.steps[0].u.cmd.idempotent = 0U;
    assert(haus_auto_register_rule(&eng, &r_lock));
    env.dispatch_count = 0U;
    env.next_result = HAUS_CMD_UNCERTAIN_ACK;
    assert(haus_auto_dispatch_state(&eng, 12U, 1U, 0, 1, 1000ULL) == 1U && env.dispatch_count == 1U);
    assert(haus_auto_history_latest(&eng, 0U, &hist) && hist.status == HAUS_RUN_UNCERTAIN_ACK);

    env.dispatch_count = 0U;
    env.fail_once_pre_tx = true;
    assert(haus_auto_dispatch_state(&eng, 12U, 1U, 0, 1, 1001ULL) == 1U && env.dispatch_count == 1U);

    r_lock.steps[0].u.cmd.idempotent = 1U;
    assert(haus_auto_register_rule(&eng, &r_lock));
    env.dispatch_count = 0U;
    env.fail_once_pre_tx = true;
    assert(haus_auto_dispatch_state(&eng, 12U, 1U, 0, 1, 1002ULL) == 1U && env.dispatch_count == 2U);
    assert(haus_auto_history_latest(&eng, 0U, &hist) && hist.status == HAUS_RUN_COMPLETED);

    env.dispatch_count = 0U;
    env.next_result = HAUS_CMD_UNCERTAIN_ACK;
    assert(haus_auto_dispatch_state(&eng, 12U, 1U, 0, 1, 1003ULL) == 1U && env.dispatch_count == 1U);
    assert(haus_auto_history_latest(&eng, 0U, &hist) && hist.status == HAUS_RUN_UNCERTAIN_ACK);

    test_dst_ntp_and_catchup();
    printf("Nano automation passed (sizeof=%zu B)\n", sizeof(haus_auto_engine_t));
    return 0;
}
