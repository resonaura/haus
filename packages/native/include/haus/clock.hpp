/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Clock of the shared native core (Phase 78 §5.2, §6.1): monotonic uptime kept strictly apart
 * from wall time, which is trusted only after a plausible sync and only while the sync is fresh;
 * explicit time-zone/DST windows; civil dates from Unix days (Howard Hinnant's algorithm);
 * spring-forward gap detection for schedules. Everything is constexpr and allocation-free.
 */

#pragma once

#include "haus/clock.h"

#include <cstdint>
#include <optional>

namespace haus::clock {

using Mono = std::uint64_t;
using Utc = std::int64_t;

constexpr bool tzValid(const haus_tz_rule_t &tz) {
    const auto inRange = [](std::int16_t offset) { return offset >= -720 && offset <= 840; };
    return inRange(tz.std_offset_min) && inRange(tz.dst_offset_min) &&
           (!tz.dst_enabled || tz.dst_end_utc_s > tz.dst_start_utc_s);
}

/** Uptime starts at `mono`; wall time is untrusted until synced; invalid zones mean UTC. */
constexpr void init(haus_clock_t &c, Mono mono, const haus_tz_rule_t *tz) {
    c.mono_ms = mono;
    c.wall_base_utc_s = 0;
    c.wall_sync_mono_ms = 0;
    c.ntp_max_age_ms = HAUS_DEFAULT_NTP_MAX_AGE_MS;
    c.wall_synced = false;
    c.ntp_lost = true;
    c.tz = tz != nullptr && tzValid(*tz) ? *tz : haus_tz_rule_t{};
}

/** Moves uptime forward (never back); a sync older than the maximum age is marked lost. */
constexpr bool advance(haus_clock_t &c, Mono next) {
    if (next < c.mono_ms) return false;
    c.mono_ms = next;
    if (c.wall_synced && c.mono_ms - c.wall_sync_mono_ms > c.ntp_max_age_ms) c.ntp_lost = true;
    return true;
}

/** Accepts a wall time only inside the plausible window (2026-01-01 .. 2100-01-01 UTC). */
constexpr bool sync(haus_clock_t &c, Utc utc) {
    if (utc < HAUS_MIN_TRUSTED_UTC_S || utc > HAUS_MAX_TRUSTED_UTC_S) return false;
    c.wall_base_utc_s = utc;
    c.wall_sync_mono_ms = c.mono_ms;
    c.wall_synced = true;
    c.ntp_lost = false;
    return true;
}

constexpr bool wallTrusted(const haus_clock_t &c) {
    return c.wall_synced && !c.ntp_lost && c.mono_ms - c.wall_sync_mono_ms <= c.ntp_max_age_ms;
}

constexpr std::optional<Utc> wallUtc(const haus_clock_t &c) {
    if (!wallTrusted(c)) return std::nullopt;
    return c.wall_base_utc_s + static_cast<Utc>((c.mono_ms - c.wall_sync_mono_ms) / 1000U);
}

constexpr bool isDstAt(const haus_tz_rule_t *tz, Utc utc) {
    return tz != nullptr && tz->dst_enabled && utc >= tz->dst_start_utc_s && utc < tz->dst_end_utc_s;
}

/** Local civil time of `utc` in `tz` (UTC when null). */
constexpr haus_local_time_t toLocal(Utc utc, const haus_tz_rule_t *tz) {
    const bool dst = isDstAt(tz, utc);
    const std::int16_t offset = tz == nullptr ? 0 : dst ? tz->dst_offset_min : tz->std_offset_min;
    const std::int64_t local = utc + std::int64_t{offset} * 60;
    const std::int64_t days = local >= 0 ? local / 86400 : (local - 86399) / 86400;
    const std::int64_t rem = local - days * 86400;
    const std::int64_t z = days + 719468;
    const std::int64_t era = (z >= 0 ? z : z - 146096) / 146097;
    const auto doe = static_cast<std::uint64_t>(z - era * 146097);
    const std::uint64_t yoe = (doe - doe / 1460U + doe / 36524U - doe / 146096U) / 365U;
    const std::uint64_t doy = doe - (365U * yoe + yoe / 4U - yoe / 100U);
    const std::uint64_t mp = (5U * doy + 2U) / 153U;
    const auto month = static_cast<std::uint8_t>(mp < 10U ? mp + 3U : mp - 9U);
    std::int64_t weekday = (days + 4) % 7;
    if (weekday < 0) weekday += 7;

    haus_local_time_t out; // every field is written below
    out.year = static_cast<std::int32_t>(static_cast<std::int64_t>(yoe) + era * 400 + (month <= 2U ? 1 : 0));
    out.month = month;
    out.day = static_cast<std::uint8_t>(doy - (153U * mp + 2U) / 5U + 1U);
    out.weekday = static_cast<std::uint8_t>(weekday);
    out.hour = static_cast<std::uint8_t>(rem / 3600);
    out.minute = static_cast<std::uint8_t>((rem % 3600) / 60);
    out.second = static_cast<std::uint8_t>(rem % 60);
    out.is_dst = dst;
    out.offset_min = offset;
    out.yyyymmdd = static_cast<std::uint32_t>(out.year) * 10000U + std::uint32_t{out.month} * 100U + out.day;
    return out;
}

constexpr std::optional<haus_local_time_t> localTime(const haus_clock_t &c) {
    const auto utc = wallUtc(c);
    if (!utc) return std::nullopt;
    return toLocal(*utc, &c.tz);
}

/** A schedule needs a real hour and minute and at least one weekday bit (bits 0..6 only). */
constexpr bool scheduleValid(std::uint8_t hour, std::uint8_t minute, std::uint8_t weekdays) {
    return hour <= 23U && minute <= 59U && (weekdays & 0x7fU) != 0U && (weekdays & 0x80U) == 0U;
}

/** True when `minute` (local, of day `yyyymmdd`) does not exist because clocks jump forward. */
constexpr bool springGap(const haus_tz_rule_t *tz, std::uint32_t yyyymmdd, std::uint16_t minute) {
    if (tz == nullptr || !tz->dst_enabled || tz->dst_offset_min <= tz->std_offset_min) return false;
    const haus_local_time_t before = toLocal(tz->dst_start_utc_s - 1, tz);
    const haus_local_time_t at = toLocal(tz->dst_start_utc_s, tz);
    if (at.yyyymmdd != yyyymmdd) return false;
    const auto start = static_cast<std::uint16_t>(before.hour * 60U + before.minute + 1U);
    const auto end = static_cast<std::uint16_t>(at.hour * 60U + at.minute);
    return minute >= start && minute < end;
}

} // namespace haus::clock
