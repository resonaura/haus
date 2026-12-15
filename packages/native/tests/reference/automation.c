/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C11 reference for the C++23 rule engine: the former firmware/nano/components/automation.c. */

#include "rules.h"
#include <string.h>

static haus_cmd_result_t haus_dispatch_one(haus_auto_engine_t *eng, haus_active_run_t *run,
                                           uint8_t step_idx, uint8_t sub_idx,
                                           const haus_device_cmd_t *cmd) {
    uint64_t key = haus_make_dedup_key(run->rule_id, run->trigger_seq, step_idx, sub_idx,
                                       run->steps_executed, cmd);
    if (haus_dedup_seen_or_add(eng, key)) {
        run->commands_deduped++;
        haus_diag_record(eng->diag, eng->clock->mono_ms, HAUS_DIAG_SUBSYS_AUTO, HAUS_DIAG_DEDUP_DROP,
                         (int32_t)run->rule_id);
        return HAUS_CMD_OK;
    }
    uint8_t saved_depth = eng->current_cascade_depth;
    eng->current_cascade_depth = (uint8_t)(run->cascade_depth + 1U);
    haus_cmd_result_t res = eng->ports.dispatch_cmd(eng->ports.ctx, key, cmd);
    if (res == HAUS_CMD_FAILED_PRE_TX && cmd->idempotent) {
        res = eng->ports.dispatch_cmd(eng->ports.ctx, key, cmd);
    }
    eng->current_cascade_depth = saved_depth;
    if (res == HAUS_CMD_OK) run->commands_sent++;
    if (res == HAUS_CMD_UNCERTAIN_ACK) {
        haus_diag_record(eng->diag, eng->clock->mono_ms, HAUS_DIAG_SUBSYS_AUTO,
                         HAUS_DIAG_UNCERTAIN_ACK, (int32_t)cmd->endpoint_id);
    }
    return res;
}

static void haus_start_next_queued(haus_auto_engine_t *eng, uint16_t slot_idx);

static void haus_finish_run(haus_auto_engine_t *eng, haus_active_run_t *run,
                            haus_run_status_t status) {
    uint16_t slot_idx = run->rule_slot;
    haus_record_history(eng, run, status);
    run->active = 0U;
    haus_start_next_queued(eng, slot_idx);
}

