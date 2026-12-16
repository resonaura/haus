/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Bounded binary history journal C ABI implementation (haus/storage/journal.h). */

#include "haus/storage/journal.hpp"

#include <array>
#include <cstdint>
#include <cstring>

namespace {

using namespace haus::storage::journal;

static_assert([] {
    haus_journal_event_t a{7U, 12345U, 1700000000U, 3U, 1U, 2U, 1U, -42};
    std::array<std::uint8_t, HAUS_JOURNAL_REC_BYTES> raw{};
    pack(a, 1U, raw);
    haus_journal_event_t b{};
    return unpack(raw, b) && b.seq == 7U && b.endpoint_id == 3U && b.value == -42;
}());

bool flashOk(const haus_block_flash_ops_t &f) {
    return f.read != nullptr && f.write != nullptr && f.erase_sector != nullptr &&
           f.sector_size >= HAUS_JOURNAL_REC_BYTES && f.sector_count >= 2U;
}

bool isBlank(std::span<const std::uint8_t, HAUS_JOURNAL_REC_BYTES> raw) {
    for (const std::uint8_t b : raw)
        if (b != 0xffU) return false;
    return true;
}

/** Scans a sector's valid event count and min/max sequence numbers. */
void inspectSector(const haus_journal_t &j, std::uint32_t sec, std::uint32_t &validCount, std::uint64_t &minSeq,
                   std::uint64_t &maxSeq) {
    validCount = 0U;
    minSeq = UINT64_MAX;
    maxSeq = 0U;
    std::array<std::uint8_t, HAUS_JOURNAL_REC_BYTES> raw{};
    for (std::uint32_t slot = 0U; slot < j.slots_per_sector; ++slot) {
        const std::uint32_t off = sec * j.flash.sector_size + slot * HAUS_JOURNAL_REC_BYTES;
        if (!j.flash.read(j.flash.ctx, off, raw.data(), raw.size())) break;
        if (isBlank(raw)) break;
        haus_journal_event_t ev{};
        if (unpack(raw, ev)) {
            ++validCount;
            if (ev.seq < minSeq) minSeq = ev.seq;
            if (ev.seq > maxSeq) maxSeq = ev.seq;
        }
    }
}

void recomputeOldest(haus_journal_t &j) {
    std::uint64_t minSeq = UINT64_MAX;
    for (std::uint32_t sec = 0U; sec < j.flash.sector_count; ++sec) {
        std::uint32_t count = 0U;
        std::uint64_t sMin = 0U, sMax = 0U;
        inspectSector(j, sec, count, sMin, sMax);
        if (count > 0U && sMin < minSeq) minSeq = sMin;
    }
    j.stats.oldest_seq = minSeq == UINT64_MAX ? 0U : minSeq;
}

} // namespace

