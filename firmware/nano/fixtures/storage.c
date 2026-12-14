/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "storage.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

typedef struct {
    uint8_t slots[2][HAUS_SNAPSHOT_SLOT_SIZE];
    uint64_t writes;
    uint64_t erases;
    bool fail_write_after_payload;
    uint32_t fail_write_offset_min;
} mock_flash_t;

static bool flash_read(void *ctx, uint8_t slot, uint32_t off, uint8_t *dst, size_t len) {
    mock_flash_t *f = (mock_flash_t *)ctx;
    if (slot > 1U || off + len > HAUS_SNAPSHOT_SLOT_SIZE) return false;
    memcpy(dst, f->slots[slot] + off, len);
    return true;
}

static bool flash_write(void *ctx, uint8_t slot, uint32_t off, const uint8_t *src, size_t len) {
    mock_flash_t *f = (mock_flash_t *)ctx;
    if (slot > 1U || off + len > HAUS_SNAPSHOT_SLOT_SIZE) return false;
    if (f->fail_write_after_payload && off >= f->fail_write_offset_min) return false;
    memcpy(f->slots[slot] + off, src, len);
    f->writes++;
    return true;
}

static bool flash_erase(void *ctx, uint8_t slot) {
    mock_flash_t *f = (mock_flash_t *)ctx;
    if (slot > 1U) return false;
    memset(f->slots[slot], 0xff, HAUS_SNAPSHOT_SLOT_SIZE);
    f->erases++;
    return true;
}

static void test_sha256_vector(void) {
    // FIPS 180-4 vector for "abc".
    const uint8_t expected[32] = {
        0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea, 0x41, 0x41, 0x40, 0xde, 0x5d, 0xae, 0x22,
        0x23, 0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c, 0xb4, 0x10, 0xff, 0x61, 0xf2, 0x00,
        0x15, 0xad,
    };
    uint8_t digest[32];
    haus_sha256((const uint8_t *)"abc", 3U, digest);
    assert(memcmp(digest, expected, 32U) == 0);
}

static void test_diag_ring_and_zero_flash_writes(void) {
    haus_diag_ring_t ring;
    haus_diag_init(&ring);
    for (uint32_t i = 0; i < 10000U; ++i) {
        haus_diag_record(&ring, (uint64_t)i * 10ULL, 1U, 42U, (int32_t)i);
    }
    assert(ring.count == HAUS_DIAG_RING_CAP);
    assert(ring.total_logged == 10000ULL);
    assert(ring.dropped_overwritten == 10000ULL - HAUS_DIAG_RING_CAP);
    haus_diag_entry_t oldest, newest;
    assert(haus_diag_get_oldest(&ring, 0U, &oldest));
    assert(oldest.detail == (int32_t)(10000U - HAUS_DIAG_RING_CAP));
    assert(haus_diag_get_oldest(&ring, HAUS_DIAG_RING_CAP - 1U, &newest));
    assert(newest.detail == 9999);
    assert(!haus_diag_get_oldest(&ring, HAUS_DIAG_RING_CAP, &newest));
}

