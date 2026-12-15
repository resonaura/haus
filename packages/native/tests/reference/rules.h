/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

/*
 * C11 reference kept for the differential test of the C++23 rule engine (Phase 78 §5.2): the
 * former firmware/nano/components/rules.h, unchanged except for its includes (the diagnostic
 * codes now live in haus/automation.h).
 */

#include "haus/automation.h"

#include <string.h>

static inline uint64_t haus_fnv64_mix(uint64_t h, uint64_t v) {
    for (unsigned i = 0; i < 8U; ++i) {
        h ^= (v >> (i * 8U)) & 0xffULL;
        h *= 1099511628211ULL;
    }
    return h;
}

static inline uint64_t haus_make_dedup_key(uint32_t rule_id, uint64_t trigger_seq,
                                           uint8_t step_index, uint8_t sub_index,
                                           uint16_t step_ordinal, const haus_device_cmd_t *cmd) {
    uint64_t h = 14695981039346656037ULL;
    h = haus_fnv64_mix(h, rule_id);
    h = haus_fnv64_mix(h, trigger_seq);
    h = haus_fnv64_mix(h, ((uint64_t)step_ordinal << 16) | ((uint64_t)step_index << 8) |
                              (uint64_t)sub_index);
    h = haus_fnv64_mix(h, cmd->endpoint_id);
    h = haus_fnv64_mix(h, cmd->command_id);
    h = haus_fnv64_mix(h, (uint64_t)(uint32_t)cmd->arg_i32);
    return h ? h : 1ULL;
}

static inline bool haus_dedup_seen_or_add(haus_auto_engine_t *eng, uint64_t key) {
    uint64_t now = eng->clock->mono_ms;
    for (size_t i = 0; i < HAUS_MAX_DEDUP_ENTRIES; ++i) {
        if (eng->dedup[i].in_use && eng->dedup[i].key == key && now >= eng->dedup[i].mono_ms &&
            (now - eng->dedup[i].mono_ms) <= eng->dedup_window_ms) {
            return true;
        }
    }
    eng->dedup[eng->dedup_head].in_use = 1U;
    eng->dedup[eng->dedup_head].key = key;
    eng->dedup[eng->dedup_head].mono_ms = now;
    eng->dedup_head = (eng->dedup_head + 1U) % HAUS_MAX_DEDUP_ENTRIES;
    return false;
}

static inline void haus_record_history(haus_auto_engine_t *eng, const haus_active_run_t *run,
                                       haus_run_status_t status) {
    haus_history_record_t *rec = &eng->history[eng->history_head];
    rec->run_id = run->run_id;
    rec->rule_id = run->rule_id;
    rec->trigger_kind = run->trigger_kind;
    rec->trigger_seq = run->trigger_seq;
    rec->started_mono_ms = run->started_mono_ms;
    rec->finished_mono_ms = eng->clock->mono_ms;
    rec->status = (uint8_t)status;
    rec->steps_executed = run->steps_executed;
    rec->commands_sent = run->commands_sent;
    rec->commands_deduped = run->commands_deduped;
    eng->history_head = (eng->history_head + 1U) % HAUS_MAX_HISTORY;
    if (eng->history_count < HAUS_MAX_HISTORY) eng->history_count++;
}

static inline bool haus_validate_condition(const haus_condition_t *c) {
    if (!c) return false;
    if (c->kind == HAUS_COND_STATE) return c->u.state.endpoint_id != 0U && c->u.state.op <= HAUS_OP_LTE;
    if (c->kind == HAUS_COND_TIME) {
        if (c->u.time.after_min >= 1440U || c->u.time.before_min >= 1440U) return false;
        if (c->u.time.weekdays_mask != 0U && ((c->u.time.weekdays_mask & 0x80U) != 0U)) return false;
        return true;
    }
    return false;
}