extern "C" {

haus_store_err_t haus_journal_mount(haus_journal_t *j, haus_block_flash_ops_t flash, uint32_t epoch) {
    if (j == nullptr || !flashOk(flash)) return HAUS_STORE_ERR_ARG;
    std::memset(j, 0, sizeof *j);
    j->flash = flash;
    j->epoch = epoch;
    j->slots_per_sector = flash.sector_size / HAUS_JOURNAL_REC_BYTES;

    std::uint64_t minSeq = UINT64_MAX;
    std::uint64_t maxSeq = 0U;
    std::uint32_t tailSec = 0U;
    std::uint32_t tailSlot = 0U;
    bool found = false;
    std::array<std::uint8_t, HAUS_JOURNAL_REC_BYTES> raw{};

    for (std::uint32_t sec = 0U; sec < flash.sector_count; ++sec) {
        for (std::uint32_t slot = 0U; slot < j->slots_per_sector; ++slot) {
            const std::uint32_t off = sec * flash.sector_size + slot * HAUS_JOURNAL_REC_BYTES;
            if (!flash.read(flash.ctx, off, raw.data(), raw.size())) return HAUS_STORE_ERR_IO;
            if (isBlank(raw)) break;
            haus_journal_event_t ev{};
            if (!unpack(raw, ev)) {
                ++j->stats.corrupt_skipped;
                continue;
            }
            if (ev.seq < minSeq) minSeq = ev.seq;
            if (!found || ev.seq >= maxSeq) {
                found = true;
                maxSeq = ev.seq;
                tailSec = sec;
                tailSlot = slot + 1U;
            }
        }
    }

    j->stats.oldest_seq = found ? minSeq : 0U;
    j->stats.head_seq = maxSeq;
    j->write_sector = found ? tailSec : 0U;
    j->write_slot = found ? tailSlot : 0U;
    j->mounted = true;
    return HAUS_STORE_OK;
}

haus_store_err_t haus_journal_append(haus_journal_t *j, uint64_t mono_ms, uint32_t wall_s, uint32_t endpoint_id,
                                     uint16_t prop_id, uint8_t val_type, uint8_t origin_kind, int64_t value,
                                     uint64_t *out_seq) {
    if (j == nullptr || !j->mounted) return HAUS_STORE_ERR_ARG;
    if (j->write_slot >= j->slots_per_sector) {
        const std::uint32_t nextSec = (j->write_sector + 1U) % j->flash.sector_count;
        std::uint32_t evicted = 0U;
        std::uint64_t sMin = 0U, sMax = 0U;
        inspectSector(*j, nextSec, evicted, sMin, sMax);
        if (!j->flash.erase_sector(j->flash.ctx, nextSec)) return HAUS_STORE_ERR_IO;
        ++j->stats.flash_erases;
        if (evicted > 0U) {
            j->stats.evicted_events += evicted;
            if (sMax > j->stats.acked_seq) {
                j->stats.evicted_unacked += evicted;
                ++j->stats.gap_count;
            }
            recomputeOldest(*j);
        }
        j->write_sector = nextSec;
        j->write_slot = 0U;
    }

    const std::uint64_t seq = j->stats.head_seq + 1ULL;
    const haus_journal_event_t ev{seq, mono_ms, wall_s, endpoint_id, prop_id, val_type, origin_kind, value};
    std::array<std::uint8_t, HAUS_JOURNAL_REC_BYTES> raw{};
    pack(ev, j->epoch, raw);
    const std::uint32_t off = j->write_sector * j->flash.sector_size + j->write_slot * HAUS_JOURNAL_REC_BYTES;
    if (!j->flash.write(j->flash.ctx, off, raw.data(), raw.size())) return HAUS_STORE_ERR_IO;

    ++j->write_slot;
    ++j->stats.flash_writes;
    j->stats.head_seq = seq;
    if (j->stats.oldest_seq == 0U) j->stats.oldest_seq = seq;
    if (out_seq != nullptr) *out_seq = seq;
    return HAUS_STORE_OK;
}

haus_store_err_t haus_journal_read_since(const haus_journal_t *j, uint64_t since_seq, uint32_t limit,
                                         haus_journal_read_fn fn, void *ctx, bool *out_gap,
                                         uint64_t *out_next_seq) {
    if (j == nullptr || !j->mounted || fn == nullptr) return HAUS_STORE_ERR_ARG;
    const bool gap = j->stats.oldest_seq > 1U && since_seq + 1ULL < j->stats.oldest_seq;
    if (out_gap != nullptr) *out_gap = gap;
    std::uint64_t cursor = gap ? j->stats.oldest_seq - 1ULL : since_seq;
    std::uint32_t emitted = 0U;
    std::array<std::uint8_t, HAUS_JOURNAL_REC_BYTES> raw{};

    // Walk sectors from oldest (write_sector + 1) wrapping around to write_sector so events emit in order.
    for (std::uint32_t step = 1U; step <= j->flash.sector_count; ++step) {
        const std::uint32_t sec = (j->write_sector + step) % j->flash.sector_count;
        const std::uint32_t limitSlot = (sec == j->write_sector) ? j->write_slot : j->slots_per_sector;
        for (std::uint32_t slot = 0U; slot < limitSlot; ++slot) {
            const std::uint32_t off = sec * j->flash.sector_size + slot * HAUS_JOURNAL_REC_BYTES;
            if (!j->flash.read(j->flash.ctx, off, raw.data(), raw.size())) return HAUS_STORE_ERR_IO;
            if (isBlank(raw)) break;
            haus_journal_event_t ev{};
            if (!unpack(raw, ev) || ev.seq <= cursor) continue;
            cursor = ev.seq;
            if (!fn(ctx, &ev)) {
                if (out_next_seq != nullptr) *out_next_seq = cursor;
                return HAUS_STORE_OK;
            }
            ++emitted;
            if (limit > 0U && emitted >= limit) {
                if (out_next_seq != nullptr) *out_next_seq = cursor;
                return HAUS_STORE_OK;
            }
        }
    }
    if (out_next_seq != nullptr) *out_next_seq = cursor;
    return HAUS_STORE_OK;
}

haus_store_err_t haus_journal_ack(haus_journal_t *j, uint64_t acked_seq) {
    if (j == nullptr || !j->mounted) return HAUS_STORE_ERR_ARG;
    if (acked_seq > j->stats.head_seq) return HAUS_STORE_ERR_ARG;
    if (acked_seq > j->stats.acked_seq) j->stats.acked_seq = acked_seq;
    return HAUS_STORE_OK;
}

} // extern "C"
