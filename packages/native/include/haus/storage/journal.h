/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Compact bounded binary history journal (C ABI): sector-ring event log with origin-scoped
 * monotonic sequence numbers, CRC-32 integrity, explicit gap tracking, and durable
 * storage-provider acknowledgements so Nano/Mini never evict unacknowledged history unless
 * forced by ring capacity, and never allow history to overwrite configuration storage.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/storage/domain.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_JOURNAL_MAGIC 0x484AU /* "HJ" */
#define HAUS_JOURNAL_REC_BYTES 44U

typedef struct {
    uint64_t seq;
    uint64_t mono_ms;
    uint32_t wall_s;
    uint32_t endpoint_id;
    uint16_t prop_id;
    uint8_t val_type;    /* 1: bool, 2: int64, 3: scaled*1000 */
    uint8_t origin_kind; /* 1: reported, 2: command, 3: automation, 4: availability */
    int64_t value;
} haus_journal_event_t;

typedef struct {
    uint64_t oldest_seq;
    uint64_t head_seq;
    uint64_t acked_seq;
    uint64_t evicted_events;
    uint64_t evicted_unacked;
    uint32_t gap_count;
    uint64_t flash_erases;
    uint64_t flash_writes;
    uint32_t corrupt_skipped;
} haus_journal_stats_t;

typedef struct {
    haus_block_flash_ops_t flash;
    uint32_t epoch;
    bool mounted;
    uint32_t write_sector;
    uint32_t write_slot;
    uint32_t slots_per_sector;
    haus_journal_stats_t stats;
} haus_journal_t;

typedef bool (*haus_journal_read_fn)(void *ctx, const haus_journal_event_t *ev);

haus_store_err_t haus_journal_mount(haus_journal_t *j, haus_block_flash_ops_t flash, uint32_t epoch);

haus_store_err_t haus_journal_append(haus_journal_t *j, uint64_t mono_ms, uint32_t wall_s,
                                     uint32_t endpoint_id, uint16_t prop_id, uint8_t val_type,
                                     uint8_t origin_kind, int64_t value, uint64_t *out_seq);

/** Reads events with `seq > since_seq` up to `limit` (0 = all); sets `out_gap` if `since_seq + 1 < oldest_seq`. */
haus_store_err_t haus_journal_read_since(const haus_journal_t *j, uint64_t since_seq, uint32_t limit,
                                         haus_journal_read_fn fn, void *ctx, bool *out_gap,
                                         uint64_t *out_next_seq);

/** Records durable acknowledgement from a cluster storage provider (monotonic). */
haus_store_err_t haus_journal_ack(haus_journal_t *j, uint64_t acked_seq);

#ifdef __cplusplus
}
#endif
