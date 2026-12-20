/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Embedded domain store and binary history journal verification over a NOR-flash simulator with
 * injected torn writes, corruption, compaction power-loss, encrypted credential checks, storage
 * exhaustion, backup/restore, and history gap / durable acknowledgement semantics.
 */

#include "haus/runtime/codec.hpp"
#include "haus/storage/domain.hpp"
#include "haus/storage/journal.h"

#include <array>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <set>
#include <string>
#include <vector>

namespace {

struct NorFlash {
    std::uint32_t sectorSize = 1024U;
    std::uint32_t sectorCount = 6U;
    std::vector<std::uint8_t> mem;
    int failWriteAfter = -1; // >= 0: simulate power cut after N write calls (torn write)
    int writes = 0;
    int failEraseAfter = -1; // >= 0: simulate power cut on N-th sector erase
    int erases = 0;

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
                    if (f.failEraseAfter >= 0 && f.erases++ >= f.failEraseAfter) return false;
                    std::memset(f.mem.data() + sec * f.sectorSize, 0xffU, f.sectorSize);
                    return true;
                }};
    }
};

#include "migration.hpp"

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

    auto failed = flash.ops();
    failed.read = [](void *, std::uint32_t, std::uint8_t *, std::size_t) { return false; };
    haus_domain_store_t badRead{};
    assert(haus_domain_mount(&badRead, failed, HAUS_DOMAIN_DEV, key) == HAUS_STORE_ERR_IO);
    rebooted.flash = failed;
    assert(haus_domain_get(&rebooted, HAUS_REC_HUB_IDENTITY, "self", buf, sizeof buf, &len, nullptr) == HAUS_STORE_ERR_IO);
    assert(haus_domain_delete(&rebooted, HAUS_REC_HUB_IDENTITY, "self", nullptr) == HAUS_STORE_ERR_IO);
    rebooted.flash = flash.ops();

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

    // 4. Confidential AEAD backup & atomic replacement restore (Wave 1 §5.3).
    std::vector<std::uint8_t> backup(4096U);
    std::size_t bLen = 0U;
    assert(haus_domain_backup(&afterCut, backup.data(), backup.size(), &bLen) == HAUS_STORE_OK);
    assert(bLen > 43U);
    // Backup must NOT leak plaintext secrets OR plaintext keys.
    const std::string backupStr(reinterpret_cast<const char *>(backup.data()), bLen);
    assert(backupStr.find(tuyaSecret) == std::string::npos);
    assert(backupStr.find("tuya:dev1") == std::string::npos);

    NorFlash freshFlash(1024U, 6U);
    haus_domain_store_t restored{};
    assert(haus_domain_mount(&restored, freshFlash.ops(), HAUS_DOMAIN_DEV, key) == HAUS_STORE_OK);
    // Seed a pre-existing stale key that must be atomically retired upon restore.
    const char *staleVal = "stale-before-restore";
    assert(haus_domain_put(&restored, HAUS_REC_ROOM, "stale-room",
                           reinterpret_cast<const std::uint8_t *>(staleVal), std::strlen(staleVal), false, nullptr) ==
           HAUS_STORE_OK);
    // Tampered backup (salt & header) is rejected before mutating store.
    backup[12] ^= 0xffU;
    assert(haus_domain_restore(&restored, backup.data(), bLen) == HAUS_STORE_ERR_AUTH);
    backup[12] ^= 0xffU;
    backup[0] ^= 0x01U;
    assert(haus_domain_restore(&restored, backup.data(), bLen) == HAUS_STORE_ERR_AUTH);
    backup[0] ^= 0x01U;
    // Stale key must still be untouched after failed restores.
    assert(haus_domain_get(&restored, HAUS_REC_ROOM, "stale-room", buf, sizeof buf, &len, nullptr) == HAUS_STORE_OK);
    assert(haus_domain_restore(&restored, backup.data(), bLen) == HAUS_STORE_OK);
    assert(haus_domain_get(&restored, HAUS_REC_CREDENTIAL, "tuya:dev1", buf, sizeof buf, &len, nullptr) ==
           HAUS_STORE_OK);
    assert(len == std::strlen(tuyaSecret) && std::memcmp(buf, tuyaSecret, len) == 0);
    // Pre-existing stale key must NOT remain in mixed old/new state after restore.
    assert(haus_domain_get(&restored, HAUS_REC_ROOM, "stale-room", buf, sizeof buf, &len, nullptr) ==
           HAUS_STORE_ERR_NOT_FOUND);
}

