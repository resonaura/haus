/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the snapshot store: the C ABI build (src/snapshot), the C++ API over the
 * simulator directly, and the retired C11 code (tests/reference/storage.c under ref_* names).
 * Random operations run against three identical flash simulators with the same injected faults
 * (failed reads, writes and erases, torn writes, writes and erases that report success without
 * effect) and the same tampering between operations (bit flips, erased slots, a slot replayed
 * over the other, broken trailers, and slots forged with the store's own key whose authentic
 * header breaks one rule). After every operation the results,
 * stores, flash contents and the sequence of flash calls must match. The one intended
 * difference, payload bytes zeroized after a failed read, is modelled exactly.
 */

#include "storage/flash.hpp"

#include <array>
#include <cstdio>
#include <optional>
#include <vector>

namespace {

using namespace storetest;
namespace storage = haus::storage;

uint64_t gZeroizedAfterReadError = 0;
uint64_t gCommits = 0;
uint64_t gMounts = 0;
uint64_t gLyingCommits = 0;  // commits refused because the flash lied and an old slot read back
uint64_t gWindowEdges = 0;   // wear decisions taken exactly one window after a commit

struct Trio {
    Sim sa, sc, sr;
    haus_snapshot_store_t a{}, c{}, r{};
    bool ready = false; // the C11 store has callbacks (it crashes without)
    uint64_t clock = 0;
    std::vector<uint8_t> backup;

    Trio() {
        // Padding included: the stores are compared byte for byte, and {} need not clear padding.
        for (haus_snapshot_store_t *s : {&a, &c, &r}) std::memset(s, 0, sizeof *s);
    }