static void haus_step_run(haus_auto_engine_t *eng, haus_active_run_t *run) {
    haus_rule_slot_t *slot = &eng->rules[run->rule_slot];
    if (!slot->in_use || slot->rule_id != run->rule_id) {
        haus_finish_run(eng, run, HAUS_RUN_CANCELLED);
        return;
    }
    while (run->active && run->step_index < slot->step_count) {
        if (run->waiting_delay) {
            if (eng->clock->mono_ms < run->wake_mono_ms) return;
            run->waiting_delay = 0U;
            run->step_index++;
            continue;
        }
        if (run->steps_executed >= HAUS_MAX_LOOP_ITERATIONS * HAUS_MAX_STEPS_PER_RULE) {
            haus_diag_record(eng->diag, eng->clock->mono_ms, HAUS_DIAG_SUBSYS_AUTO,
                             HAUS_DIAG_LOOP_LIMIT, (int32_t)run->rule_id);
            haus_finish_run(eng, run, HAUS_RUN_LOOP_LIMIT);
            return;
        }
        const haus_step_t *s = &eng->step_pool[slot->step_off + run->step_index];
        run->steps_executed++;
        switch (s->kind) {
            case HAUS_STEP_DEVICE_CMD: {
                haus_cmd_result_t res = haus_dispatch_one(eng, run, run->step_index, 0U, &s->u.cmd);
                if (res == HAUS_CMD_UNCERTAIN_ACK) {
                    haus_finish_run(eng, run, HAUS_RUN_UNCERTAIN_ACK);
                    return;
                }
                if (res != HAUS_CMD_OK) {
                    haus_finish_run(eng, run, HAUS_RUN_FAILED);
                    return;
                }
                run->step_index++;
                break;
            }
            case HAUS_STEP_SCENE: {
                const haus_scene_t *scene = haus_find_scene(eng, s->u.scene_id);
                if (!scene) {
                    haus_finish_run(eng, run, HAUS_RUN_FAILED);
                    return;
                }
                for (uint8_t j = 0; j < scene->action_count; ++j) {
                    haus_cmd_result_t res =
                        haus_dispatch_one(eng, run, run->step_index, j, &scene->actions[j]);
                    if (res == HAUS_CMD_UNCERTAIN_ACK) {
                        haus_finish_run(eng, run, HAUS_RUN_UNCERTAIN_ACK);
                        return;
                    }
                    if (res != HAUS_CMD_OK) {
                        haus_finish_run(eng, run, HAUS_RUN_FAILED);
                        return;
                    }
                }
                run->step_index++;
                break;
            }
            case HAUS_STEP_DELAY:
                run->waiting_delay = 1U;
                run->wake_mono_ms = eng->clock->mono_ms + (uint64_t)s->u.delay_ms;
                return;
            case HAUS_STEP_CONDITION:
                if (!haus_eval_condition(eng, &s->u.condition)) {
                    haus_finish_run(eng, run, HAUS_RUN_SKIPPED_CONDITION);
                    return;
                }
                run->step_index++;
                break;
            case HAUS_STEP_REPEAT_BEGIN:
                if (s->u.repeat_count > HAUS_MAX_LOOP_ITERATIONS) {
                    haus_diag_record(eng->diag, eng->clock->mono_ms, HAUS_DIAG_SUBSYS_AUTO,
                                     HAUS_DIAG_LOOP_LIMIT, (int32_t)run->rule_id);
                    haus_finish_run(eng, run, HAUS_RUN_LOOP_LIMIT);
                    return;
                }
                run->in_repeat = 1U;
                run->repeat_remaining = s->u.repeat_count;
                run->repeat_body_start = (uint8_t)(run->step_index + 1U);
                run->step_index++;
                break;
            case HAUS_STEP_REPEAT_END:
                if (run->in_repeat && run->repeat_remaining > 1U) {
                    run->repeat_remaining--;
                    run->step_index = run->repeat_body_start;
                } else {
                    run->in_repeat = 0U;
                    run->step_index++;
                }
                break;
        }
    }
    if (run->active) {
        haus_run_status_t st =
            (run->commands_sent == 0U && run->commands_deduped > 0U) ? HAUS_RUN_DEDUPED
                                                                     : HAUS_RUN_COMPLETED;
        haus_finish_run(eng, run, st);
    }
}

static uint32_t haus_active_for_rule(const haus_auto_engine_t *eng, uint32_t rule_id) {
    uint32_t n = 0;
    for (size_t i = 0; i < HAUS_MAX_ACTIVE_RUNS; ++i) {
        if (eng->runs[i].active && eng->runs[i].rule_id == rule_id) n++;
    }
    return n;
}

