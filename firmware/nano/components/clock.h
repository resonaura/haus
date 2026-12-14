/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stdint.h>

// Minimum plausible wall clock (2026-01-01T00:00:00Z). Never trust 1970 epoch.
#define HAUS_MIN_TRUSTED_UTC_S 1767225600LL
#define HAUS_MAX_TRUSTED_UTC_S 4102444800LL
#define HAUS_DEFAULT_NTP_MAX_AGE_MS (86400ULL * 1000ULL)

typedef enum {
    HAUS_DST_GAP_SKIP = 0,
    HAUS_DST_GAP_SHIFT_FORWARD = 1,
} haus_dst_gap_policy_t;

// Explicit timezone + DST window rule. Offsets are minutes east of UTC (e.g. -420 for UTC-7).
// When dst_enabled is true, DST applies for utc_s in [dst_start_utc_s, dst_end_utc_s).
typedef struct {
    int16_t std_offset_min;
    int16_t dst_offset_min;
    bool dst_enabled;
    int64_t dst_start_utc_s;
    int64_t dst_end_utc_s;
} haus_tz_rule_t;

typedef struct {
    int32_t year;
    uint8_t month;    // 1..12
    uint8_t day;      // 1..31
    uint8_t weekday;  // 0=Sun, 1=Mon .. 6=Sat
    uint8_t hour;     // 0..23
    uint8_t minute;   // 0..59
    uint8_t second;   // 0..59
    bool is_dst;
    int16_t offset_min;
    uint32_t yyyymmdd;
} haus_local_time_t;

// Strictly separates monotonic uptime from trusted wall time.
typedef struct {
    uint64_t mono_ms;
    int64_t wall_base_utc_s;
    uint64_t wall_sync_mono_ms;
    uint64_t ntp_max_age_ms;
    bool wall_synced;
    bool ntp_lost;
    haus_tz_rule_t tz;
} haus_clock_t;

static inline bool haus_tz_valid(const haus_tz_rule_t *tz) {
    if (!tz) return false;
    if (tz->std_offset_min < -720 || tz->std_offset_min > 840) return false;
    if (tz->dst_offset_min < -720 || tz->dst_offset_min > 840) return false;
    if (tz->dst_enabled && tz->dst_end_utc_s <= tz->dst_start_utc_s) return false;
    return true;
}

static inline void haus_clock_init(haus_clock_t *clk, uint64_t initial_mono_ms,
                                   const haus_tz_rule_t *tz) {
    clk->mono_ms = initial_mono_ms;
    clk->wall_base_utc_s = 0;
    clk->wall_sync_mono_ms = 0;
    clk->ntp_max_age_ms = HAUS_DEFAULT_NTP_MAX_AGE_MS;
    clk->wall_synced = false;
    clk->ntp_lost = true;
    if (tz && haus_tz_valid(tz)) {
        clk->tz = *tz;
    } else {
        clk->tz.std_offset_min = 0;
        clk->tz.dst_offset_min = 0;
        clk->tz.dst_enabled = false;
        clk->tz.dst_start_utc_s = 0;
        clk->tz.dst_end_utc_s = 0;
    }
}

static inline bool haus_clock_advance_mono(haus_clock_t *clk, uint64_t next_mono_ms) {
    if (!clk || next_mono_ms < clk->mono_ms) return false;
    clk->mono_ms = next_mono_ms;
    if (clk->wall_synced && (clk->mono_ms - clk->wall_sync_mono_ms) > clk->ntp_max_age_ms) {
        clk->ntp_lost = true;
    }
    return true;
}

static inline bool haus_clock_sync_wall(haus_clock_t *clk, int64_t utc_s) {
    if (!clk || utc_s < HAUS_MIN_TRUSTED_UTC_S || utc_s > HAUS_MAX_TRUSTED_UTC_S) return false;
    clk->wall_base_utc_s = utc_s;
    clk->wall_sync_mono_ms = clk->mono_ms;
    clk->wall_synced = true;
    clk->ntp_lost = false;
    return true;
}

static inline void haus_clock_mark_ntp_lost(haus_clock_t *clk) {
    if (!clk) return;
    clk->ntp_lost = true;
}

static inline bool haus_clock_wall_trusted(const haus_clock_t *clk) {
    if (!clk || !clk->wall_synced || clk->ntp_lost) return false;
    return (clk->mono_ms - clk->wall_sync_mono_ms) <= clk->ntp_max_age_ms;
}