    void begin(Random &rng) {
        for (Sim *s : {&sa, &sc, &sr}) {
            s->log.clear();
            s->failing.clear();
            s->lying.clear();
        }
        if (rng.chance(8)) {
            // A run of calls that report success without effect, from an erase up to a whole commit.
            const uint32_t from = sa.calls + 1U + rng.below(3);
            const uint32_t count = 1U + rng.below(6);
            for (Sim *s : {&sa, &sc, &sr})
                for (uint32_t i = 0; i < count; ++i) s->lying.push_back(from + i);
            return;
        }
        if (!rng.chance(4)) return;
        const uint32_t n = sa.calls + 1U + rng.below(8);
        const size_t torn = rng.below(90);
        for (Sim *s : {&sa, &sc, &sr}) {
            s->failing.push_back(n);
            s->torn = torn;
        }
    }
    void end() {
        check(sa.log == sc.log && sa.log == sr.log, "same flash calls");
        check(sa.slots == sc.slots && sa.slots == sr.slots, "same flash contents");
        if (!same(a, c)) explain(a, c, "C ABI vs C++");
        if (!same(a, r)) explain(a, r, "C ABI vs C11");
        check(same(a, c) && same(a, r), "same store");
        ++gOps;
    }
    /** Payload bytes the C11 code copied before a failed payload read (header and trailer come first). */
    size_t copiedBeforeReadError() const {
        if (sr.log.empty() || sr.log.back().kind != 'r' || sr.log.back().ok) return 0U;
        size_t reads = 0U;
        for (const Call &call : sr.log) reads += call.kind == 'r' ? 1U : 0U;
        return reads >= 3U ? sr.log.back().offset - storage::kHeaderBytes : 0U;
    }
};

/** The C11 output with the read-error fix applied: copied payload bytes are zero. */
std::vector<uint8_t> fixed(const Trio &t, std::vector<uint8_t> refOut, size_t base, bool failed) {
    const size_t copied = failed ? t.copiedBeforeReadError() : 0U;
    if (copied > 0U) ++gZeroizedAfterReadError;
    for (size_t i = 0; i < copied && base + i < refOut.size(); ++i) refOut[base + i] = 0U;
    return refOut;
}

void initOp(Random &rng, Trio &t) {
    const uint16_t lo = static_cast<uint16_t>(rng.below(4));
    const uint16_t hi = static_cast<uint16_t>(rng.below(5));
    const uint64_t interval = rng.chance(3) ? 0U : rng.below(5000);
    const uint32_t perHour = rng.chance(8) ? rng.below(70) : rng.chance(2) ? 1U + rng.below(3) : 1U + rng.below(64);
    const haus_trust_domain_t domain = rng.chance(4) ? static_cast<haus_trust_domain_t>(rng.below(4)) : HAUS_DOMAIN_DEV;
    std::array<uint8_t, 32> key{};
    if (!rng.chance(10)) {
        // Mostly one of two keys, so stores reopen what earlier stores wrote.
        key.fill(static_cast<uint8_t>(rng.chance(4) ? 0x5aU : 0x11U));
        if (rng.chance(8)) rng.fill(key.data(), key.size());
    }
    const bool dev = rng.chance(6);
    SimFlash fc{t.sc};
    haus_store_err_t ea, ec, er;
    if (dev) {
        std::array<uint8_t, 32> devKey{};
        storage::devDefaultStateKey(devKey);
        ea = haus_snapshot_init(&t.a, ops(t.sa), lo, hi, interval, perHour);
        ec = storage::initKeyed(t.c, fc, lo, hi, interval, perHour, HAUS_DOMAIN_DEV, devKey);
        er = ref_snapshot_init(&t.r, ops(t.sr), lo, hi, interval, perHour);
    } else {
        ea = haus_snapshot_init_keyed(&t.a, ops(t.sa), lo, hi, interval, perHour, domain, key.data());
        ec = storage::initKeyed(t.c, fc, lo, hi, interval, perHour, domain, key);
        er = ref_snapshot_init_keyed(&t.r, ops(t.sr), lo, hi, interval, perHour, domain, key.data());
    }
    check(ea == ec && ea == er, "init result");
    if (er == HAUS_STORE_OK) t.ready = true;
    if (er == HAUS_STORE_OK && t.r.mounted) ++gMounts;
}

void commitOp(Random &rng, Trio &t) {
    const uint16_t schema = static_cast<uint16_t>(t.r.min_schema + rng.below(t.r.max_schema - t.r.min_schema + 3U) - 1U);
    size_t len = rng.chance(10) ? 4090U + rng.below(10) : rng.below(rng.chance(3) ? 4097U : 300U);
    std::vector<uint8_t> payload(len);
    rng.fill(payload.data(), len);
    const bool nullPayload = rng.chance(20);
    const uint8_t *data = nullPayload ? nullptr : payload.data();
    if (nullPayload && len > 0U && rng.chance(2)) len = 0U;
    const haus_store_err_t ea = haus_snapshot_commit(&t.a, t.clock, schema, data, static_cast<uint32_t>(len));
    const haus_store_err_t er = ref_snapshot_commit(&t.r, t.clock, schema, data, static_cast<uint32_t>(len));
    if (nullPayload && len > 0U) {
        check(ea == HAUS_STORE_ERR_ARG && er == HAUS_STORE_ERR_ARG, "null payload with a length");
        return; // not expressible as a span; the C++ store must simply stay unchanged
    }
    SimFlash fc{t.sc};
    const haus_store_err_t ec = storage::commit(t.c, fc, t.clock, schema, std::span<const uint8_t>{payload}.first(len));
    check(ea == ec && ea == er, "commit result");
    if (er == HAUS_STORE_OK) ++gCommits;
    if (er == HAUS_STORE_ERR_CORRUPT && !t.sr.lying.empty()) ++gLyingCommits;
}

void loadOp(Random &rng, Trio &t, bool exporting) {
    const size_t base = exporting ? storage::kBackupHeader : 0U;
    const size_t want = base + t.r.active_len;
    const size_t cap = rng.chance(3) ? want : rng.chance(2) ? want + 1U - std::min<size_t>(want, rng.below(4)) : rng.below(4200);
    std::vector<uint8_t> oa(cap + 16U);
    rng.fill(oa.data(), oa.size());
    std::vector<uint8_t> oc = oa, orf = oa;
    SimFlash fc{t.sc};
    haus_store_err_t ea, ec, er;
    bool sameScalars;
    if (exporting) {
        size_t ta = 77U, tc = 77U, tr = 77U;
        ea = haus_snapshot_export(&t.a, oa.data(), cap, &ta);
        ec = storage::exportBackup(t.c, fc, std::span<uint8_t>{oc}.first(cap), tc);
        er = ref_snapshot_export(&t.r, orf.data(), cap, &tr);
        sameScalars = ta == tc && ta == tr;
        if (er == HAUS_STORE_OK) t.backup.assign(orf.begin(), orf.begin() + static_cast<std::ptrdiff_t>(tr));
    } else {
        const bool wantSchema = rng.chance(2);
        uint16_t ka = 9U, kc = 9U, kr = 9U;
        uint32_t la = 7U, lc = 7U, lr = 7U;
        ea = haus_snapshot_load(&t.a, wantSchema ? &ka : nullptr, oa.data(), cap, &la);
        ec = storage::load(t.c, fc, wantSchema ? &kc : nullptr, std::span<uint8_t>{oc}.first(cap), lc);
        er = ref_snapshot_load(&t.r, wantSchema ? &kr : nullptr, orf.data(), cap, &lr);
        sameScalars = ka == kc && ka == kr && la == lc && la == lr;
    }
    check(ea == ec && ea == er && sameScalars, exporting ? "export result" : "load result");
    check(oa == oc, "C ABI and C++ outputs agree");
    check(oa == fixed(t, orf, base, er != HAUS_STORE_OK), "output matches the C11 code with the read-error fix");
}

std::vector<uint8_t> backupFor(Random &rng, const Trio &t) {
    std::vector<uint8_t> b = t.backup;
    if (b.empty() || rng.chance(8)) {
        b.resize(rng.below(120));
        rng.fill(b.data(), b.size());
        return b;
    }
    switch (rng.below(7)) {
    case 0: b[rng.below(static_cast<uint32_t>(b.size()))] ^= static_cast<uint8_t>(1U << rng.below(8)); break;
    case 1: b.resize(rng.below(static_cast<uint32_t>(b.size() + 3U))); break;
    case 2: b[6] = static_cast<uint8_t>(rng.below(4)); break;
    case 3: b[7] = static_cast<uint8_t>(rng.below(3)); break;
    case 4: b[8] = static_cast<uint8_t>(b[8] + 1U); break;
    default: break;
    }
    return b;
}

void importOp(Random &rng, Trio &t) {
    const std::vector<uint8_t> b = backupFor(rng, t);
    SimFlash fc{t.sc};
    const haus_store_err_t ea = haus_snapshot_import(&t.a, t.clock, b.data(), b.size());
    const haus_store_err_t ec = storage::importBackup(t.c, fc, t.clock, b);
    const haus_store_err_t er = ref_snapshot_import(&t.r, t.clock, b.data(), b.size());
    check(ea == ec && ea == er, "import result");
}

void verifyOp(Random &rng, Trio &t) {
    const uint8_t slot = static_cast<uint8_t>(rng.below(3));
    const bool copy = !rng.chance(3);
    const size_t cap = rng.below(4200);
    std::vector<uint8_t> oa(cap + 8U);
    rng.fill(oa.data(), oa.size());
    std::vector<uint8_t> oc = oa, orf = oa;
    haus_snapshot_header_t ha{}, hc{}, hr{};
    rng.fill(reinterpret_cast<uint8_t *>(&ha), sizeof ha);
    hc = ha;
    hr = ha;
    SimFlash fc{t.sc};
    std::optional<std::span<uint8_t>> sink;
    if (copy) sink = std::span<uint8_t>{oc}.first(cap);
    const bool va = haus_snapshot_verify_slot(&t.a, slot, &ha, copy ? oa.data() : nullptr, cap);
    const bool vc = storage::verifySlot(t.c, fc, slot, hc, sink);
    const bool vr = ref_snapshot_verify_slot(&t.r, slot, &hr, copy ? orf.data() : nullptr, cap);
    check(va == vc && va == vr && same(ha, hc) && same(ha, hr), "verify result and header");
    check(oa == oc && oa == fixed(t, orf, 0U, !vr && copy), "verify output");
}

void macOp(Random &rng, Trio &t) {
    haus_snapshot_header_t h{};
    rng.fill(reinterpret_cast<uint8_t *>(&h), sizeof h);
    h.payload_len = rng.below(400);
    std::vector<uint8_t> p(h.payload_len);
    rng.fill(p.data(), p.size());
    const bool none = rng.chance(5);
    std::array<uint8_t, 32> ma{}, mc{}, mr{};
    haus_snapshot_compute_mac(&t.a, &h, none ? nullptr : p.data(), ma.data());
    storage::computeMac(t.c, h, none ? std::span<const uint8_t>{} : std::span<const uint8_t>{p}, mc);
    ref_snapshot_compute_mac(&t.r, &h, none ? nullptr : p.data(), mr.data());
    check(ma == mc && ma == mr, "snapshot tag");
    const haus_trust_domain_t domain = static_cast<haus_trust_domain_t>(rng.below(4));
    haus_hmac_sha256_ctx_t xa{}, xc{}, xr{};
    haus_hmac_sha256_init(&xa, p.data(), std::min<size_t>(p.size(), 40U));
    xc = xa;
    xr = xa;
    haus_snapshot_mac_meta(&xa, domain, &h);
    storage::macMeta(xc, domain, h);
    ref_snapshot_mac_meta(&xr, domain, &h);
    check(std::memcmp(&xa, &xc, sizeof xa) == 0 && std::memcmp(&xa, &xr, sizeof xa) == 0, "metadata tag input");
    const uint64_t at = t.clock - std::min<uint64_t>(t.clock, rng.below(4000)) + rng.below(8000);
    check(haus_snapshot_wear_allows(&t.a, at) == storage::wearAllows(t.c, at) &&
              haus_snapshot_wear_allows(&t.a, at) == ref_snapshot_wear_allows(&t.r, at),
          "wear decision");
}

/**
 * A slot written with the store's own key: authentic, but with one rule broken (or none), so the
 * checks behind the tag are exercised, which bit flips cannot reach.
 */
void forge(Random &rng, const Trio &t, std::array<uint8_t, HAUS_SNAPSHOT_SLOT_SIZE> &slot) {
    haus_snapshot_header_t h{};
    h.magic = HAUS_SNAPSHOT_MAGIC;
    h.schema_version = static_cast<uint16_t>(t.r.min_schema + rng.below(t.r.max_schema - t.r.min_schema + 1U));
    h.flags = static_cast<uint16_t>((t.r.domain == HAUS_DOMAIN_PROD ? 2U : 0U) | 4U | (rng.chance(2) ? 1U : 0U));
    h.generation = t.r.active_generation + rng.below(3);
    h.payload_len = rng.below(200);
    uint32_t trailerMagic = HAUS_SNAPSHOT_COMMIT;
    uint32_t trailerGen = static_cast<uint32_t>(h.generation);
    switch (rng.below(10)) {
    case 0: h.generation = rng.chance(2) ? 0U : 1ULL << 32U; break;
    case 1: h.magic ^= 1U << rng.below(32); break;
    case 2: h.flags = static_cast<uint16_t>(h.flags & ~4U); break;
    case 3: h.flags = static_cast<uint16_t>(h.flags ^ 2U); break;
    case 4: h.schema_version = static_cast<uint16_t>(rng.chance(2) ? t.r.min_schema - 1U : t.r.max_schema + 1U); break;
    case 5: h.payload_len = HAUS_SNAPSHOT_MAX_PAYLOAD + 1U + rng.below(600); break;
    case 6: trailerMagic ^= 1U << rng.below(32); break;
    case 7: trailerGen ^= 1U << rng.below(32); break;
    default: break; // authentic and valid
    }
    std::vector<uint8_t> payload(h.payload_len); // the tag covers every claimed byte
    rng.fill(payload.data(), payload.size());
    haus_snapshot_compute_mac(&t.r, &h, payload.data(), h.mac);
    slot.fill(0xffU);
    const auto header = storage::detail::encode(h);
    std::copy(header.begin(), header.end(), slot.begin());
    const size_t stored = std::min<size_t>(payload.size(), HAUS_SNAPSHOT_SLOT_SIZE - storage::kHeaderBytes);
    std::copy_n(payload.begin(), stored, slot.begin() + storage::kHeaderBytes);
    const size_t at = storage::kHeaderBytes + stored;
    if (at + 8U <= slot.size()) {
        haus::wire::put32(slot, at, trailerMagic);
        haus::wire::put32(slot, at + 4U, trailerGen);
    }
}

void tamper(Random &rng, Trio &t) {
    const uint8_t slot = static_cast<uint8_t>(rng.below(2));
    std::array<std::array<uint8_t, HAUS_SNAPSHOT_SLOT_SIZE>, 2> s = t.sa.slots;
    switch (rng.below(t.ready ? 6 : 5)) {
    case 0: {
        const uint32_t at = rng.chance(2) ? rng.below(64) : rng.below(HAUS_SNAPSHOT_SLOT_SIZE);
        s[slot][at] ^= static_cast<uint8_t>(1U << rng.below(8));
        break;
    }
    case 1: s[slot].fill(0xffU); break;
    case 2: s[slot] = s[1U - slot]; break; // a slot replayed over the other
    case 3: rng.fill(s[slot].data() + rng.below(4000), 64U); break;
    case 4: {
        // The trailer of whatever the slot claims to hold.
        const uint32_t len = haus::wire::get32(s[slot], 16U);
        if (len <= HAUS_SNAPSHOT_MAX_PAYLOAD) s[slot][storage::kHeaderBytes + len + rng.below(8)] ^= static_cast<uint8_t>(1U << rng.below(8));
        break;
    }
    default: forge(rng, t, s[slot]); break;
    }
    t.sa.slots = s;
    t.sc.slots = s;
    t.sr.slots = s;
}

void randomPart(uint64_t seed) {
    gPart = "random";
    Random rng{seed * 0x9e3779b97f4a7c15ULL + 3U};
    Trio t;
    for (Sim *s : {&t.sa, &t.sc, &t.sr}) s->slots[0].fill(0xffU), s->slots[1].fill(0xffU);
    for (gStep = 0; gStep < 300; ++gStep) {
        t.clock += rng.chance(5) ? 0U : rng.chance(3) ? rng.below(6000) : rng.below(400000);
        if (rng.chance(30)) t.clock -= std::min<uint64_t>(t.clock, rng.below(3000));
        if (rng.chance(8) && t.r.commit_ring_count > 0U) {
            // Exactly one window after a recorded commit, or one millisecond either side.
            t.clock = t.r.commit_times_ms[rng.below(t.r.commit_ring_count)] + HAUS_WEAR_WINDOW_MS + rng.below(3) - 1U;
            ++gWindowEdges;
        }
        if (rng.chance(12)) tamper(rng, t);
        t.begin(rng);
        const uint32_t kind = t.ready ? rng.below(16) : 0U;
        if (kind <= 1U) initOp(rng, t);
        else if (kind <= 7U) commitOp(rng, t);
        else if (kind <= 9U) loadOp(rng, t, false);
        else if (kind <= 11U) loadOp(rng, t, true);
        else if (kind <= 12U) importOp(rng, t);
        else if (kind <= 14U) verifyOp(rng, t);
        else macOp(rng, t);
        t.end();
    }
}

/** Two hundred commits through a full wear ring: the ring wraps the same way in all three. */
void ringPart() {
    gPart = "wear ring";
    Trio t;
    std::array<uint8_t, 32> key{};
    key.fill(0x42U);
    SimFlash fc{t.sc};
    check(haus_snapshot_init_keyed(&t.a, ops(t.sa), 1U, 1U, 0U, HAUS_WEAR_RING_MAX, HAUS_DOMAIN_PROD, key.data()) ==
                  HAUS_STORE_OK &&
              storage::initKeyed(t.c, fc, 1U, 1U, 0U, HAUS_WEAR_RING_MAX, HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK &&
              ref_snapshot_init_keyed(&t.r, ops(t.sr), 1U, 1U, 0U, HAUS_WEAR_RING_MAX, HAUS_DOMAIN_PROD, key.data()) ==
                  HAUS_STORE_OK,
          "init");
    int refused = 0;
    for (gStep = 0; gStep < 200; ++gStep) {
        t.clock += 57000U; // 63 commits per hour, just under the limit
        std::array<uint8_t, 16> p{};
        p.fill(static_cast<uint8_t>(gStep));
        const haus_store_err_t ea = haus_snapshot_commit(&t.a, t.clock, 1U, p.data(), p.size());
        const haus_store_err_t ec = storage::commit(t.c, fc, t.clock, 1U, p);
        const haus_store_err_t er = ref_snapshot_commit(&t.r, t.clock, 1U, p.data(), p.size());
        check(ea == ec && ea == er, "commit");
        refused += ea == HAUS_STORE_ERR_WEAR_LIMIT ? 1 : 0;
        t.end();
    }
    check(refused == 0 && t.r.commit_ring_count == HAUS_WEAR_RING_MAX && t.r.active_generation == 200U,
          "the ring wrapped without refusing commits spaced under the hourly limit");
}

/** The C ABI refuses null pointers and stores without callbacks; the C11 code crashed. */
void nulls() {
    gPart = "null pointers";
    haus_snapshot_store_t blank{};
    std::array<uint8_t, 64> buf{};
    uint32_t len = 0U;
    size_t total = 0U;
    haus_snapshot_header_t h{};
    check(haus_snapshot_commit(&blank, 0U, 1U, buf.data(), 4U) == HAUS_STORE_ERR_ARG &&
              haus_snapshot_load(&blank, nullptr, buf.data(), buf.size(), &len) == HAUS_STORE_ERR_NOT_FOUND &&
              haus_snapshot_export(&blank, buf.data(), buf.size(), &total) == HAUS_STORE_ERR_NOT_FOUND &&
              haus_snapshot_import(&blank, 0U, buf.data(), buf.size()) == HAUS_STORE_ERR_ARG &&
              !haus_snapshot_verify_slot(&blank, 0U, &h, nullptr, 0U),
          "a store without callbacks");
    check(haus_snapshot_load(nullptr, nullptr, buf.data(), 1U, &len) == HAUS_STORE_ERR_ARG &&
              haus_snapshot_import(nullptr, 0U, buf.data(), 50U) == HAUS_STORE_ERR_CORRUPT &&
              !haus_snapshot_wear_allows(nullptr, 0U) && !haus_key_nonzero(nullptr),
          "null arguments");
    Sim sim;
    check(haus_snapshot_init_keyed(&blank, ops(sim), 1U, 1U, 0U, 1U, HAUS_DOMAIN_DEV, nullptr) == HAUS_STORE_ERR_ARG &&
              haus_snapshot_init_keyed(&blank, haus_flash_ops_t{}, 1U, 1U, 0U, 1U, HAUS_DOMAIN_DEV, buf.data()) ==
                  HAUS_STORE_ERR_ARG,
          "init without key or callbacks");
    std::array<uint8_t, 32> ka{}, kr{};
    haus_dev_default_state_key(ka.data());
    ref_dev_default_state_key(kr.data());
    const haus_nvs_posture_t pa = haus_nvs_posture();
    const haus_nvs_posture_t pr = ref_nvs_posture();
    check(ka == kr && pa.nvs_encryption_compiled == pr.nvs_encryption_compiled &&
              pa.dev_only_plaintext == pr.dev_only_plaintext && haus_key_nonzero(ka.data()) == ref_key_nonzero(kr.data()),
          "development key and posture");
}

} // namespace

int main() {
    nulls();
    ringPart();
    for (uint64_t seed = 1; seed <= 400; ++seed) {
        gSeed = seed;
        randomPart(seed);
    }
    check(gZeroizedAfterReadError > 0U && gCommits > 100U && gMounts > 10U && gLyingCommits > 0U && gWindowEdges > 0U,
          "the interesting paths were reached");
    std::printf("storage differential passed: %llu operations; C ABI == C++ == C11 (flash calls, contents, stores, "
                "outputs) under injected faults and tampering; %llu commits, %llu mounts, %llu payloads zeroized "
                "after a read error, %llu commits refused over a lying flash, %llu window edges; NVS encryption %s\n",
                static_cast<unsigned long long>(gOps), static_cast<unsigned long long>(gCommits),
                static_cast<unsigned long long>(gMounts), static_cast<unsigned long long>(gZeroizedAfterReadError),
                static_cast<unsigned long long>(gLyingCommits), static_cast<unsigned long long>(gWindowEdges),
                haus_nvs_posture().nvs_encryption_compiled ? "compiled in" : "not compiled");
    return 0;
}