static bool haus_launch_run(haus_auto_engine_t *eng, uint16_t slot_idx, haus_trigger_kind_t kind,
                            uint64_t trigger_seq, uint8_t cascade_depth) {
    haus_rule_slot_t *slot = &eng->rules[slot_idx];
    if (!slot->in_use || !slot->enabled) return false;
    if (cascade_depth >= HAUS_MAX_CASCADE_DEPTH) {
        haus_active_run_t dummy;
        memset(&dummy, 0, sizeof(dummy));
        dummy.run_id = ++eng->next_run_id;
        dummy.rule_id = slot->rule_id;
        dummy.trigger_kind = (uint8_t)kind;
        dummy.trigger_seq = trigger_seq;
        dummy.started_mono_ms = eng->clock->mono_ms;
        haus_diag_record(eng->diag, eng->clock->mono_ms, HAUS_DIAG_SUBSYS_AUTO,
                         HAUS_DIAG_LOOP_LIMIT, (int32_t)slot->rule_id);
        haus_record_history(eng, &dummy, HAUS_RUN_LOOP_LIMIT);
        return false;
    }
    if (!haus_eval_rule_conditions(eng, slot)) {
        haus_active_run_t dummy;
        memset(&dummy, 0, sizeof(dummy));
        dummy.run_id = ++eng->next_run_id;
        dummy.rule_id = slot->rule_id;
        dummy.trigger_kind = (uint8_t)kind;
        dummy.trigger_seq = trigger_seq;
        dummy.started_mono_ms = eng->clock->mono_ms;
        haus_record_history(eng, &dummy, HAUS_RUN_SKIPPED_CONDITION);
        return false;
    }

    uint32_t running = haus_active_for_rule(eng, slot->rule_id);
    if (running > 0U) {
        switch (slot->mode) {
            case HAUS_MODE_SINGLE:
                return false;
            case HAUS_MODE_RESTART:
                for (size_t i = 0; i < HAUS_MAX_ACTIVE_RUNS; ++i) {
                    if (eng->runs[i].active && eng->runs[i].rule_id == slot->rule_id) {
                        haus_record_history(eng, &eng->runs[i], HAUS_RUN_CANCELLED);
                        eng->runs[i].active = 0U;
                    }
                }
                break;
            case HAUS_MODE_QUEUED:
                if (!haus_queue_push(eng, slot_idx, slot->rule_id, kind, trigger_seq,
                                     cascade_depth)) {
                    eng->queue_drops++;
                    haus_diag_record(eng->diag, eng->clock->mono_ms, HAUS_DIAG_SUBSYS_AUTO,
                                     HAUS_DIAG_QUEUE_OVERFLOW, (int32_t)slot->rule_id);
                    return false;
                }
                return true;
            case HAUS_MODE_PARALLEL:
                if (running >= slot->max_parallel) return false;
                break;
        }
    }

    haus_active_run_t *free_run = NULL;
    for (size_t i = 0; i < HAUS_MAX_ACTIVE_RUNS; ++i) {
        if (!eng->runs[i].active) {
            free_run = &eng->runs[i];
            break;
        }
    }
    if (!free_run) return false;

    memset(free_run, 0, sizeof(*free_run));
    free_run->active = 1U;
    free_run->run_id = ++eng->next_run_id;
    free_run->rule_id = slot->rule_id;
    free_run->rule_slot = slot_idx;
    free_run->trigger_kind = (uint8_t)kind;
    free_run->trigger_seq = trigger_seq;
    free_run->cascade_depth = cascade_depth;
    free_run->started_mono_ms = eng->clock->mono_ms;
    haus_step_run(eng, free_run);
    return true;
}

static void haus_start_next_queued(haus_auto_engine_t *eng, uint16_t slot_idx) {
    if (slot_idx >= HAUS_MAX_RULES || !eng->rules[slot_idx].in_use) return;
    uint32_t rule_id = eng->rules[slot_idx].rule_id;
    if (haus_active_for_rule(eng, rule_id) > 0U) return;
    for (size_t i = 0; i < HAUS_GLOBAL_QUEUE_CAP; ++i) {
        if (eng->queue[i].in_use && eng->queue[i].rule_id == rule_id) {
            haus_queued_trigger_t next = eng->queue[i];
            eng->queue[i].in_use = 0U;
            haus_launch_run(eng, slot_idx, (haus_trigger_kind_t)next.trigger_kind, next.trigger_seq,
                            next.cascade_depth);
            return;
        }
    }
}

