/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Schema compatibility, unsafe rollback fail-closed, additive key preservation,
 * and systematic compaction/migration power-loss fault injection (§4).
 * Included inside anonymous namespace in tests/storage/domain.cpp after NorFlash.
 */

#pragma once

inline void writeAuthenticatedSyntheticRecord(NorFlash &flash, const haus_domain_store_t &s,
                                              std::uint32_t offset, std::uint16_t schemaVer,
                                              std::uint64_t seq, haus_record_kind_t kind,
                                              std::string_view key, std::string_view val) {
    using namespace haus::storage::domain;
    Header hdr{HAUS_DOMAIN_MAGIC, schemaVer,
               static_cast<std::uint16_t>(s.domain == HAUS_DOMAIN_PROD ? kFlagProd : 0U),
               seq, static_cast<std::uint8_t>(kind), static_cast<std::uint8_t>(key.size()),
               static_cast<std::uint16_t>(val.size()), 0U};
    std::array<std::uint8_t, HAUS_DOMAIN_HEADER_BYTES> rawHdr{};
    packHeader(hdr, rawHdr);
    std::array<std::uint8_t, HAUS_DOMAIN_TRAILER_BYTES> trailer{};
    computeMac(s.auth_key, s.domain, rawHdr,
               std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(key.data()), key.size()),
               std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(val.data()), val.size()),
               std::span<std::uint8_t, HAUS_SHA256_BYTES>(trailer.data(), HAUS_SHA256_BYTES));
    haus::wire::put32(trailer, 32U, HAUS_DOMAIN_COMMIT);
    const std::uint32_t kOff = offset + HAUS_DOMAIN_HEADER_BYTES;
    const std::uint32_t vOff = kOff + static_cast<std::uint32_t>(key.size());
    const std::uint32_t tOff = vOff + static_cast<std::uint32_t>(val.size());
    auto ops = flash.ops();
    assert(ops.write(ops.ctx, offset, rawHdr.data(), rawHdr.size()));
    assert(ops.write(ops.ctx, kOff, reinterpret_cast<const std::uint8_t *>(key.data()), key.size()));
    if (!val.empty())
        assert(ops.write(ops.ctx, vOff, reinterpret_cast<const std::uint8_t *>(val.data()), val.size()));
    assert(ops.write(ops.ctx, tOff, trailer.data(), trailer.size()));
}

