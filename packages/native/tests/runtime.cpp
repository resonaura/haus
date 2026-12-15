/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the capability descriptor and the runtime metrics: the C ABI build
 * (src/runtime), the C++ API, and the retired C11 code (tests/reference/capabilities.c and
 * metrics.c under ref_* names), built once per target configuration by tools/test.ts.
 *
 * Two differences are intended and modelled exactly: the descriptor's rule and device limits are
 * this build's capacities (HAUS_MAX_RULES, HAUS_STATE_MAX_ENDPOINTS) rather than a second copy of
 * the product sheet, which differs only on hosts; and the JSON writer refuses strings that would
 * need escaping and clears the whole buffer when it fails, where the C code wrote unescaped or
 * truncated documents.
 */

#include "haus/runtime/capabilities.hpp"
#include "haus/runtime/metrics.hpp"

#include <algorithm>
#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>
#include <vector>

extern "C" {
haus_capabilities_t ref_target_capabilities(bool nvs_encrypted);
int ref_capabilities_format_json(const haus_capabilities_t *c, char *out, size_t out_cap);
haus_degrade_policy_t ref_degrade_policy(haus_degrade_level_t level);
const char *ref_mem_stage_name(haus_mem_stage_t stage);
void ref_mem_profile_init(haus_mem_profile_t *prof);
void ref_mem_profile_record(haus_mem_profile_t *prof, haus_mem_stage_t stage, const haus_runtime_metrics_t *m,
                            uint64_t mono_ms);
bool ref_mem_profile_verify_release(const haus_mem_profile_t *prof, haus_mem_stage_t baseline_stage,
                                    uint32_t max_drift_bytes);
uint8_t ref_calc_fragmentation_pct(uint32_t free_bytes, uint32_t largest_block);
haus_heap_thresholds_t ref_default_heap_thresholds(bool has_psram);
haus_degrade_level_t ref_eval_degradation(const haus_runtime_metrics_t *m, const haus_heap_thresholds_t *t);
bool ref_admit_subsystem(haus_degrade_level_t level, bool is_critical_auto_or_ota);
}

namespace {

namespace runtime = haus::runtime;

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
    uint32_t u32() { return static_cast<uint32_t>(next() >> 32U); }
    /** Near an edge: a threshold, zero or the top of the range, or anything. */
    uint32_t near(uint32_t edge) {
        switch (below(5)) {
        case 0: return edge;
        case 1: return edge - 1U;
        case 2: return edge + 1U;
        case 3: return chance(2) ? 0U : 0xFFFFFFFFU;
        default: return u32();
        }
    }
};

uint64_t gSeed = 0;
uint64_t gOps = 0;
uint64_t gRefused = 0;   // documents the C code wrote unescaped
uint64_t gCleared = 0;   // truncated C documents, cleared here
uint64_t gWritten = 0;   // identical documents
bool gLimitsDiffer = false;

void check(bool ok, const char *what) {
    if (ok) return;
    std::fprintf(stderr, "runtime differential FAILED: seed=%llu %s\n", static_cast<unsigned long long>(gSeed), what);
    std::exit(1);
}

bool sameText(const char *a, const char *b) { return std::strcmp(a, b) == 0; }

void descriptor() {
    for (const bool nvs : {false, true}) {
        const haus_capabilities_t a = haus_target_capabilities(nvs);
        const haus_capabilities_t c = runtime::targetCapabilities(nvs);
        const haus_capabilities_t r = ref_target_capabilities(nvs);
        for (const haus_capabilities_t *x : {&a, &c}) {
            check(sameText(x->product, r.product) && sameText(x->chip, r.chip) && x->flash_mib == r.flash_mib &&
                      x->psram_mib == r.psram_mib && x->radio_flags == r.radio_flags &&
                      x->controller_flags == r.controller_flags && x->nvs_encrypted == r.nvs_encrypted &&
                      x->ab_ota == r.ab_ota && std::memcmp(x->design_mask, r.design_mask, HAUS_CAP_MASK_BYTES) == 0,
                  "descriptor matches the C11 profile");
            check(x->max_rules == HAUS_MAX_RULES && x->max_devices == HAUS_STATE_MAX_ENDPOINTS,
                  "limits are this build's capacities");
        }
        gLimitsDiffer = gLimitsDiffer || a.max_rules != r.max_rules || a.max_devices != r.max_devices;
#if defined(CONFIG_IDF_TARGET_ESP32) || defined(CONFIG_IDF_TARGET_ESP32S3) || defined(CONFIG_IDF_TARGET_ESP32P4)
        check(a.max_rules == r.max_rules && a.max_devices == r.max_devices, "a target build promises its sheet");
#endif
    }
}