bool haus_auto_init(haus_auto_engine_t *eng, haus_clock_t *clock, haus_diag_ring_t *diag,
                    haus_auto_ports_t ports) {
    if (!eng || !clock || !ports.read_state || !ports.dispatch_cmd) return false;
    memset(eng, 0, sizeof(*eng));
    eng->clock = clock;
    eng->diag = diag;
    eng->ports = ports;
    eng->dedup_window_ms = HAUS_DEFAULT_DEDUP_WINDOW_MS;
    return true;
}

bool haus_auto_register_scene(haus_auto_engine_t *eng, const haus_scene_t *scene) {
    if (!eng || !scene || scene->scene_id == 0U || scene->action_count == 0U ||
        scene->action_count > HAUS_MAX_SCENE_ACTIONS)
        return false;
    for (uint8_t i = 0; i < scene->action_count; ++i) {
        if (scene->actions[i].endpoint_id == 0U || scene->actions[i].command_id == 0U) return false;
    }
    size_t free_idx = HAUS_MAX_SCENES;
    for (size_t i = 0; i < HAUS_MAX_SCENES; ++i) {
        if (eng->scene_used[i] && eng->scenes[i].scene_id == scene->scene_id) {
            eng->scenes[i] = *scene;
            return true;
        }
        if (!eng->scene_used[i] && free_idx == HAUS_MAX_SCENES) free_idx = i;
    }
    if (free_idx == HAUS_MAX_SCENES) return false;
    eng->scene_used[free_idx] = 1U;
    eng->scenes[free_idx] = *scene;
    return true;
}

bool haus_auto_register_rule(haus_auto_engine_t *eng, const haus_rule_t *rule) {
    if (!eng || !haus_validate_rule(rule)) return false;
    uint16_t free_idx = HAUS_MAX_RULES;
    for (uint16_t i = 0; i < HAUS_MAX_RULES; ++i) {
        if (eng->rules[i].in_use && eng->rules[i].rule_id == rule->rule_id) {
            haus_auto_cancel_rule(eng, rule->rule_id);
            // Check capacity after releasing existing slices.
            uint16_t avail_t = (uint16_t)(HAUS_POOL_TRIGGERS - eng->trig_used +
                                          eng->rules[i].trigger_count);
            uint16_t avail_c =
                (uint16_t)(HAUS_POOL_CONDS - eng->cond_used + eng->rules[i].cond_count);
            uint16_t avail_s =
                (uint16_t)(HAUS_POOL_STEPS - eng->step_used + eng->rules[i].step_count);
            if (rule->trigger_count > avail_t || rule->cond_count > avail_c ||
                rule->step_count > avail_s)
                return false;
            haus_arena_release_slot(eng, i);
            return haus_arena_store_slot(eng, i, rule);
        }
        if (!eng->rules[i].in_use && free_idx == HAUS_MAX_RULES) free_idx = i;
    }
    if (free_idx == HAUS_MAX_RULES) return false;
    return haus_arena_store_slot(eng, free_idx, rule);
}

uint32_t haus_auto_cancel_rule(haus_auto_engine_t *eng, uint32_t rule_id) {
    if (!eng || rule_id == 0U) return 0;
    uint32_t cancelled = 0;
    for (size_t i = 0; i < HAUS_GLOBAL_QUEUE_CAP; ++i) {
        if (eng->queue[i].in_use && eng->queue[i].rule_id == rule_id) {
            eng->queue[i].in_use = 0U;
            cancelled++;
        }
    }
    for (size_t i = 0; i < HAUS_MAX_ACTIVE_RUNS; ++i) {
        if (eng->runs[i].active && eng->runs[i].rule_id == rule_id) {
            haus_record_history(eng, &eng->runs[i], HAUS_RUN_CANCELLED);
            eng->runs[i].active = 0U;
            cancelled++;
        }
    }
    return cancelled;
}