void testCrashSafeNonceAndTombstones() {
    std::uint8_t key[32];
    for (std::size_t i = 0; i < 32U; ++i) key[i] = static_cast<std::uint8_t>(0x71U + i);
    const char *secret = "super-secret-token-999";

    // Fault-inject at every write stage (0..4) of an encrypted put + reboot; verify distinct salts & seq advance.
    std::set<std::string> seenSalts;
    for (int cutAt = 0; cutAt <= 4; ++cutAt) {
        NorFlash flash(1024U, 4U);
        haus_domain_store_t s{};
        assert(haus_domain_mount(&s, flash.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK);
        assert(haus_domain_put(&s, HAUS_REC_CREDENTIAL, "anchor",
                               reinterpret_cast<const std::uint8_t *>("anchor-ok"), 9U, true, nullptr) ==
               HAUS_STORE_OK);

        const std::uint64_t attemptedSeq = s.next_seq;
        flash.writes = 0;
        flash.failWriteAfter = cutAt;
        assert(haus_domain_put(&s, HAUS_REC_CREDENTIAL, "cred-cut",
                               reinterpret_cast<const std::uint8_t *>(secret), std::strlen(secret), true, nullptr) ==
               HAUS_STORE_ERR_IO);
        flash.failWriteAfter = -1;

        haus_domain_store_t rebooted{};
        assert(haus_domain_mount(&rebooted, flash.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK);
        if (cutAt >= 1) assert(rebooted.next_seq > attemptedSeq);
        std::uint64_t committedSeq = 0U;
        assert(haus_domain_put(&rebooted, HAUS_REC_CREDENTIAL, "cred-cut",
                               reinterpret_cast<const std::uint8_t *>(secret), std::strlen(secret), true,
                               &committedSeq) == HAUS_STORE_OK);
        // Extract the 16-byte CSPRNG salt from flash at the newly written index entry.
        bool foundSalt = false;
        for (std::uint32_t i = 0U; i < rebooted.index_count; ++i) {
            if (rebooted.index[i].seq == committedSeq) {
                const std::uint32_t off = rebooted.index[i].flash_offset + HAUS_DOMAIN_HEADER_BYTES + 8U;
                const std::string salt(reinterpret_cast<const char *>(flash.mem.data() + off), HAUS_DOMAIN_SALT_BYTES);
                assert(seenSalts.insert(salt).second);
                foundSalt = true;
            }
        }
        assert(foundSalt);
        std::uint8_t plain[64] = {};
        std::size_t plen = 0U;
        assert(haus_domain_get(&rebooted, HAUS_REC_CREDENTIAL, "cred-cut", plain, sizeof plain, &plen, nullptr) ==
               HAUS_STORE_OK);
        assert(plen == std::strlen(secret) && std::memcmp(plain, secret, plen) == 0);
    }

    // Tombstone reclamation: create & delete more than HAUS_DOMAIN_INDEX_CAP distinct keys without ERR_SPACE.
    NorFlash tflash(4096U, 6U);
    haus_domain_store_t ts{};
    assert(haus_domain_mount(&ts, tflash.ops(), HAUS_DOMAIN_DEV, key) == HAUS_STORE_OK);
    const std::uint32_t totalCycles = HAUS_DOMAIN_INDEX_CAP + 35U;
    for (std::uint32_t i = 0U; i < totalCycles; ++i) {
        char k[32];
        std::snprintf(k, sizeof k, "ephemeral-%lu", static_cast<unsigned long>(i));
        const std::uint8_t v[4] = {1U, 2U, 3U, static_cast<std::uint8_t>(i & 0xffU)};
        assert(haus_domain_put(&ts, HAUS_REC_DEVICE, k, v, sizeof v, false, nullptr) == HAUS_STORE_OK);
        assert(haus_domain_delete(&ts, HAUS_REC_DEVICE, k, nullptr) == HAUS_STORE_OK);
    }
    assert(ts.floor_seq > 0U);
    const std::uint8_t survivor[3] = {7U, 8U, 9U};
    assert(haus_domain_put(&ts, HAUS_REC_ROOM, "living", survivor, sizeof survivor, false, nullptr) == HAUS_STORE_OK);
    haus_domain_store_t tsReboot{};
    assert(haus_domain_mount(&tsReboot, tflash.ops(), HAUS_DOMAIN_DEV, key) == HAUS_STORE_OK);
    std::uint8_t out[16] = {};
    std::size_t olen = 0U;
    assert(haus_domain_get(&tsReboot, HAUS_REC_ROOM, "living", out, sizeof out, &olen, nullptr) == HAUS_STORE_OK);
    assert(olen == 3U && out[0] == 7U && out[2] == 9U);
}

void testCompactionKeepsDeletedCredentials() {
    for (bool interrupted : {false, true}) {
        NorFlash flash(512U, 6U);
        std::array<std::uint8_t, 32> key{};
        key.fill(0x51U);
        haus_domain_store_t store{};
        assert(haus_domain_mount(&store, flash.ops(), HAUS_DOMAIN_PROD, key.data()) == HAUS_STORE_OK);
        std::array<std::uint8_t, 380> big{};
        big.fill(14U);
        assert(haus_domain_put(&store, HAUS_REC_CREDENTIAL, "revoked", big.data(), big.size(), true, nullptr) ==
               HAUS_STORE_OK);
        assert(store.write_sector == 0U);
        assert(haus_domain_delete(&store, HAUS_REC_CREDENTIAL, "revoked", nullptr) == HAUS_STORE_OK);
        assert(store.write_sector == 1U);
        const std::uint8_t value = 9U;
        std::uint64_t anchorSeq = 0U;
        assert(haus_domain_put(&store, HAUS_REC_ROOM, "anchor", &value, 1U, false, &anchorSeq) == HAUS_STORE_OK);

        if (interrupted) {
            flash.writes = 0;
            flash.failWriteAfter = 2;
        }
        assert(haus_domain_compact(&store) == (interrupted ? HAUS_STORE_ERR_IO : HAUS_STORE_OK));
        flash.failWriteAfter = -1;
        haus_domain_store_t reopened{};
        assert(haus_domain_mount(&reopened, flash.ops(), HAUS_DOMAIN_PROD, key.data()) == HAUS_STORE_OK);
        std::size_t len = 0U;
        assert(haus_domain_get(&reopened, HAUS_REC_CREDENTIAL, "revoked", big.data(), big.size(), &len, nullptr) ==
               HAUS_STORE_ERR_NOT_FOUND);
        std::uint8_t restored = 0U;
        std::uint64_t recoveredSeq = 0U;
        assert(haus_domain_get(&reopened, HAUS_REC_ROOM, "anchor", &restored, 1U, &len, &recoveredSeq) ==
               HAUS_STORE_OK);
        assert(restored == value && recoveredSeq == anchorSeq && reopened.next_seq > anchorSeq);
    }
}

void testCanonicalCodecsAndAckCursor() {
    haus_scene_t sc{};
    sc.scene_id = 7U;
    sc.action_count = 2U;
    sc.actions[0] = {10U, 1U, 1U, 1};
    sc.actions[1] = {11U, 2U, 0U, -42};
    std::array<std::uint8_t, haus::hub_codec::kMaxSceneEncoded> sbuf{};
    const std::size_t slen = haus::hub_codec::encodeScene(sc, sbuf);
    assert(slen == 8U + 22U);
    haus_scene_t scOut{};
    assert(haus::hub_codec::decodeScene(std::span<const std::uint8_t>(sbuf.data(), slen), scOut));
    assert(scOut.scene_id == 7U && scOut.action_count == 2U && scOut.actions[1].arg_i32 == -42);
    // Truncated / bad-magic scene rejected.
    assert(!haus::hub_codec::decodeScene(std::span<const std::uint8_t>(sbuf.data(), slen - 1U), scOut));
    sbuf[2] = 99U;
    assert(!haus::hub_codec::decodeScene(std::span<const std::uint8_t>(sbuf.data(), slen), scOut));

    haus_rule_t r{};
    r.rule_id = 3U;
    r.enabled = 1U;
    r.mode = HAUS_MODE_SINGLE;
    r.trigger_count = 1U;
    r.triggers[0].kind = HAUS_TRIG_STATE;
    r.triggers[0].u.state = {10U, 0U, HAUS_TRIG_FLAG_MATCH_TO, 0, 1};
    r.cond_count = 1U;
    r.conditions[0].kind = HAUS_COND_STATE;
    r.conditions[0].u.state = {1U, HAUS_OP_GTE, 10U, 50};
    r.step_count = 1U;
    r.steps[0].kind = HAUS_STEP_DEVICE_CMD;
    r.steps[0].u.cmd = {11U, 1U, 1U, 1};
    std::array<std::uint8_t, haus::hub_codec::kMaxRuleEncoded> rbuf{};
    const std::size_t rlen = haus::hub_codec::encodeRule(r, rbuf);
    assert(rlen == 12U + 16U + 14U + 14U);
    haus_rule_t rOut{};
    assert(haus::hub_codec::decodeRule(std::span<const std::uint8_t>(rbuf.data(), rlen), rOut));
    assert(rOut.rule_id == 3U && rOut.triggers[0].u.state.endpoint_id == 10U &&
           rOut.conditions[0].u.state.value == 50 && rOut.steps[0].u.cmd.endpoint_id == 11U);
    assert(!haus::hub_codec::decodeRule(std::span<const std::uint8_t>(rbuf.data(), rlen - 2U), rOut));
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
    {
        // No heap storage exists. Destruction must not wipe 1 KiB through the inline 256-byte array.
        haus::storage::domain::RecordScratch failed(HAUS_DOMAIN_MAX_VAL,
            [](std::size_t, std::size_t) noexcept -> void * { return nullptr; });
        assert(!failed && failed.size() == 0 && failed.data() == nullptr);
    }
    testDomainCore();
    testCrashSafeNonceAndTombstones();
    testCompactionKeepsDeletedCredentials();
    testCanonicalCodecsAndAckCursor();
    testSchemaRollbackAndPowerLossMigration();
    testJournal();
    std::printf("embedded domain store & history journal passed (NOR flash, torn-write crash-safe nonces, "
                "confidential AEAD backup, atomic restore, tombstone reclamation, canonical codecs, ack cursor)\n");
    return 0;
}