static inline bool haus_validate_rule(const haus_rule_t *r) {
    if (!r || r->rule_id == 0U) return false;
    if (r->trigger_count == 0U || r->trigger_count > HAUS_MAX_TRIGGERS_PER_RULE) return false;
    if (r->cond_count > HAUS_MAX_CONDS_PER_RULE) return false;
    if (r->step_count == 0U || r->step_count > HAUS_MAX_STEPS_PER_RULE) return false;
    if (r->mode > HAUS_MODE_PARALLEL) return false;
    if (r->mode == HAUS_MODE_PARALLEL &&
        (r->max_parallel == 0U || r->max_parallel > HAUS_MAX_ACTIVE_RUNS))
        return false;
    for (uint8_t i = 0; i < r->trigger_count; ++i) {
        const haus_trigger_t *t = &r->triggers[i];
        switch (t->kind) {
            case HAUS_TRIG_STATE:
                if (t->u.state.endpoint_id == 0U) return false;
                break;
            case HAUS_TRIG_NUMERIC: {
                bool has_above = (t->u.numeric.flags & HAUS_TRIG_FLAG_HAS_ABOVE) != 0U;
                bool has_below = (t->u.numeric.flags & HAUS_TRIG_FLAG_HAS_BELOW) != 0U;
                if (t->u.numeric.endpoint_id == 0U || (!has_above && !has_below)) return false;
                if (has_above && has_below && t->u.numeric.below <= t->u.numeric.above) return false;
                break;
            }
            case HAUS_TRIG_EVENT:
                if (t->u.event.event_type_id == 0U) return false;
                break;
            case HAUS_TRIG_TIME:
                if (!haus_schedule_time_valid(t->u.time.hour, t->u.time.minute,
                                              t->u.time.weekdays_mask))
                    return false;
                if (t->u.time.dst_gap_policy > HAUS_DST_GAP_SHIFT_FORWARD) return false;
                break;
            default:
                return false;
        }
    }
    for (uint8_t i = 0; i < r->cond_count; ++i) {
        if (!haus_validate_condition(&r->conditions[i])) return false;
    }
    bool open_repeat = false;
    for (uint8_t i = 0; i < r->step_count; ++i) {
        const haus_step_t *s = &r->steps[i];
        switch (s->kind) {
            case HAUS_STEP_DEVICE_CMD:
                if (s->u.cmd.endpoint_id == 0U || s->u.cmd.command_id == 0U) return false;
                break;
            case HAUS_STEP_SCENE:
                if (s->u.scene_id == 0U) return false;
                break;
            case HAUS_STEP_DELAY:
                if (s->u.delay_ms == 0U) return false;
                break;
            case HAUS_STEP_CONDITION:
                if (!haus_validate_condition(&s->u.condition)) return false;
                break;
            case HAUS_STEP_REPEAT_BEGIN:
                if (open_repeat || s->u.repeat_count == 0U) return false;
                open_repeat = true;
                break;
            case HAUS_STEP_REPEAT_END:
                if (!open_repeat) return false;
                open_repeat = false;
                break;
            default:
                return false;
        }
    }
    return !open_repeat;
}