bool haus_auto_unregister_rule(haus_auto_engine_t *eng, uint32_t rule_id) {
    if (!eng || rule_id == 0U) return false;
    haus_auto_cancel_rule(eng, rule_id);
    for (uint16_t i = 0; i < HAUS_MAX_RULES; ++i) {
        if (eng->rules[i].in_use && eng->rules[i].rule_id == rule_id) {
            haus_arena_release_slot(eng, i);
            return true;
        }
    }
    return false;
}

uint32_t haus_auto_dispatch_state(haus_auto_engine_t *eng, uint32_t endpoint_id,
                                  uint16_t property_id, int32_t prev_value, int32_t next_value,
                                  uint64_t trigger_seq) {
    if (!eng || endpoint_id == 0U) return 0;
    uint32_t triggered = 0;
    for (uint16_t i = 0; i < HAUS_MAX_RULES; ++i) {
        haus_rule_slot_t *slot = &eng->rules[i];
        if (!slot->in_use || !slot->enabled) continue;
        for (uint8_t t = 0; t < slot->trigger_count; ++t) {
            const haus_trigger_t *tr = &eng->trig_pool[slot->trig_off + t];
            if (tr->kind == HAUS_TRIG_STATE && tr->u.state.endpoint_id == endpoint_id &&
                tr->u.state.property_id == property_id) {
                if ((tr->u.state.flags & HAUS_TRIG_FLAG_MATCH_FROM) &&
                    prev_value != tr->u.state.from_value)
                    continue;
                if ((tr->u.state.flags & HAUS_TRIG_FLAG_MATCH_TO) &&
                    next_value != tr->u.state.to_value)
                    continue;
                if (haus_launch_run(eng, i, HAUS_TRIG_STATE, trigger_seq,
                                    eng->current_cascade_depth))
                    triggered++;
                break;
            }
            if (tr->kind == HAUS_TRIG_NUMERIC && tr->u.numeric.endpoint_id == endpoint_id &&
                tr->u.numeric.property_id == property_id) {
                bool has_above = (tr->u.numeric.flags & HAUS_TRIG_FLAG_HAS_ABOVE) != 0U;
                bool has_below = (tr->u.numeric.flags & HAUS_TRIG_FLAG_HAS_BELOW) != 0U;
                bool prev_in = (!has_above || prev_value > tr->u.numeric.above) &&
                               (!has_below || prev_value < tr->u.numeric.below);
                bool next_in = (!has_above || next_value > tr->u.numeric.above) &&
                               (!has_below || next_value < tr->u.numeric.below);
                if (!prev_in && next_in) {
                    if (haus_launch_run(eng, i, HAUS_TRIG_NUMERIC, trigger_seq,
                                        eng->current_cascade_depth))
                        triggered++;
                    break;
                }
            }
        }
    }
    return triggered;
}

uint32_t haus_auto_dispatch_event(haus_auto_engine_t *eng, uint32_t event_type_id,
                                  uint32_t endpoint_id, uint64_t trigger_seq) {
    if (!eng || event_type_id == 0U) return 0;
    uint32_t triggered = 0;
    for (uint16_t i = 0; i < HAUS_MAX_RULES; ++i) {
        haus_rule_slot_t *slot = &eng->rules[i];
        if (!slot->in_use || !slot->enabled) continue;
        for (uint8_t t = 0; t < slot->trigger_count; ++t) {
            const haus_trigger_t *tr = &eng->trig_pool[slot->trig_off + t];
            if (tr->kind == HAUS_TRIG_EVENT && tr->u.event.event_type_id == event_type_id &&
                (tr->u.event.endpoint_id == 0U || tr->u.event.endpoint_id == endpoint_id)) {
                if (haus_launch_run(eng, i, HAUS_TRIG_EVENT, trigger_seq,
                                    eng->current_cascade_depth))
                    triggered++;
                break;
            }
        }
    }
    return triggered;
}

