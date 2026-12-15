/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Runtime metrics and memory degradation policy of the native core; constexpr and heap-free. */

#pragma once

#include "haus/runtime/metrics.h"

#include <array>
#include <cstdint>
#include <string_view>

namespace haus::runtime {

inline constexpr std::array<std::string_view, HAUS_MEM_STAGE_COUNT> kStageNames = {
    "boot", "wifi_up", "ble_up", "discovery", "commissioning", "peak_load", "post_release",
};

constexpr haus_degrade_policy_t degradePolicy(haus_degrade_level_t level) {
    const bool normal = level == HAUS_DEGRADE_NORMAL;
    return {normal, normal, normal, normal, true, true, true};
}

constexpr std::string_view stageName(haus_mem_stage_t stage) {
    return stage < HAUS_MEM_STAGE_COUNT ? kStageNames[stage] : std::string_view{"unknown"};
}

constexpr void record(haus_mem_profile_t &prof, haus_mem_stage_t stage, const haus_runtime_metrics_t &m,
                      std::uint64_t mono) {
    if (stage >= HAUS_MEM_STAGE_COUNT) return;
    haus_mem_checkpoint_t &c = prof.stages[stage];
    c.recorded = 1U;
    c.fragmentation_pct = m.fragmentation_pct;
    c.free_internal_bytes = m.free_internal_bytes;
    c.min_free_internal_bytes = m.min_free_internal_bytes;
    c.largest_free_block_bytes = m.largest_free_block_bytes;
    c.free_psram_bytes = m.free_psram_bytes;
    c.stack_hwm_bytes = m.main_stack_hwm_bytes;
    c.mono_ms = mono;
}

constexpr bool verifyRelease(const haus_mem_profile_t &prof, haus_mem_stage_t baseline, std::uint32_t maxDrift) {
    if (baseline >= HAUS_MEM_STAGE_POST_RELEASE) return false;
    const haus_mem_checkpoint_t &base = prof.stages[baseline];
    const haus_mem_checkpoint_t &post = prof.stages[HAUS_MEM_STAGE_POST_RELEASE];
    if (base.recorded == 0U || post.recorded == 0U) return false;
    if (post.free_internal_bytes >= base.free_internal_bytes) return true;
    return base.free_internal_bytes - post.free_internal_bytes <= maxDrift;
}

constexpr std::uint8_t fragmentationPct(std::uint32_t freeBytes, std::uint32_t largestBlock) {
    if (freeBytes == 0U) return 100U;
    if (largestBlock >= freeBytes) return 0U;
    return static_cast<std::uint8_t>(std::uint64_t{freeBytes - largestBlock} * 100U / freeBytes);
}

constexpr haus_heap_thresholds_t defaultHeapThresholds(bool hasPsram) {
    if (hasPsram) return {65536U, 36864U, 24576U, 55U};
    return {49152U, 28672U, 16384U, 55U};
}

constexpr haus_degrade_level_t evalDegradation(const haus_runtime_metrics_t &m, const haus_heap_thresholds_t &t) {
    if (m.free_internal_bytes < t.critical_free_internal_bytes ||
        m.largest_free_block_bytes < t.min_largest_block_bytes)
        return HAUS_DEGRADE_AUTO_ONLY;
    if (m.free_internal_bytes < t.warn_free_internal_bytes || m.fragmentation_pct > t.max_fragmentation_pct)
        return HAUS_DEGRADE_SHED_DISCOVERY;
    return HAUS_DEGRADE_NORMAL;
}

constexpr bool admitSubsystem(haus_degrade_level_t level, bool criticalAutoOrOta) {
    const haus_degrade_policy_t p = degradePolicy(level);
    return criticalAutoOrOta ? p.allow_local_automation && p.allow_critical_transport : p.allow_discovery;
}

} // namespace haus::runtime