static inline bool haus_clock_wall_utc(const haus_clock_t *clk, int64_t *out_utc_s) {
    if (!haus_clock_wall_trusted(clk) || !out_utc_s) return false;
    uint64_t elapsed_s = (clk->mono_ms - clk->wall_sync_mono_ms) / 1000ULL;
    *out_utc_s = clk->wall_base_utc_s + (int64_t)elapsed_s;
    return true;
}

static inline bool haus_tz_is_dst_at(const haus_tz_rule_t *tz, int64_t utc_s) {
    if (!tz || !tz->dst_enabled) return false;
    return utc_s >= tz->dst_start_utc_s && utc_s < tz->dst_end_utc_s;
}

static inline void haus_utc_to_local(int64_t utc_s, const haus_tz_rule_t *tz,
                                     haus_local_time_t *out) {
    bool is_dst = haus_tz_is_dst_at(tz, utc_s);
    int16_t offset_min = tz ? (is_dst ? tz->dst_offset_min : tz->std_offset_min) : 0;
    int64_t local_s = utc_s + (int64_t)offset_min * 60LL;
    int64_t days = local_s >= 0 ? (local_s / 86400LL) : ((local_s - 86399LL) / 86400LL);
    int64_t rem = local_s - days * 86400LL;
    // Civil date from Unix days (Howard Hinnant algorithm).
    int64_t z = days + 719468LL;
    int64_t era = (z >= 0 ? z : z - 146096LL) / 146097LL;
    uint64_t doe = (uint64_t)(z - era * 146097LL);
    uint64_t yoe = (doe - doe / 1460ULL + doe / 36524ULL - doe / 146096ULL) / 365ULL;
    int64_t y = (int64_t)yoe + era * 400LL;
    uint64_t doy = doe - (365ULL * yoe + yoe / 4ULL - yoe / 100ULL);
    uint64_t mp = (5ULL * doy + 2ULL) / 153ULL;
    uint8_t d = (uint8_t)(doy - (153ULL * mp + 2ULL) / 5ULL + 1ULL);
    uint8_t m = (uint8_t)(mp < 10ULL ? mp + 3ULL : mp - 9ULL);
    y += (m <= 2U) ? 1 : 0;

    int64_t wd = (days + 4LL) % 7LL;
    if (wd < 0) wd += 7LL;

    out->year = (int32_t)y;
    out->month = m;
    out->day = d;
    out->weekday = (uint8_t)wd;
    out->hour = (uint8_t)(rem / 3600LL);
    out->minute = (uint8_t)((rem % 3600LL) / 60LL);
    out->second = (uint8_t)(rem % 60LL);
    out->is_dst = is_dst;
    out->offset_min = offset_min;
    out->yyyymmdd = (uint32_t)out->year * 10000U + (uint32_t)out->month * 100U + (uint32_t)out->day;
}

static inline bool haus_clock_local_time(const haus_clock_t *clk, haus_local_time_t *out) {
    int64_t utc_s = 0;
    if (!haus_clock_wall_utc(clk, &utc_s)) return false;
    haus_utc_to_local(utc_s, &clk->tz, out);
    return true;
}

static inline bool haus_schedule_time_valid(uint8_t hour, uint8_t minute, uint8_t weekdays_mask) {
    return hour <= 23U && minute <= 59U && (weekdays_mask & 0x7fU) != 0U &&
           (weekdays_mask & 0x80U) == 0U;
}

// Returns true when local_minute falls inside the nonexistent spring-forward DST gap
// on the calendar day of the tz->dst_start_utc_s transition.
static inline bool haus_is_dst_spring_gap(const haus_tz_rule_t *tz, uint32_t yyyymmdd,
                                          uint16_t target_min) {
    if (!tz || !tz->dst_enabled || tz->dst_offset_min <= tz->std_offset_min) return false;
    haus_local_time_t before_jump;
    haus_utc_to_local(tz->dst_start_utc_s - 1LL, tz, &before_jump);
    haus_local_time_t at_jump;
    haus_utc_to_local(tz->dst_start_utc_s, tz, &at_jump);
    if (at_jump.yyyymmdd != yyyymmdd) return false;
    uint16_t start_min = (uint16_t)(before_jump.hour * 60U + before_jump.minute + 1U);
    uint16_t end_min = (uint16_t)(at_jump.hour * 60U + at_jump.minute);
    return target_min >= start_min && target_min < end_min;
}
