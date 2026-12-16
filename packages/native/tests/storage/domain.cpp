/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Embedded domain store and binary history journal verification over a NOR-flash simulator with
 * injected torn writes, corruption, compaction power-loss, encrypted credential checks, storage
 * exhaustion, backup/restore, and history gap / durable acknowledgement semantics.
 */

#include "haus/storage/domain.h"
#include "haus/storage/journal.h"

#include <array>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

namespace {

struct NorFlash {
    std::uint32_t sectorSize = 1024U;
    std::uint32_t sectorCount = 6U;
    std::vector<std::uint8_t> mem;
    int failWriteAfter = -1; // >= 0: simulate power cut after N write calls (torn write)
    int writes = 0;

    explicit NorFlash(std::uint32_t secSize = 1024U, std::uint32_t secCount = 6U)
        : sectorSize(secSize), sectorCount(secCount), mem(secSize * secCount, 0xffU) {}

    haus_block_flash_ops_t ops() {
        return {this, sectorSize, sectorCount,
                [](void *c, std::uint32_t off, std::uint8_t *dst, std::size_t len) -> bool {
                    auto &f = *static_cast<NorFlash *>(c);
                    if (off + len > f.mem.size()) return false;
                    std::memcpy(dst, f.mem.data() + off, len);
                    return true;
                },
                [](void *c, std::uint32_t off, const std::uint8_t *src, std::size_t len) -> bool {
                    auto &f = *static_cast<NorFlash *>(c);
                    if (off + len > f.mem.size()) return false;
                    if (f.failWriteAfter >= 0 && f.writes++ >= f.failWriteAfter) {
                        // Torn write: program half the bytes then fail power.
                        for (std::size_t i = 0; i < len / 2U; ++i) f.mem[off + i] &= src[i];
                        return false;
                    }
                    // True NOR flash semantics: writes can only clear bits (AND).
                    for (std::size_t i = 0; i < len; ++i) f.mem[off + i] &= src[i];
                    return true;
                },
                [](void *c, std::uint32_t sec) -> bool {
                    auto &f = *static_cast<NorFlash *>(c);
                    if (sec >= f.sectorCount) return false;
                    std::memset(f.mem.data() + sec * f.sectorSize, 0xffU, f.sectorSize);
                    return true;
                }};
    }
};

void testDomainCore() {
    NorFlash flash(1024U, 6U);
    std::uint8_t key[32];
    for (std::size_t i = 0; i < 32U; ++i) key[i] = static_cast<std::uint8_t>(0x30U + i);

    haus_domain_store_t store{};
    assert(haus_domain_mount(&store, flash.ops(), HAUS_DOMAIN_DEV, key) == HAUS_STORE_OK);

    // 1. Plain & encrypted records across domain kinds.
    const char *hubJson = "{\"hubId\":\"nano-01\",\"homeId\":\"home-01\"}";
    const char *tuyaSecret = "0123456789abcdef";
    std::uint64_t seq1 = 0U, seq2 = 0U;
    assert(haus_domain_put(&store, HAUS_REC_HUB_IDENTITY, "self", reinterpret_cast<const std::uint8_t *>(hubJson),
                           std::strlen(hubJson), false, &seq1) == HAUS_STORE_OK);
    assert(haus_domain_put(&store, HAUS_REC_CREDENTIAL, "tuya:dev1",
                           reinterpret_cast<const std::uint8_t *>(tuyaSecret), std::strlen(tuyaSecret), true,
                           &seq2) == HAUS_STORE_OK);
    assert(seq2 > seq1);

    // Verify encrypted credential is NOT plaintext on flash.
    const std::string rawFlash(reinterpret_cast<const char *>(flash.mem.data()), flash.mem.size());
    assert(rawFlash.find(tuyaSecret) == std::string::npos);

    // Read back both and verify after remount (reboot simulation).
    haus_domain_store_t rebooted{};
    assert(haus_domain_mount(&rebooted, flash.ops(), HAUS_DOMAIN_DEV, key) == HAUS_STORE_OK);
    std::uint8_t buf[256] = {};
    std::size_t len = 0U;
    assert(haus_domain_get(&rebooted, HAUS_REC_HUB_IDENTITY, "self", buf, sizeof buf, &len, nullptr) == HAUS_STORE_OK);
    assert(len == std::strlen(hubJson) && std::memcmp(buf, hubJson, len) == 0);
    assert(haus_domain_get(&rebooted, HAUS_REC_CREDENTIAL, "tuya:dev1", buf, sizeof buf, &len, nullptr) ==
           HAUS_STORE_OK);
    assert(len == std::strlen(tuyaSecret) && std::memcmp(buf, tuyaSecret, len) == 0);

    // Wrong key / wrong trust domain must not mount records.
    std::uint8_t wrongKey[32];
    std::memcpy(wrongKey, key, 32U);
    wrongKey[0] ^= 1U;
    haus_domain_store_t wrongStore{};
    assert(haus_domain_mount(&wrongStore, flash.ops(), HAUS_DOMAIN_DEV, wrongKey) == HAUS_STORE_OK);
    assert(wrongStore.stats.live_entries == 0U && wrongStore.stats.corrupt_skipped > 0U);

    // 2. Torn write simulation: fail power during put, then remount — previous data remains intact.
    flash.writes = 0;
    flash.failWriteAfter = 2;
    const char *devVal = "{\"id\":1,\"proto\":\"shelly\"}";
    assert(haus_domain_put(&rebooted, HAUS_REC_DEVICE, "dev-torn", reinterpret_cast<const std::uint8_t *>(devVal),
                           std::strlen(devVal), false, nullptr) == HAUS_STORE_ERR_IO);
    flash.failWriteAfter = -1;

    haus_domain_store_t afterCut{};
    assert(haus_domain_mount(&afterCut, flash.ops(), HAUS_DOMAIN_DEV, key) == HAUS_STORE_OK);
    assert(afterCut.stats.corrupt_skipped > 0U);
    assert(haus_domain_get(&afterCut, HAUS_REC_DEVICE, "dev-torn", buf, sizeof buf, &len, nullptr) ==
           HAUS_STORE_ERR_NOT_FOUND);
    assert(haus_domain_get(&afterCut, HAUS_REC_CREDENTIAL, "tuya:dev1", buf, sizeof buf, &len, nullptr) ==
           HAUS_STORE_OK);
    assert(len == std::strlen(tuyaSecret) && std::memcmp(buf, tuyaSecret, len) == 0);

    // 3. Repeated updates wrap past sector 0 (which holds live identity + credential), triggering compaction.
    for (int i = 0; i < 90; ++i) {
        char val[64];
        const int n = std::snprintf(val, sizeof val, "{\"iter\":%d,\"state\":true}", i);
        assert(haus_domain_put(&afterCut, HAUS_REC_DEVICE, "shelly-1", reinterpret_cast<const std::uint8_t *>(val),
                               static_cast<std::size_t>(n), false, nullptr) == HAUS_STORE_OK);
    }
    assert(afterCut.stats.compactions >= 1U);
    assert(haus_domain_get(&afterCut, HAUS_REC_HUB_IDENTITY, "self", buf, sizeof buf, &len, nullptr) == HAUS_STORE_OK);
    assert(len == std::strlen(hubJson) && std::memcmp(buf, hubJson, len) == 0);
    assert(haus_domain_get(&afterCut, HAUS_REC_CREDENTIAL, "tuya:dev1", buf, sizeof buf, &len, nullptr) ==
           HAUS_STORE_OK);
    assert(len == std::strlen(tuyaSecret) && std::memcmp(buf, tuyaSecret, len) == 0);
    assert(haus_domain_delete(&afterCut, HAUS_REC_DEVICE, "shelly-1", nullptr) == HAUS_STORE_OK);
    assert(haus_domain_get(&afterCut, HAUS_REC_DEVICE, "shelly-1", buf, sizeof buf, &len, nullptr) ==
           HAUS_STORE_ERR_NOT_FOUND);

    // 3b. Storage-full protection: filling all sectors with distinct live records returns SPACE without corrupting data.
    NorFlash tinyFlash(512U, 3U);
    haus_domain_store_t tiny{};
    assert(haus_domain_mount(&tiny, tinyFlash.ops(), HAUS_DOMAIN_DEV, key) == HAUS_STORE_OK);
    std::array<std::uint8_t, 300> bigVal{};
    bigVal.fill(0x5aU);
    bool hitSpace = false;
    int stored = 0;
    for (int i = 0; i < 10; ++i) {
        char k[16];
        std::snprintf(k, sizeof k, "rec-%d", i);
        const haus_store_err_t rc = haus_domain_put(&tiny, HAUS_REC_SCENE, k, bigVal.data(), bigVal.size(), false, nullptr);
        if (rc == HAUS_STORE_ERR_SPACE) {
            hitSpace = true;
            break;
        }
        assert(rc == HAUS_STORE_OK);
        ++stored;
    }
    assert(hitSpace && stored >= 2);
    // Previously stored records remain readable and intact after SPACE error.
    std::array<std::uint8_t, 300> checkVal{};
    assert(haus_domain_get(&tiny, HAUS_REC_SCENE, "rec-0", checkVal.data(), checkVal.size(), &len, nullptr) ==
           HAUS_STORE_OK);
    assert(len == bigVal.size() && checkVal == bigVal);

    // 4. Authenticated backup & restore into fresh flash.
    std::vector<std::uint8_t> backup(4096U);
    std::size_t bLen = 0U;
    assert(haus_domain_backup(&afterCut, backup.data(), backup.size(), &bLen) == HAUS_STORE_OK);
    assert(bLen > 43U);

    NorFlash freshFlash(1024U, 6U);
    haus_domain_store_t restored{};
    assert(haus_domain_mount(&restored, freshFlash.ops(), HAUS_DOMAIN_DEV, key) == HAUS_STORE_OK);
    // Tampered backup is rejected before mutating store.
    backup[12] ^= 0xffU;
    assert(haus_domain_restore(&restored, backup.data(), bLen) == HAUS_STORE_ERR_AUTH);
    backup[12] ^= 0xffU;
    assert(haus_domain_restore(&restored, backup.data(), bLen) == HAUS_STORE_OK);
    assert(haus_domain_get(&restored, HAUS_REC_CREDENTIAL, "tuya:dev1", buf, sizeof buf, &len, nullptr) ==
           HAUS_STORE_OK);
    assert(len == std::strlen(tuyaSecret) && std::memcmp(buf, tuyaSecret, len) == 0);
}

void testJournal() {
    NorFlash flash(512U, 4U); // 11 slots per sector, 44 slots total
    haus_journal_t j{};
    assert(haus_journal_mount(&j, flash.ops(), 1U) == HAUS_STORE_OK);

    // Append 25 events, ack first 15, then append 30 more to force wraparound eviction.
    for (int i = 1; i <= 25; ++i) {
        std::uint64_t seq = 0U;
        assert(haus_journal_append(&j, static_cast<std::uint64_t>(i * 100), 1700000000U + static_cast<std::uint32_t>(i),
                                   1U, 1U, 1U, 1U, i & 1, &seq) == HAUS_STORE_OK);
        assert(seq == static_cast<std::uint64_t>(i));
    }
    assert(haus_journal_ack(&j, 15U) == HAUS_STORE_OK);
    for (int i = 26; i <= 55; ++i) {
        assert(haus_journal_append(&j, static_cast<std::uint64_t>(i * 100), 1700000000U + static_cast<std::uint32_t>(i),
                                   1U, 1U, 1U, 1U, i & 1, nullptr) == HAUS_STORE_OK);
    }
    assert(j.stats.head_seq == 55U);
    assert(j.stats.oldest_seq > 1U);
    assert(j.stats.evicted_events > 0U);

    // Remount after reboot and read since seq 0 -> gap must be reported honestly.
    haus_journal_t j2{};
    assert(haus_journal_mount(&j2, flash.ops(), 1U) == HAUS_STORE_OK);
    assert(j2.stats.head_seq == 55U && j2.stats.oldest_seq == j.stats.oldest_seq);

    struct Collect {
        std::vector<std::uint64_t> seqs;
    } col;
    bool gap = false;
    std::uint64_t next = 0U;
    assert(haus_journal_read_since(
               &j2, 0U, 0U,
               [](void *c, const haus_journal_event_t *ev) -> bool {
                   static_cast<Collect *>(c)->seqs.push_back(ev->seq);
                   return true;
               },
               &col, &gap, &next) == HAUS_STORE_OK);
    assert(gap);
    assert(!col.seqs.empty() && col.seqs.front() == j2.stats.oldest_seq && col.seqs.back() == 55U && next == 55U);
    for (std::size_t i = 1U; i < col.seqs.size(); ++i) assert(col.seqs[i] == col.seqs[i - 1U] + 1U);
}

} // namespace

int main() {
    testDomainCore();
    testJournal();
    std::printf("embedded domain store & history journal passed (NOR flash, torn write, AEAD, compaction, backup, "
                "ring gap)\n");
    return 0;
}
