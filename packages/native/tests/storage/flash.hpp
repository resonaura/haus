/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Flash simulator of the snapshot store differential test. Each implementation gets its own
 * copy of the same two slots and the same fault schedule: the n-th flash call fails (a failing
 * write may first land part of its bytes, a torn write), or a write or erase reports success
 * without doing anything (a lying flash). Writes program like NOR flash, clearing bits only.
 * Every call is logged, so the test also checks that all
 * implementations issue the same reads, writes and erases.
 */

#pragma once

#include "haus/storage/snapshot.h"
#include "haus/storage/snapshot.hpp"

#include <algorithm>
#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>
#include <vector>

extern "C" {
haus_nvs_posture_t ref_nvs_posture(void);
bool ref_key_nonzero(const uint8_t key[HAUS_TRUST_KEY_BYTES]);
void ref_dev_default_state_key(uint8_t out[HAUS_TRUST_KEY_BYTES]);
void ref_snapshot_mac_meta(haus_hmac_sha256_ctx_t *ctx, haus_trust_domain_t domain, const haus_snapshot_header_t *hdr);
void ref_snapshot_compute_mac(const haus_snapshot_store_t *store, const haus_snapshot_header_t *hdr,
                              const uint8_t *payload, uint8_t out[HAUS_SHA256_BYTES]);
bool ref_snapshot_verify_slot(const haus_snapshot_store_t *store, uint8_t slot, haus_snapshot_header_t *hdr,
                              uint8_t *payload_buf, size_t payload_cap);
haus_store_err_t ref_snapshot_init_keyed(haus_snapshot_store_t *store, haus_flash_ops_t flash, uint16_t min_schema,
                                         uint16_t max_schema, uint64_t min_commit_interval_ms,
                                         uint32_t max_commits_per_hour, haus_trust_domain_t domain,
                                         const uint8_t mac_key[HAUS_TRUST_KEY_BYTES]);
haus_store_err_t ref_snapshot_init(haus_snapshot_store_t *store, haus_flash_ops_t flash, uint16_t min_schema,
                                   uint16_t max_schema, uint64_t min_commit_interval_ms,
                                   uint32_t max_commits_per_hour);
bool ref_snapshot_wear_allows(const haus_snapshot_store_t *store, uint64_t mono_ms);
haus_store_err_t ref_snapshot_commit(haus_snapshot_store_t *store, uint64_t mono_ms, uint16_t schema_version,
                                     const uint8_t *payload, uint32_t payload_len);
haus_store_err_t ref_snapshot_load(const haus_snapshot_store_t *store, uint16_t *out_schema, uint8_t *out_buf,
                                   size_t out_cap, uint32_t *out_len);
haus_store_err_t ref_snapshot_export(const haus_snapshot_store_t *store, uint8_t *out_buf, size_t out_cap,
                                     size_t *out_total);
haus_store_err_t ref_snapshot_import(haus_snapshot_store_t *store, uint64_t mono_ms, const uint8_t *backup,
                                     size_t backup_len);
}

namespace storetest {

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
    uint8_t byte() { return static_cast<uint8_t>(next() >> 56U); }
    void fill(uint8_t *data, size_t len) {
        for (size_t i = 0; i < len; ++i) data[i] = byte();
    }
};

inline uint64_t gSeed = 0;
inline const char *gPart = "";
inline int gStep = 0;
inline uint64_t gOps = 0;

[[noreturn]] inline void fail(const char *what) {
    std::fprintf(stderr, "storage differential FAILED: %s seed=%llu step=%d %s\n", gPart,
                 static_cast<unsigned long long>(gSeed), gStep, what);
    std::exit(1);
}

inline void check(bool ok, const char *what) {
    if (!ok) fail(what);
}

struct Call {
    char kind;
    uint8_t slot;
    uint32_t offset;
    size_t len;
    bool ok;
    bool operator==(const Call &) const = default;
};

struct Sim {
    std::array<std::array<uint8_t, HAUS_SNAPSHOT_SLOT_SIZE>, 2> slots{};
    std::vector<uint32_t> failing; // call numbers that fail
    std::vector<uint32_t> lying;   // call numbers that report success without effect
    uint32_t calls = 0;
    size_t torn = 0;               // bytes a failing write still lands
    std::vector<Call> log;

