/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Monotonic and trusted wall time, time zones and DST rules (C ABI). */

#pragma once

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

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

bool haus_tz_valid(const haus_tz_rule_t *tz);
void haus_clock_init(haus_clock_t *clk, uint64_t initial_mono_ms, const haus_tz_rule_t *tz);
bool haus_clock_advance_mono(haus_clock_t *clk, uint64_t next_mono_ms);
bool haus_clock_sync_wall(haus_clock_t *clk, int64_t utc_s);
void haus_clock_mark_ntp_lost(haus_clock_t *clk);
bool haus_clock_wall_trusted(const haus_clock_t *clk);
bool haus_clock_wall_utc(const haus_clock_t *clk, int64_t *out_utc_s);
bool haus_tz_is_dst_at(const haus_tz_rule_t *tz, int64_t utc_s);
void haus_utc_to_local(int64_t utc_s, const haus_tz_rule_t *tz, haus_local_time_t *out);
bool haus_clock_local_time(const haus_clock_t *clk, haus_local_time_t *out);
bool haus_schedule_time_valid(uint8_t hour, uint8_t minute, uint8_t weekdays_mask);
// True when target_min falls inside the nonexistent spring-forward gap on the transition day.
bool haus_is_dst_spring_gap(const haus_tz_rule_t *tz, uint32_t yyyymmdd, uint16_t target_min);

#ifdef __cplusplus
}
#endif
