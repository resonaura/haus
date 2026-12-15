/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of the capability descriptor and the runtime metrics (haus/runtime/capabilities.h, metrics.h). */

#include "haus/runtime/capabilities.hpp"
#include "haus/runtime/metrics.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <span>
#include <string_view>

namespace {

namespace runtime = haus::runtime;

#if defined(CONFIG_IDF_TARGET_ESP32) || defined(CONFIG_IDF_TARGET_ESP32S3) || defined(CONFIG_IDF_TARGET_ESP32P4)
static_assert(HAUS_MAX_RULES == runtime::sheet(HAUS_TARGET_PROFILE).rules &&
                  HAUS_STATE_MAX_ENDPOINTS == runtime::sheet(HAUS_TARGET_PROFILE).devices,
              "a target image holds exactly the rules and devices its product sheet promises");
#endif

constexpr std::string_view view(std::span<const char> out, int n) { return {out.data(), static_cast<std::size_t>(n)}; }

constexpr bool everyProfileFits() {
    for (const int p : {HAUS_PROFILE_NANO_WROOM, HAUS_PROFILE_NANO_S3, HAUS_PROFILE_MINI_P4_C6, HAUS_PROFILE_MINI_P4_C5}) {
        const runtime::Sheet s = runtime::sheet(p);
        const runtime::Mask design = *s.design;
        haus_capabilities_t c{s.product, s.chip, s.flashMib, s.psramMib, 65535U, 65535U, 0xFFFFFFFFU,
                              0xFFFFFFFFU, true, false, design.data()};
        std::array<char, HAUS_CAPS_JSON_MAX> out{};
        if (runtime::formatJson(c, out) < 0) return false;
    }
    return true;
}
static_assert(everyProfileFits(), "HAUS_CAPS_JSON_MAX holds every profile, even with every flag and limit maxed");

static_assert([] {
    const runtime::Sheet s = runtime::sheet(HAUS_PROFILE_NANO_WROOM);
    const runtime::Mask design = *s.design;
    const haus_capabilities_t c{s.product, s.chip, 4U, 0U, 96U, 24U, s.radios, s.controllers, false, true,
                                design.data()};
    std::array<char, HAUS_CAPS_JSON_MAX> out{};
    const int n = runtime::formatJson(c, out);
    return n > 0 && out[static_cast<std::size_t>(n)] == '\0' &&
           view(out, n) ==
               R"({"schema":"haus.caps.v1","product":"nano","chip":"esp32","flashMiB":4,"psramMiB":0,)"
               R"("maxRules":96,"maxDevices":24,"radios":97,"controllers":107,"ble":false,"abOta":true,)"
               R"("nvsEnc":false,"capSchema":1,"design":"eefe7fd1291e00b8c301"})";
}(), "the WROOM document, byte for byte, with the design mask of the generated registry");

static_assert([] {
    const runtime::Sheet s = runtime::sheet(HAUS_PROFILE_MINI_P4_C5);
    const runtime::Mask design = *s.design;
    haus_capabilities_t c{s.product, s.chip, s.flashMib, s.psramMib, 192U, 64U, s.radios, s.controllers, true, true,
                          design.data()};
    std::array<char, 400> out{};
    const int n = runtime::formatJson(c, out);
    if (n <= 0 || view(out, n).find(R"("ble":true,)") == std::string_view::npos) return false;
    // Exactly the length plus its NUL fits; one byte less clears the whole buffer.
    std::array<char, 400> exact{};
    if (runtime::formatJson(c, std::span{exact}.first(static_cast<std::size_t>(n) + 1U)) != n) return false;
    std::array<char, 400> shortBy1{};
    shortBy1.fill('x');
    if (runtime::formatJson(c, std::span{shortBy1}.first(static_cast<std::size_t>(n))) != -1) return false;
    for (std::size_t i = 0; i < static_cast<std::size_t>(n); ++i)
        if (shortBy1[i] != '\0') return false;
    c.chip = "esp\"32";
    out.fill('x');
    if (runtime::formatJson(c, out) != -1) return false;
    for (const char ch : out)
        if (ch != '\0') return false;
    c.chip = nullptr;
    return runtime::formatJson(c, out) == -1;
}(), "BLE is reported from the radios; the bound is exact; no truncated or injected document");

static_assert(runtime::fragmentationPct(0U, 0U) == 100U && runtime::fragmentationPct(100000U, 100000U) == 0U &&
              runtime::fragmentationPct(100000U, 40000U) == 60U && runtime::fragmentationPct(3U, 2U) == 33U &&
              runtime::fragmentationPct(0xFFFFFFFFU, 0U) == 100U && runtime::fragmentationPct(10U, 11U) == 0U);

static_assert([] {
    const haus_heap_thresholds_t t = runtime::defaultHeapThresholds(false);
    haus_runtime_metrics_t m{};
    m.free_internal_bytes = t.warn_free_internal_bytes;
    m.largest_free_block_bytes = t.min_largest_block_bytes;
    m.fragmentation_pct = t.max_fragmentation_pct;
    if (runtime::evalDegradation(m, t) != HAUS_DEGRADE_NORMAL) return false;
    m.fragmentation_pct = static_cast<std::uint8_t>(t.max_fragmentation_pct + 1U);
    if (runtime::evalDegradation(m, t) != HAUS_DEGRADE_SHED_DISCOVERY) return false;
    m.fragmentation_pct = 0U;
    m.free_internal_bytes = t.warn_free_internal_bytes - 1U;
    if (runtime::evalDegradation(m, t) != HAUS_DEGRADE_SHED_DISCOVERY) return false;
    m.free_internal_bytes = t.critical_free_internal_bytes - 1U;
    if (runtime::evalDegradation(m, t) != HAUS_DEGRADE_AUTO_ONLY) return false;
    m.free_internal_bytes = t.warn_free_internal_bytes;
    m.largest_free_block_bytes = t.min_largest_block_bytes - 1U;
    return runtime::evalDegradation(m, t) == HAUS_DEGRADE_AUTO_ONLY &&
           runtime::defaultHeapThresholds(true).warn_free_internal_bytes == 65536U;
}(), "each threshold is exclusive at its edge; the largest block decides AUTO_ONLY on its own");

static_assert([] {
    for (const haus_degrade_level_t l : {HAUS_DEGRADE_NORMAL, HAUS_DEGRADE_SHED_DISCOVERY, HAUS_DEGRADE_AUTO_ONLY}) {
        const haus_degrade_policy_t p = runtime::degradePolicy(l);
        if (!p.allow_critical_transport || !p.allow_local_automation || !p.allow_ota_recovery) return false;
        if (!runtime::admitSubsystem(l, true) || runtime::admitSubsystem(l, false) != (l == HAUS_DEGRADE_NORMAL))
            return false;
    }
    return true;
}(), "no tier sheds critical transport, local automation or OTA recovery");

static_assert([] {
    haus_mem_profile_t prof{};
    haus_runtime_metrics_t m{};
    m.free_internal_bytes = 100000U;
    runtime::record(prof, HAUS_MEM_STAGE_WIFI_UP, m, 5U);
    if (runtime::verifyRelease(prof, HAUS_MEM_STAGE_WIFI_UP, 0U)) return false; // nothing after release yet
    m.free_internal_bytes = 99000U;
    runtime::record(prof, HAUS_MEM_STAGE_POST_RELEASE, m, 9U);
    return !runtime::verifyRelease(prof, HAUS_MEM_STAGE_WIFI_UP, 999U) &&
           runtime::verifyRelease(prof, HAUS_MEM_STAGE_WIFI_UP, 1000U) &&
           !runtime::verifyRelease(prof, HAUS_MEM_STAGE_POST_RELEASE, 1000000U) &&
           !runtime::verifyRelease(prof, HAUS_MEM_STAGE_BOOT, 1000000U) && prof.stages[6].mono_ms == 9U &&
           runtime::stageName(HAUS_MEM_STAGE_PEAK_LOAD) == "peak_load" &&
           runtime::stageName(HAUS_MEM_STAGE_COUNT) == "unknown";
}(), "release is measured against a recorded baseline, within the drift allowed");

} // namespace