static inline bool haus_eval_condition(haus_auto_engine_t *eng, const haus_condition_t *c) {
    bool raw = false;
    if (c->kind == HAUS_COND_STATE) {
        int32_t current = 0;
        if (!eng->ports.read_state(eng->ports.ctx, c->u.state.endpoint_id, c->u.state.property_id,
                                   &current))
            return false;
        switch (c->u.state.op) {
            case HAUS_OP_EQ: raw = (current == c->u.state.value); break;
            case HAUS_OP_NEQ: raw = (current != c->u.state.value); break;
            case HAUS_OP_GT: raw = (current > c->u.state.value); break;
            case HAUS_OP_GTE: raw = (current >= c->u.state.value); break;
            case HAUS_OP_LT: raw = (current < c->u.state.value); break;
            case HAUS_OP_LTE: raw = (current <= c->u.state.value); break;
        }
    } else if (c->kind == HAUS_COND_TIME) {
        haus_local_time_t lt;
        // Fail closed when wall time is untrusted (before NTP or during NTP loss).
        if (!haus_clock_local_time(eng->clock, &lt)) {
            haus_diag_record(eng->diag, eng->clock->mono_ms, HAUS_DIAG_SUBSYS_AUTO,
                             HAUS_DIAG_UNTRUSTED_WALL, 0);
            return false;
        }
        if (c->u.time.weekdays_mask != 0U &&
            ((c->u.time.weekdays_mask & (1U << lt.weekday)) == 0U)) {
            raw = false;
        } else {
            uint16_t cur = (uint16_t)(lt.hour * 60U + lt.minute);
            if (c->u.time.after_min == c->u.time.before_min) {
                raw = true;
            } else if (c->u.time.after_min < c->u.time.before_min) {
                raw = (cur >= c->u.time.after_min && cur < c->u.time.before_min);
            } else {
                raw = (cur >= c->u.time.after_min || cur < c->u.time.before_min);
            }
        }
    }
    return c->negate ? !raw : raw;
}

static inline bool haus_eval_rule_conditions(haus_auto_engine_t *eng,
                                             const haus_rule_slot_t *slot) {
    if (slot->cond_count == 0U) return true;
    if (slot->cond_combine == HAUS_COND_COMBINE_OR) {
        for (uint8_t i = 0; i < slot->cond_count; ++i) {
            if (haus_eval_condition(eng, &eng->cond_pool[slot->cond_off + i])) return true;
        }
        return false;
    }
    for (uint8_t i = 0; i < slot->cond_count; ++i) {
        if (!haus_eval_condition(eng, &eng->cond_pool[slot->cond_off + i])) return false;
    }
    return true;
}

static inline const haus_scene_t *haus_find_scene(const haus_auto_engine_t *eng,
                                                  uint32_t scene_id) {
    for (size_t i = 0; i < HAUS_MAX_SCENES; ++i) {
        if (eng->scene_used[i] && eng->scenes[i].scene_id == scene_id) return &eng->scenes[i];
    }
    return NULL;
}

static inline void haus_arena_release_slot(haus_auto_engine_t *eng, uint16_t slot_idx) {
    haus_rule_slot_t *s = &eng->rules[slot_idx];
    if (!s->in_use) return;
    if (s->trigger_count > 0U) {
        uint16_t off = s->trig_off, cnt = s->trigger_count;
        uint16_t tail = (uint16_t)(eng->trig_used - (off + cnt));
        if (tail > 0U) {
            memmove(&eng->trig_pool[off], &eng->trig_pool[off + cnt], tail * sizeof(haus_trigger_t));
            memmove(&eng->trig_fire_date[off], &eng->trig_fire_date[off + cnt],
                    tail * sizeof(uint32_t));
        }
        eng->trig_used = (uint16_t)(eng->trig_used - cnt);
        for (size_t i = 0; i < HAUS_MAX_RULES; ++i) {
            if (eng->rules[i].in_use && i != slot_idx && eng->rules[i].trig_off > off) {
                eng->rules[i].trig_off = (uint16_t)(eng->rules[i].trig_off - cnt);
            }
        }
    }
    if (s->cond_count > 0U) {
        uint16_t off = s->cond_off, cnt = s->cond_count;
        uint16_t tail = (uint16_t)(eng->cond_used - (off + cnt));
        if (tail > 0U) {
            memmove(&eng->cond_pool[off], &eng->cond_pool[off + cnt],
                    tail * sizeof(haus_condition_t));
        }
        eng->cond_used = (uint16_t)(eng->cond_used - cnt);
        for (size_t i = 0; i < HAUS_MAX_RULES; ++i) {
            if (eng->rules[i].in_use && i != slot_idx && eng->rules[i].cond_off > off) {
                eng->rules[i].cond_off = (uint16_t)(eng->rules[i].cond_off - cnt);
            }
        }
    }
    if (s->step_count > 0U) {
        uint16_t off = s->step_off, cnt = s->step_count;
        uint16_t tail = (uint16_t)(eng->step_used - (off + cnt));
        if (tail > 0U) {
            memmove(&eng->step_pool[off], &eng->step_pool[off + cnt], tail * sizeof(haus_step_t));
        }
        eng->step_used = (uint16_t)(eng->step_used - cnt);
        for (size_t i = 0; i < HAUS_MAX_RULES; ++i) {
            if (eng->rules[i].in_use && i != slot_idx && eng->rules[i].step_off > off) {
                eng->rules[i].step_off = (uint16_t)(eng->rules[i].step_off - cnt);
            }
        }
    }
    memset(s, 0, sizeof(*s));
}