uint32_t haus_auto_tick(haus_auto_engine_t *eng) {
    if (!eng) return 0;
    uint32_t progressed = 0;
    for (size_t i = 0; i < HAUS_MAX_ACTIVE_RUNS; ++i) {
        if (eng->runs[i].active && eng->runs[i].waiting_delay &&
            eng->clock->mono_ms >= eng->runs[i].wake_mono_ms) {
            haus_step_run(eng, &eng->runs[i]);
            progressed++;
        }
    }
    haus_local_time_t lt;
    if (!haus_clock_local_time(eng->clock, &lt)) {
        eng->has_last_tick_time = 0U;
        return progressed;
    }
    uint16_t cur_min = (uint16_t)(lt.hour * 60U + lt.minute);
    bool can_catchup = eng->has_last_tick_time && eng->last_tick_date == lt.yyyymmdd &&
                       cur_min > eng->last_tick_min &&
                       (uint16_t)(cur_min - eng->last_tick_min) <= HAUS_TIME_CATCHUP_MAX_MIN;

    for (uint16_t i = 0; i < HAUS_MAX_RULES; ++i) {
        haus_rule_slot_t *slot = &eng->rules[i];
        if (!slot->in_use || !slot->enabled) continue;
        for (uint8_t t = 0; t < slot->trigger_count; ++t) {
            uint16_t tidx = (uint16_t)(slot->trig_off + t);
            const haus_trigger_t *tr = &eng->trig_pool[tidx];
            if (tr->kind != HAUS_TRIG_TIME) continue;
            if ((tr->u.time.weekdays_mask & (1U << lt.weekday)) == 0U) continue;
            if (eng->trig_fire_date[tidx] == lt.yyyymmdd) continue;
            uint16_t target_min = (uint16_t)(tr->u.time.hour * 60U + tr->u.time.minute);
            bool in_gap = haus_is_dst_spring_gap(&eng->clock->tz, lt.yyyymmdd, target_min);
            bool fire = (!in_gap && cur_min == target_min);
            if (!fire && !in_gap && can_catchup && target_min > eng->last_tick_min &&
                target_min <= cur_min)
                fire = true;
            if (!fire && in_gap && tr->u.time.dst_gap_policy == HAUS_DST_GAP_SHIFT_FORWARD &&
                cur_min >= target_min)
                fire = true;
            if (fire) {
                eng->trig_fire_date[tidx] = lt.yyyymmdd;
                uint64_t seq = ((uint64_t)lt.yyyymmdd << 16) | (uint64_t)target_min;
                if (haus_launch_run(eng, i, HAUS_TRIG_TIME, seq, 0U)) progressed++;
            }
        }
    }
    eng->has_last_tick_time = 1U;
    eng->last_tick_date = lt.yyyymmdd;
    eng->last_tick_min = cur_min;
    return progressed;
}

uint32_t haus_auto_active_rule_count(const haus_auto_engine_t *eng) {
    if (!eng) return 0;
    uint32_t n = 0;
    for (size_t i = 0; i < HAUS_MAX_RULES; ++i) {
        if (eng->rules[i].in_use && eng->rules[i].enabled) n++;
    }
    return n;
}

haus_arena_usage_t haus_auto_arena_usage(const haus_auto_engine_t *eng) {
    haus_arena_usage_t u = {0, 0, 0, 0};
    if (!eng) return u;
    for (size_t i = 0; i < HAUS_MAX_RULES; ++i) {
        if (eng->rules[i].in_use) u.rules_used++;
    }
    u.triggers_used = eng->trig_used;
    u.conds_used = eng->cond_used;
    u.steps_used = eng->step_used;
    return u;
}

bool haus_auto_history_latest(const haus_auto_engine_t *eng, uint32_t offset_from_newest,
                              haus_history_record_t *out) {
    if (!eng || !out || offset_from_newest >= eng->history_count) return false;
    uint32_t idx =
        (eng->history_head + HAUS_MAX_HISTORY - 1U - offset_from_newest) % HAUS_MAX_HISTORY;
    *out = eng->history[idx];
    return true;
}