int main(void) {
    test_sha256_vector();
    test_diag_ring_and_zero_flash_writes();

    haus_nvs_posture_t posture = haus_nvs_posture();
    assert(!posture.nvs_encryption_compiled);
    assert(posture.dev_only_plaintext);

    mock_flash_t flash;
    memset(&flash, 0xff, sizeof(flash));
    flash.writes = 0;
    flash.erases = 0;
    flash.fail_write_after_payload = false;

    haus_flash_ops_t ops = {.ctx = &flash, .read = flash_read, .write = flash_write, .erase = flash_erase};
    haus_snapshot_store_t store;
    assert(haus_snapshot_init(&store, ops, 1U, 2U, 5000ULL, 4U) == HAUS_STORE_OK);
    assert(!store.mounted);

    // Unsupported schema rejected without touching flash.
    const uint8_t p1[] = "state-v1";
    assert(haus_snapshot_commit(&store, 10000ULL, 99U, p1, (uint32_t)sizeof(p1)) ==
           HAUS_STORE_ERR_SCHEMA);
    assert(flash.writes == 0U && flash.erases == 0U);

    // Gen 1 commits cleanly to slot 0.
    assert(haus_snapshot_commit(&store, 10000ULL, 1U, p1, (uint32_t)sizeof(p1)) == HAUS_STORE_OK);
    assert(store.mounted && store.active_slot == 0U && store.active_generation == 1ULL);

    // Rapid write within min_commit_interval_ms rejected by wear limiter.
    const uint8_t p2[] = "state-v2-updated";
    assert(haus_snapshot_commit(&store, 12000ULL, 2U, p2, (uint32_t)sizeof(p2)) ==
           HAUS_STORE_ERR_WEAR_LIMIT);

    // Gen 2 commits cleanly to slot 1 after wear interval passes.
    assert(haus_snapshot_commit(&store, 16000ULL, 2U, p2, (uint32_t)sizeof(p2)) == HAUS_STORE_OK);
    assert(store.active_slot == 1U && store.active_generation == 2ULL);

    // Torn write (power loss before commit trailer) leaves gen 2 intact on remount.
    const uint8_t p3[] = "state-v3-torn";
    flash.fail_write_after_payload = true;
    flash.fail_write_offset_min = (uint32_t)sizeof(haus_snapshot_header_t) + (uint32_t)sizeof(p3);
    assert(haus_snapshot_commit(&store, 25000ULL, 2U, p3, (uint32_t)sizeof(p3)) ==
           HAUS_STORE_ERR_IO);
    flash.fail_write_after_payload = false;

    haus_snapshot_store_t remounted;
    assert(haus_snapshot_init(&remounted, ops, 1U, 2U, 5000ULL, 4U) == HAUS_STORE_OK);
    assert(remounted.active_slot == 1U && remounted.active_generation == 2ULL);
    uint8_t loaded[64];
    uint16_t schema = 0;
    uint32_t len = 0;
    assert(haus_snapshot_load(&remounted, &schema, loaded, sizeof(loaded), &len) == HAUS_STORE_OK);
    assert(schema == 2U && len == sizeof(p2) && memcmp(loaded, p2, sizeof(p2)) == 0);

    // Export backup, tamper test, then clean restore into a brand-new flash device.
    uint8_t backup[256];
    size_t backup_len = 0;
    assert(haus_snapshot_export(&remounted, backup, sizeof(backup), &backup_len) == HAUS_STORE_OK);
    assert(backup_len == HAUS_BACKUP_HEADER_BYTES + sizeof(p2));

    mock_flash_t flash2;
    memset(&flash2, 0xff, sizeof(flash2));
    flash2.writes = 0;
    flash2.erases = 0;
    flash2.fail_write_after_payload = false;
    haus_flash_ops_t ops2 = {
        .ctx = &flash2, .read = flash_read, .write = flash_write, .erase = flash_erase};
    haus_snapshot_store_t restored;
    assert(haus_snapshot_init(&restored, ops2, 1U, 2U, 5000ULL, 4U) == HAUS_STORE_OK);

    // Flipped bit in backup is rejected by HMAC-SHA256 before any flash write.
    backup[HAUS_BACKUP_HEADER_BYTES + 2U] ^= 0x01U;
    assert(haus_snapshot_import(&restored, 10000ULL, backup, backup_len) == HAUS_STORE_ERR_AUTH);
    assert(flash2.writes == 0U && !restored.mounted);
    backup[HAUS_BACKUP_HEADER_BYTES + 2U] ^= 0x01U;

    // Clean restore succeeds and verifies exact schema and bytes.
    assert(haus_snapshot_import(&restored, 10000ULL, backup, backup_len) == HAUS_STORE_OK);
    assert(haus_snapshot_load(&restored, &schema, loaded, sizeof(loaded), &len) == HAUS_STORE_OK);
    assert(schema == 2U && len == sizeof(p2) && memcmp(loaded, p2, sizeof(p2)) == 0);

    // Hourly wear budget cap enforced, then lifts after 1 hour monotonic time.
    assert(haus_snapshot_commit(&restored, 20000ULL, 2U, p2, (uint32_t)sizeof(p2)) ==
           HAUS_STORE_OK);
    assert(haus_snapshot_commit(&restored, 30000ULL, 2U, p2, (uint32_t)sizeof(p2)) ==
           HAUS_STORE_OK);
    assert(haus_snapshot_commit(&restored, 40000ULL, 2U, p2, (uint32_t)sizeof(p2)) ==
           HAUS_STORE_OK);
    assert(haus_snapshot_commit(&restored, 50000ULL, 2U, p2, (uint32_t)sizeof(p2)) ==
           HAUS_STORE_ERR_WEAR_LIMIT);
    assert(haus_snapshot_commit(&restored, 10000ULL + HAUS_WEAR_WINDOW_MS + 1000ULL, 2U, p2,
                                (uint32_t)sizeof(p2)) == HAUS_STORE_OK);

    // Both slots damaged (torn slot 0 + corrupted slot 1) fails closed cleanly.
    flash.slots[1][sizeof(haus_snapshot_header_t) + 1U] ^= 0x80U;
    assert(haus_snapshot_init(&remounted, ops, 1U, 2U, 5000ULL, 4U) == HAUS_STORE_OK);
    assert(!remounted.mounted);

    // On flash2 (intact slot 0 gen 5 and intact slot 1 gen 4), corrupting active slot 0 falls back
    // cleanly to intact slot 1 gen 4 on remount.
    assert(restored.active_slot == 0U && restored.active_generation == 5ULL);
    flash2.slots[0][sizeof(haus_snapshot_header_t) + 1U] ^= 0x80U;
    assert(haus_snapshot_init(&remounted, ops2, 1U, 2U, 5000ULL, 4U) == HAUS_STORE_OK);
    assert(remounted.mounted && remounted.active_slot == 1U && remounted.active_generation == 4ULL);

    puts("Nano storage snapshot, wear-limit and backup fixture passed");
    return 0;
}