static inline bool haus_arena_store_slot(haus_auto_engine_t *eng, uint16_t slot_idx,
                                         const haus_rule_t *rule) {
    if ((uint32_t)eng->trig_used + rule->trigger_count > HAUS_POOL_TRIGGERS) return false;
    if ((uint32_t)eng->cond_used + rule->cond_count > HAUS_POOL_CONDS) return false;
    if ((uint32_t)eng->step_used + rule->step_count > HAUS_POOL_STEPS) return false;

    haus_rule_slot_t *s = &eng->rules[slot_idx];
    memset(s, 0, sizeof(*s));
    s->in_use = 1U;
    s->rule_id = rule->rule_id;
    s->enabled = rule->enabled;
    s->mode = rule->mode;
    s->max_parallel = rule->max_parallel;
    s->cond_combine = rule->cond_combine;
    s->trigger_count = rule->trigger_count;
    s->cond_count = rule->cond_count;
    s->step_count = rule->step_count;

    s->trig_off = eng->trig_used;
    memcpy(&eng->trig_pool[s->trig_off], rule->triggers,
           rule->trigger_count * sizeof(haus_trigger_t));
    memset(&eng->trig_fire_date[s->trig_off], 0, rule->trigger_count * sizeof(uint32_t));
    eng->trig_used = (uint16_t)(eng->trig_used + rule->trigger_count);

    s->cond_off = eng->cond_used;
    if (rule->cond_count > 0U) {
        memcpy(&eng->cond_pool[s->cond_off], rule->conditions,
               rule->cond_count * sizeof(haus_condition_t));
        eng->cond_used = (uint16_t)(eng->cond_used + rule->cond_count);
    }

    s->step_off = eng->step_used;
    memcpy(&eng->step_pool[s->step_off], rule->steps, rule->step_count * sizeof(haus_step_t));
    eng->step_used = (uint16_t)(eng->step_used + rule->step_count);
    return true;
}

static inline uint8_t haus_queue_count_for_rule(const haus_auto_engine_t *eng, uint32_t rule_id) {
    uint8_t n = 0;
    for (size_t i = 0; i < HAUS_GLOBAL_QUEUE_CAP; ++i) {
        if (eng->queue[i].in_use && eng->queue[i].rule_id == rule_id) n++;
    }
    return n;
}

static inline bool haus_queue_push(haus_auto_engine_t *eng, uint16_t slot_idx, uint32_t rule_id,
                                   haus_trigger_kind_t kind, uint64_t seq, uint8_t depth) {
    if (haus_queue_count_for_rule(eng, rule_id) >= HAUS_MAX_QUEUE_PER_RULE) return false;
    for (size_t i = 0; i < HAUS_GLOBAL_QUEUE_CAP; ++i) {
        if (!eng->queue[i].in_use) {
            eng->queue[i].in_use = 1U;
            eng->queue[i].rule_slot = slot_idx;
            eng->queue[i].rule_id = rule_id;
            eng->queue[i].trigger_kind = (uint8_t)kind;
            eng->queue[i].trigger_seq = seq;
            eng->queue[i].cascade_depth = depth;
            return true;
        }
    }
    return false;
}