const char *pick(Random &rng, std::array<char, 24> &scratch) {
    static constexpr std::array<const char *, 7> plain = {"nano", "mini", "esp32", "esp32s3", "esp32p4", "", "x"};
    switch (rng.below(4)) {
    case 0: {
        // Printable text that may hold a quote or a backslash, or a control or high byte.
        const uint32_t len = 1U + rng.below(static_cast<uint32_t>(scratch.size() - 1U));
        for (uint32_t i = 0; i < len; ++i) scratch[i] = static_cast<char>(rng.chance(6) ? 1U + rng.below(255) : 0x20U + rng.below(95));
        scratch[len] = '\0';
        return scratch.data();
    }
    default: return plain[rng.below(plain.size())];
    }
}

bool needsEscape(const char *s) {
    for (; *s != '\0'; ++s) {
        const auto ch = static_cast<unsigned char>(*s);
        if (ch < 0x20U || ch > 0x7eU || ch == '"' || ch == '\\') return true;
    }
    return false;
}

void json(Random &rng) {
    std::array<char, 24> ps{}, cs{};
    std::array<uint8_t, HAUS_CAP_MASK_BYTES> mask{};
    for (uint8_t &b : mask) b = static_cast<uint8_t>(rng.u32());
    haus_capabilities_t d = runtime::targetCapabilities(rng.chance(2));
    d.product = pick(rng, ps);
    d.chip = pick(rng, cs);
    if (rng.chance(2)) {
        d.flash_mib = static_cast<uint16_t>(rng.u32());
        d.psram_mib = static_cast<uint16_t>(rng.u32());
        d.max_rules = static_cast<uint16_t>(rng.u32());
        d.max_devices = static_cast<uint16_t>(rng.u32());
        d.radio_flags = rng.u32();
        d.controller_flags = rng.u32();
        d.ab_ota = rng.chance(2);
        d.design_mask = mask.data();
    }
    const bool noMask = rng.chance(30);
    if (noMask) d.design_mask = nullptr;
    const bool noProduct = rng.chance(30);
    if (noProduct) d.product = nullptr;
    const size_t cap = rng.chance(4) ? HAUS_CAPS_JSON_MAX : rng.below(420);
    std::vector<char> a(cap + 8U), c, r;
    for (char &ch : a) ch = static_cast<char>('A' + rng.below(26));
    c = a;
    r = a;
    const bool noOut = rng.chance(40);
    const int ra = haus_capabilities_format_json(&d, noOut ? nullptr : a.data(), cap);
    const int rc = noOut ? -1 : (cap == 0U ? -1 : runtime::formatJson(d, std::span<char>{c}.first(cap)));
    check(ra == rc && a == c, "C ABI and C++ agree");
    ++gOps;
    if (noOut || noMask || noProduct) {
        // The C code dereferenced null strings (undefined); the port refuses all three.
        check(ra == -1 && (noOut || cap == 0U || std::all_of(a.begin(), a.begin() + static_cast<std::ptrdiff_t>(cap),
                                                             [](char ch) { return ch == '\0'; })),
              "missing input is refused");
        return;
    }
    const int rr = ref_capabilities_format_json(&d, r.data(), cap);
    if (needsEscape(d.product) || needsEscape(d.chip)) {
        check(ra == -1, "strings needing escapes are refused");
        ++gRefused;
        return;
    }
    if (rr < 0 && cap > 0U) {
        std::fill_n(r.begin(), cap, '\0'); // no truncated document is left behind
        ++gCleared;
    } else if (rr >= 0) {
        ++gWritten;
    }
    check(ra == rr && a == r, "output matches the C11 document");
}