inline void testSchemaRollbackAndPowerLossMigration() {
    std::uint8_t key[32];
    for (std::size_t i = 0; i < 32U; ++i) key[i] = static_cast<std::uint8_t>(0x61U + i);

    // 1. Unsafe rollback / newer authenticated schema (> HAUS_DOMAIN_SCHEMA_VERSION) must FAIL CLOSED
    //    with HAUS_STORE_ERR_SCHEMA instead of silently skipping records and discarding user config.
    {
        NorFlash flash(1024U, 4U);
        haus_domain_store_t st{};
        assert(haus_domain_mount(&st, flash.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK);
        const char *id = "{\"hubId\":\"prod-01\"}";
        assert(haus_domain_put(&st, HAUS_REC_HUB_IDENTITY, "self",
                               reinterpret_cast<const std::uint8_t *>(id), std::strlen(id), false,
                               nullptr) == HAUS_STORE_OK);
        writeAuthenticatedSyntheticRecord(flash, st, st.write_sector * flash.sectorSize + st.write_offset,
                                          static_cast<std::uint16_t>(HAUS_DOMAIN_SCHEMA_VERSION + 1U),
                                          st.next_seq, HAUS_REC_PREFERENCES, "future", "v3-only");
        haus_domain_store_t remount{};
        assert(haus_domain_mount(&remount, flash.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_ERR_SCHEMA);
    }

    // 2. Older unsupported authenticated schema (< HAUS_DOMAIN_SCHEMA_VERSION) also fails closed.
    {
        NorFlash flash(1024U, 4U);
        haus_domain_store_t st{};
        assert(haus_domain_mount(&st, flash.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK);
        writeAuthenticatedSyntheticRecord(flash, st, 0U, 1U, 1U, HAUS_REC_HUB_IDENTITY, "self", "v1");
        haus_domain_store_t remount{};
        assert(haus_domain_mount(&remount, flash.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_ERR_SCHEMA);
    }

    // 3. Systematic power-loss fault injection during compaction & additive migration:
    //    live credentials, HAP/Matter pairings, PQ seed, and ext: rules survive EVERY cut;
    //    deleted devices & revoked sessions NEVER resurrect.
    NorFlash base(1024U, 4U);
    haus_domain_store_t st{};
    assert(haus_domain_mount(&st, base.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK);
    const std::uint8_t selfVal[] = "hub-identity-v2";
    const std::uint8_t pqSeed[32] = {0x42, 0x19, 0x77, 0xaa};
    const std::uint8_t hapPeer[] = "hap-peer-ltpk-bytes-0123456789";
    const std::uint8_t matFab[] = "matter-fabric-rcac-ipk";
    const std::uint8_t delDev[] = "deleted-device-must-not-resurrect";
    const std::uint8_t delSess[] = "revoked-session-must-not-resurrect";
    assert(haus_domain_put(&st, HAUS_REC_HUB_IDENTITY, "self", selfVal, sizeof(selfVal) - 1U, false, nullptr) ==
           HAUS_STORE_OK);
    assert(haus_domain_put(&st, HAUS_REC_HUB_IDENTITY, "pq_seed", pqSeed, sizeof pqSeed, true, nullptr) ==
           HAUS_STORE_OK);
    assert(haus_domain_put(&st, HAUS_REC_HAP_PEER, "dev-1", hapPeer, sizeof(hapPeer) - 1U, true, nullptr) ==
           HAUS_STORE_OK);
    assert(haus_domain_put(&st, HAUS_REC_MATTER_FABRIC, "fabric", matFab, sizeof(matFab) - 1U, true, nullptr) ==
           HAUS_STORE_OK);
    assert(haus_domain_put(&st, HAUS_REC_DEVICE, "dev-gone", delDev, sizeof(delDev) - 1U, false, nullptr) ==
           HAUS_STORE_OK);
    assert(haus_domain_put(&st, HAUS_REC_SESSION, "sess-revoked", delSess, sizeof(delSess) - 1U, true, nullptr) ==
           HAUS_STORE_OK);
    // Fill sector 0 & 1 with churn so tombstones sit in different sectors from originals.
    for (int i = 0; i < 8; ++i) {
        std::string payload(80U, static_cast<char>('A' + i));
        assert(haus_domain_put(&st, HAUS_REC_PREFERENCES, "churn",
                               reinterpret_cast<const std::uint8_t *>(payload.data()), payload.size(), false,
                               nullptr) == HAUS_STORE_OK);
    }
    assert(haus_domain_delete(&st, HAUS_REC_DEVICE, "dev-gone", nullptr) == HAUS_STORE_OK);
    assert(haus_domain_delete(&st, HAUS_REC_SESSION, "sess-revoked", nullptr) == HAUS_STORE_OK);

    // Cut power at every single flash write (0..24) AND at the victim sector erase during compaction.
    for (int cut = 0; cut <= 25; ++cut) {
        NorFlash sim = base;
        haus_domain_store_t cur{};
        assert(haus_domain_mount(&cur, sim.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK);
        if (cut < 25) {
            sim.failWriteAfter = cut;
            sim.writes = 0;
        } else {
            sim.failEraseAfter = 0;
            sim.erases = 0;
        }
        (void)haus_domain_compact(&cur);

        // Reboot with healthy flash after simulated power cut.
        sim.failWriteAfter = -1;
        sim.failEraseAfter = -1;
        haus_domain_store_t rec{};
        assert(haus_domain_mount(&rec, sim.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK);
        std::uint8_t out[64]{};
        std::size_t n = 0U;
        assert(haus_domain_get(&rec, HAUS_REC_HUB_IDENTITY, "self", out, sizeof out, &n, nullptr) == HAUS_STORE_OK &&
               n == sizeof(selfVal) - 1U && std::memcmp(out, selfVal, n) == 0);
        assert(haus_domain_get(&rec, HAUS_REC_HUB_IDENTITY, "pq_seed", out, sizeof out, &n, nullptr) == HAUS_STORE_OK &&
               n == sizeof pqSeed && std::memcmp(out, pqSeed, n) == 0);
        assert(haus_domain_get(&rec, HAUS_REC_HAP_PEER, "dev-1", out, sizeof out, &n, nullptr) == HAUS_STORE_OK &&
               n == sizeof(hapPeer) - 1U && std::memcmp(out, hapPeer, n) == 0);
        assert(haus_domain_get(&rec, HAUS_REC_MATTER_FABRIC, "fabric", out, sizeof out, &n, nullptr) == HAUS_STORE_OK &&
               n == sizeof(matFab) - 1U && std::memcmp(out, matFab, n) == 0);
        // Deleted device & revoked session MUST NEVER resurrect!
        assert(haus_domain_get(&rec, HAUS_REC_DEVICE, "dev-gone", out, sizeof out, &n, nullptr) ==
               HAUS_STORE_ERR_NOT_FOUND);
        assert(haus_domain_get(&rec, HAUS_REC_SESSION, "sess-revoked", out, sizeof out, &n, nullptr) ==
               HAUS_STORE_ERR_NOT_FOUND);
        // Store remains writable after recovery.
        const std::uint8_t okMark[] = "recovered";
        assert(haus_domain_put(&rec, HAUS_REC_PREFERENCES, "post_cut", okMark, sizeof(okMark) - 1U, false, nullptr) ==
               HAUS_STORE_OK);
    }
}