extern "C" {

haus_capabilities_t haus_target_capabilities(bool nvs_encrypted) { return runtime::targetCapabilities(nvs_encrypted); }

int haus_capabilities_format_json(const haus_capabilities_t *c, char *out, std::size_t out_cap) {
    if (c == nullptr || out == nullptr || out_cap == 0U) return -1;
    return runtime::formatJson(*c, std::span<char>{out, out_cap});
}

haus_degrade_policy_t haus_degrade_policy(haus_degrade_level_t level) { return runtime::degradePolicy(level); }

const char *haus_mem_stage_name(haus_mem_stage_t stage) {
    return runtime::stageName(stage).data(); // the names are string literals, so NUL-terminated
}

void haus_mem_profile_init(haus_mem_profile_t *prof) {
    if (prof != nullptr) std::memset(prof, 0, sizeof *prof);
}

void haus_mem_profile_record(haus_mem_profile_t *prof, haus_mem_stage_t stage, const haus_runtime_metrics_t *m,
                             std::uint64_t mono_ms) {
    if (prof != nullptr && m != nullptr) runtime::record(*prof, stage, *m, mono_ms);
}

bool haus_mem_profile_verify_release(const haus_mem_profile_t *prof, haus_mem_stage_t baseline_stage,
                                     std::uint32_t max_drift_bytes) {
    return prof != nullptr && runtime::verifyRelease(*prof, baseline_stage, max_drift_bytes);
}

std::uint8_t haus_calc_fragmentation_pct(std::uint32_t free_bytes, std::uint32_t largest_block) {
    return runtime::fragmentationPct(free_bytes, largest_block);
}

haus_heap_thresholds_t haus_default_heap_thresholds(bool has_psram) { return runtime::defaultHeapThresholds(has_psram); }

haus_degrade_level_t haus_eval_degradation(const haus_runtime_metrics_t *m, const haus_heap_thresholds_t *t) {
    if (m == nullptr || t == nullptr) return HAUS_DEGRADE_AUTO_ONLY;
    return runtime::evalDegradation(*m, *t);
}

bool haus_admit_subsystem(haus_degrade_level_t level, bool is_critical_auto_or_ota) {
    return runtime::admitSubsystem(level, is_critical_auto_or_ota);
}

} // extern "C"