void metrics(Random &rng) {
    haus_mem_profile_t pa{}, pc{}, pr{};
    haus_mem_profile_init(&pa);
    std::memset(&pc, 0, sizeof pc);
    ref_mem_profile_init(&pr);
    const bool psram = rng.chance(2);
    for (int step = 0; step < 400; ++step, ++gOps) {
        const auto level = static_cast<haus_degrade_level_t>(rng.below(4));
        const auto stage = static_cast<haus_mem_stage_t>(rng.below(8));
        const haus_degrade_policy_t qa = haus_degrade_policy(level), qc = runtime::degradePolicy(level),
                                    qr = ref_degrade_policy(level);
        check(std::memcmp(&qa, &qc, sizeof qa) == 0 && std::memcmp(&qa, &qr, sizeof qa) == 0, "degrade policy");
        const bool critical = rng.chance(2);
        check(haus_admit_subsystem(level, critical) == runtime::admitSubsystem(level, critical) &&
                  haus_admit_subsystem(level, critical) == ref_admit_subsystem(level, critical),
              "admission");
        check(sameText(haus_mem_stage_name(stage), ref_mem_stage_name(stage)) &&
                  runtime::stageName(stage) == ref_mem_stage_name(stage),
              "stage name");

        const haus_heap_thresholds_t ta = haus_default_heap_thresholds(psram), tc = runtime::defaultHeapThresholds(psram),
                                     tr = ref_default_heap_thresholds(psram);
        // Field by field: returned by value, the struct's padding is unspecified.
        const auto same = [](const haus_heap_thresholds_t &x, const haus_heap_thresholds_t &y) {
            return x.warn_free_internal_bytes == y.warn_free_internal_bytes &&
                   x.critical_free_internal_bytes == y.critical_free_internal_bytes &&
                   x.min_largest_block_bytes == y.min_largest_block_bytes &&
                   x.max_fragmentation_pct == y.max_fragmentation_pct;
        };
        check(same(ta, tc) && same(ta, tr), "heap thresholds");
        haus_runtime_metrics_t m{};
        m.free_internal_bytes = rng.near(rng.chance(2) ? ta.warn_free_internal_bytes : ta.critical_free_internal_bytes);
        m.min_free_internal_bytes = rng.u32();
        m.largest_free_block_bytes = rng.chance(2) ? rng.near(ta.min_largest_block_bytes) : rng.near(m.free_internal_bytes);
        m.fragmentation_pct = static_cast<uint8_t>(rng.chance(2) ? rng.near(ta.max_fragmentation_pct) : rng.below(256));
        m.free_psram_bytes = rng.u32();
        m.main_stack_hwm_bytes = rng.u32();
        const uint8_t fa = haus_calc_fragmentation_pct(m.free_internal_bytes, m.largest_free_block_bytes);
        check(fa == runtime::fragmentationPct(m.free_internal_bytes, m.largest_free_block_bytes) &&
                  fa == ref_calc_fragmentation_pct(m.free_internal_bytes, m.largest_free_block_bytes) && fa <= 100U,
              "fragmentation");
        const haus_degrade_level_t ea = haus_eval_degradation(&m, &ta);
        check(ea == runtime::evalDegradation(m, tc) && ea == ref_eval_degradation(&m, &tr), "degradation tier");

        const uint64_t mono = rng.next();
        haus_mem_profile_record(&pa, stage, &m, mono);
        runtime::record(pc, stage, m, mono);
        ref_mem_profile_record(&pr, stage, &m, mono);
        check(std::memcmp(&pa, &pc, sizeof pa) == 0 && std::memcmp(&pa, &pr, sizeof pa) == 0, "memory profile");
        const auto baseline = static_cast<haus_mem_stage_t>(rng.below(8));
        uint32_t drift = rng.chance(3) ? rng.below(4096) : rng.u32();
        if (baseline < HAUS_MEM_STAGE_COUNT && rng.chance(2)) {
            // The exact loss since the baseline, or one byte either side of it.
            const uint32_t loss = pr.stages[baseline].free_internal_bytes - pr.stages[HAUS_MEM_STAGE_POST_RELEASE].free_internal_bytes;
            drift = loss + rng.below(3) - 1U;
        }
        const bool va = haus_mem_profile_verify_release(&pa, baseline, drift);
        check(va == runtime::verifyRelease(pc, baseline, drift) && va == ref_mem_profile_verify_release(&pr, baseline, drift),
              "release check");
        if (rng.chance(50)) {
            haus_mem_profile_init(&pa);
            std::memset(&pc, 0, sizeof pc);
            ref_mem_profile_init(&pr);
        }
    }
}

void nulls() {
    std::array<char, 8> buf{};
    haus_capabilities_t d = haus_target_capabilities(false);
    haus_runtime_metrics_t m{};
    haus_heap_thresholds_t t = haus_default_heap_thresholds(false);
    haus_mem_profile_init(nullptr);
    haus_mem_profile_record(nullptr, HAUS_MEM_STAGE_BOOT, &m, 0U);
    check(haus_capabilities_format_json(nullptr, buf.data(), buf.size()) == -1 &&
              haus_capabilities_format_json(&d, buf.data(), 0U) == -1 &&
              haus_eval_degradation(nullptr, &t) == HAUS_DEGRADE_AUTO_ONLY &&
              haus_eval_degradation(&m, nullptr) == HAUS_DEGRADE_AUTO_ONLY &&
              ref_eval_degradation(nullptr, nullptr) == HAUS_DEGRADE_AUTO_ONLY &&
              !haus_mem_profile_verify_release(nullptr, HAUS_MEM_STAGE_BOOT, 0U),
          "null arguments");
}

} // namespace

int main() {
    nulls();
    descriptor();
    for (gSeed = 1; gSeed <= 200; ++gSeed) {
        Random rng{gSeed * 0x9e3779b97f4a7c15ULL + 11U};
        for (int i = 0; i < 400; ++i) json(rng);
        metrics(rng);
    }
    check(gRefused > 0U && gCleared > 0U && gWritten > 0U, "every JSON path was reached");
    const haus_capabilities_t d = haus_target_capabilities(false);
    std::printf("runtime differential passed: %llu operations; C ABI == C++ == C11 (descriptor, JSON, degradation, "
                "memory profile); profile %s/%s, %u rules, %u devices%s; %llu documents identical, %llu truncated ones "
                "cleared, %llu unescaped ones refused\n",
                static_cast<unsigned long long>(gOps), d.product, d.chip, static_cast<unsigned>(d.max_rules),
                static_cast<unsigned>(d.max_devices), gLimitsDiffer ? " (C11 sheet differs on this host)" : "",
                static_cast<unsigned long long>(gWritten), static_cast<unsigned long long>(gCleared),
                static_cast<unsigned long long>(gRefused));
    return 0;
}