    bool fails() { return std::find(failing.begin(), failing.end(), ++calls) != failing.end(); }
    bool lies() const { return std::find(lying.begin(), lying.end(), calls) != lying.end(); }
    /** NOR flash: programming only clears bits; only an erase sets them again. */
    void program(uint8_t slot, uint32_t off, const uint8_t *src, size_t len) {
        for (size_t i = 0; i < len; ++i) slots[slot][off + i] &= src[i];
    }
    bool inside(uint8_t slot, uint32_t off, size_t len) const {
        return slot <= 1U && off <= HAUS_SNAPSHOT_SLOT_SIZE && len <= HAUS_SNAPSHOT_SLOT_SIZE - off;
    }
    bool read(uint8_t slot, uint32_t off, uint8_t *dst, size_t len) {
        const bool ok = !fails() && inside(slot, off, len);
        if (ok) std::memcpy(dst, slots[slot].data() + off, len);
        log.push_back({'r', slot, off, len, ok});
        return ok;
    }
    bool write(uint8_t slot, uint32_t off, const uint8_t *src, size_t len) {
        const bool failed = fails();
        const bool ok = !failed && inside(slot, off, len);
        if (ok && !lies()) program(slot, off, src, len);
        if (failed && inside(slot, off, len)) program(slot, off, src, std::min(torn, len));
        log.push_back({'w', slot, off, len, ok});
        return ok;
    }
    bool erase(uint8_t slot) {
        const bool ok = !fails() && slot <= 1U;
        if (ok && !lies()) slots[slot].fill(0xffU);
        log.push_back({'e', slot, 0U, 0U, ok});
        return ok;
    }
};

inline bool cRead(void *ctx, uint8_t slot, uint32_t off, uint8_t *dst, size_t len) {
    return static_cast<Sim *>(ctx)->read(slot, off, dst, len);
}
inline bool cWrite(void *ctx, uint8_t slot, uint32_t off, const uint8_t *src, size_t len) {
    return static_cast<Sim *>(ctx)->write(slot, off, src, len);
}
inline bool cErase(void *ctx, uint8_t slot) { return static_cast<Sim *>(ctx)->erase(slot); }

inline haus_flash_ops_t ops(Sim &sim) { return haus_flash_ops_t{&sim, cRead, cWrite, cErase}; }

/** The simulator as a Flash for the C++ API. */
struct SimFlash {
    Sim &sim;
    bool read(uint8_t slot, uint32_t off, std::span<uint8_t> dst) { return sim.read(slot, off, dst.data(), dst.size()); }
    bool write(uint8_t slot, uint32_t off, std::span<const uint8_t> src) {
        return sim.write(slot, off, src.data(), src.size());
    }
    bool erase(uint8_t slot) { return sim.erase(slot); }
};
static_assert(haus::storage::Flash<SimFlash>);

/** Stores compared without their callbacks, which differ by construction. */
inline bool same(haus_snapshot_store_t a, haus_snapshot_store_t b) {
    a.flash = haus_flash_ops_t{};
    b.flash = haus_flash_ops_t{};
    return std::memcmp(&a, &b, sizeof a) == 0;
}

/** Names the first byte where two stores differ, for a failure report. */
inline void explain(haus_snapshot_store_t a, haus_snapshot_store_t b, const char *which) {
    a.flash = haus_flash_ops_t{};
    b.flash = haus_flash_ops_t{};
    const auto *x = reinterpret_cast<const uint8_t *>(&a);
    const auto *y = reinterpret_cast<const uint8_t *>(&b);
    for (size_t i = 0; i < sizeof a; ++i)
        if (x[i] != y[i]) {
            std::fprintf(stderr, "%s: stores differ at byte %zu (%02x vs %02x)\n", which, i, x[i], y[i]);
            return;
        }
}

inline bool same(const haus_snapshot_header_t &a, const haus_snapshot_header_t &b) {
    return a.magic == b.magic && a.schema_version == b.schema_version && a.flags == b.flags &&
           a.generation == b.generation && a.payload_len == b.payload_len && std::memcmp(a.mac, b.mac, sizeof a.mac) == 0;
}

} // namespace storetest
