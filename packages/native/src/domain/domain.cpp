/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Embedded domain store C ABI implementation (haus/storage/domain.h).
 * All reads verify HMAC-SHA256 before returning data; encrypted records use a fresh 128-bit
 * CSPRNG salt + HKDF-SHA256 per-record ChaCha20-Poly1305 (key, nonce) pair and zeroize on any
 * failure. Backups are fully AEAD-encrypted and validated before atomic replacement restore.
 */

#include "haus/storage/backup.hpp"
#include "haus/storage/compaction.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <span>
#include <string_view>

namespace {

using namespace haus::storage::domain;

static_assert([] {
    Header h{};
    h.seq = 42U;
    h.kind = HAUS_REC_DEVICE;
    h.keyLen = 5U;
    h.wireLen = 12U;
    std::array<std::uint8_t, HAUS_DOMAIN_HEADER_BYTES> buf{};
    packHeader(h, buf);
    Header out{};
    return unpackHeader(buf, out) && out.seq == 42U && out.kind == HAUS_REC_DEVICE && out.keyLen == 5U &&
           out.wireLen == 12U;
}());

bool flashReady(const haus_block_flash_ops_t &f) {
    return f.read != nullptr && f.write != nullptr && f.erase_sector != nullptr && f.sector_size >= 256U &&
           (f.sector_size % 4U) == 0U && f.sector_count >= 3U && f.sector_count <= UINT32_MAX / f.sector_size;
}

bool sectorBlank(const haus_domain_store_t &s, std::uint32_t sector) {
    std::array<std::uint8_t, 32> probe{};
    if (!s.flash.read(s.flash.ctx, sector * s.flash.sector_size, probe.data(), probe.size())) return false;
    for (const std::uint8_t b : probe)
        if (b != 0xffU) return false;
    return true;
}

int keyMatchesAt(const haus_domain_store_t &s, const haus_domain_index_entry_t &e, std::string_view key) {
    std::array<std::uint8_t, HAUS_DOMAIN_HEADER_BYTES> rawHdr{};
    Header hdr{};
    if (!s.flash.read(s.flash.ctx, e.flash_offset, rawHdr.data(), rawHdr.size()) || !unpackHeader(rawHdr, hdr))
        return -1;
    if (hdr.keyLen != key.size()) return 0;
    std::array<char, HAUS_DOMAIN_MAX_KEY> kbuf{};
    if (!s.flash.read(s.flash.ctx, e.flash_offset + HAUS_DOMAIN_HEADER_BYTES,
                      reinterpret_cast<std::uint8_t *>(kbuf.data()), hdr.keyLen)) return -1;
    return std::string_view(kbuf.data(), hdr.keyLen) == key;
}

int findIndex(const haus_domain_store_t &s, std::uint8_t kind, std::string_view key) {
    const std::uint32_t h = fnv1a(kind, key);
    for (std::uint32_t i = 0U; i < s.index_count; ++i)
        if (s.index[i].kind == kind && s.index[i].key_hash == h) {
            const auto match = keyMatchesAt(s, s.index[i], key);
            if (match < 0) return -2; // read failure is never a missing identity or tombstone
            if (match) return static_cast<int>(i);
        }
    return -1;
}

void recountStats(haus_domain_store_t &s) {
    std::uint32_t live = 0U, tomb = 0U;
    for (std::uint32_t i = 0U; i < s.index_count; ++i)
        ((s.index[i].flags & kFlagTombstone) != 0U ? tomb : live)++;
    s.stats.live_entries = live;
    s.stats.tombstones = tomb;
}

bool upsertIndex(haus_domain_store_t &s, std::uint8_t kind, std::string_view key, std::uint8_t flags,
                 std::uint16_t plainLen, std::uint32_t offset, std::uint64_t seq, int pos) {
    if (pos == -2) return false;
    if (pos >= 0) {
        if (seq < s.index[pos].seq) return true;
        s.index[pos] = {kind, flags, plainLen, s.index[pos].key_hash, offset, seq};
        recountStats(s);
        return true;
    }
    if (s.index_count >= HAUS_DOMAIN_INDEX_CAP) return false;
    s.index[s.index_count++] = {kind, flags, plainLen, fnv1a(kind, key), offset, seq};
    recountStats(s);
    return true;
}

void sectorCounts(const haus_domain_store_t &s, std::uint32_t sector, std::uint32_t &live, std::uint32_t &tombs) {
    live = 0U;
    tombs = 0U;
    const std::uint32_t start = sector * s.flash.sector_size, end = start + s.flash.sector_size;
    for (std::uint32_t i = 0U; i < s.index_count; ++i) {
        if (s.index[i].flash_offset < start || s.index[i].flash_offset >= end) continue;
        if ((s.index[i].flags & kFlagTombstone) != 0U) ++tombs;
        else ++live;
    }
}

bool sectorReferenced(const haus_domain_store_t &s, std::uint32_t sector) {
    std::uint32_t live = 0U, tombs = 0U;
    sectorCounts(s, sector, live, tombs);
    return (live + tombs) > 0U;
}

haus_store_err_t writeRawRecord(haus_domain_store_t &s, std::uint8_t kind, std::string_view key,
                                const std::uint8_t *val, std::size_t valLen, bool tombstone, bool encrypt,
                                std::uint64_t seq, std::uint32_t &outOffset) {
    const bool doEnc = !tombstone && encrypt;
    const std::size_t wireLen = tombstone ? 0U : (doEnc ? valLen + HAUS_DOMAIN_AEAD_OVERHEAD : valLen);
    const std::size_t total = recordWireSize(key.size(), wireLen);
    if (total > s.flash.sector_size) return HAUS_STORE_ERR_ARG;

    if (s.write_offset + total > s.flash.sector_size) {
        const std::uint32_t nextSec = (s.write_sector + 1U) % s.flash.sector_count;
        const std::uint32_t spareSec = (nextSec + 1U) % s.flash.sector_count;
        // Keep one spare sector unreferenced so compaction can always evacuate a live sector.
        if (sectorReferenced(s, nextSec) || sectorReferenced(s, spareSec)) return HAUS_STORE_ERR_SPACE;
        if (!sectorBlank(s, nextSec)) {
            if (!s.flash.erase_sector(s.flash.ctx, nextSec)) return HAUS_STORE_ERR_IO;
            ++s.stats.flash_erases;
        }
        s.write_sector = nextSec;
        s.write_offset = 0U;
    }

    Header hdr{HAUS_DOMAIN_MAGIC,
               HAUS_DOMAIN_SCHEMA_VERSION,
               static_cast<std::uint16_t>((tombstone ? kFlagTombstone : 0U) | (doEnc ? kFlagEncrypted : 0U) |
                                          (s.domain == HAUS_DOMAIN_PROD ? kFlagProd : 0U)),
               seq,
               kind,
               static_cast<std::uint8_t>(key.size()),
               static_cast<std::uint16_t>(wireLen),
               0U};
    std::array<std::uint8_t, HAUS_DOMAIN_HEADER_BYTES> rawHdr{};
    packHeader(hdr, rawHdr);

    RecordScratch wireBuf(wireLen);
    if (!wireBuf) return HAUS_STORE_ERR_IO;
    if (doEnc) {
        if (!haus_platform_entropy(wireBuf.data(), HAUS_DOMAIN_SALT_BYTES)) return HAUS_STORE_ERR_IO;
        std::array<std::uint8_t, HAUS_DOMAIN_HEADER_BYTES + HAUS_DOMAIN_MAX_KEY> aad{};
        std::memcpy(aad.data(), rawHdr.data(), rawHdr.size());
        std::memcpy(aad.data() + rawHdr.size(), key.data(), key.size());
        std::array<std::uint8_t, 32> recKey{};
        std::array<std::uint8_t, 12> recNonce{};
        deriveRecordCipher(s.enc_key, s.domain, kind, seq, wireBuf.data(), recKey.data(), recNonce.data());
        const bool encOk = haus_hap_aead_encrypt(recKey.data(), recNonce.data(), aad.data(),
                                                 rawHdr.size() + key.size(), val, valLen,
                                                 wireBuf.data() + HAUS_DOMAIN_SALT_BYTES,
                                                 wireBuf.data() + HAUS_DOMAIN_SALT_BYTES + valLen);
        haus::crypto::zeroize(recKey);
        haus::crypto::zeroize(recNonce);
        if (!encOk) return HAUS_STORE_ERR_IO;
    } else if (!tombstone && valLen > 0U) {
        std::memcpy(wireBuf.data(), val, valLen);
    }

    std::array<std::uint8_t, HAUS_DOMAIN_TRAILER_BYTES> trailer{};
    computeMac(s.auth_key, s.domain, rawHdr,
               std::span<const std::uint8_t>(reinterpret_cast<const std::uint8_t *>(key.data()), key.size()),
               std::span<const std::uint8_t>(wireBuf.data(), wireLen),
               std::span<std::uint8_t, HAUS_SHA256_BYTES>(trailer.data(), HAUS_SHA256_BYTES));
    haus::wire::put32(trailer, 32U, HAUS_DOMAIN_COMMIT);

    const std::uint32_t base = s.write_sector * s.flash.sector_size + s.write_offset;
    const std::uint32_t kOff = base + HAUS_DOMAIN_HEADER_BYTES;
    const std::uint32_t vOff = kOff + static_cast<std::uint32_t>(key.size());
    const std::uint32_t tOff = vOff + static_cast<std::uint32_t>(wireLen);
    const bool ok = s.flash.write(s.flash.ctx, base, rawHdr.data(), rawHdr.size()) &&
                    s.flash.write(s.flash.ctx, kOff, reinterpret_cast<const std::uint8_t *>(key.data()), key.size()) &&
                    (wireLen == 0U || s.flash.write(s.flash.ctx, vOff, wireBuf.data(), wireLen)) &&
                    s.flash.write(s.flash.ctx, tOff, trailer.data(), 32U) &&
                    s.flash.write(s.flash.ctx, tOff + 32U, trailer.data() + 32U, 4U);
    if (!ok) {
        // A failed SPI program may have cleared some bits. Never retry on top of that record.
        s.write_offset = s.flash.sector_size;
        return HAUS_STORE_ERR_IO;
    }

    s.write_offset += static_cast<std::uint32_t>(total);
    s.stats.flash_writes += 4U + (wireLen > 0U ? 1U : 0U);
    s.stats.logical_bytes += key.size() + valLen;
    s.stats.raw_bytes += total;
    outOffset = base;
    return HAUS_STORE_OK;
}

haus_store_err_t evacuateSector(haus_domain_store_t &s, std::uint32_t victim, const Tombstones &keep) {
    const auto size = s.flash.sector_size;
    for (std::uint32_t i = 0U; i < s.index_count; ++i) {
        auto &e = s.index[i];
        if (e.flash_offset / size != victim) continue;
        const bool tomb = (e.flags & kFlagTombstone) != 0U;
        if (tomb && !keep.test(i)) continue;
        ScratchBuf plain(tomb ? 1U : (e.val_len ? e.val_len : 1U));
        if (!plain) return HAUS_STORE_ERR_IO;
        Header hdr{};
        char key[HAUS_DOMAIN_MAX_KEY + 1U] = {};
        std::size_t plen = 0U;
        if (readAndVerify(s, e.flash_offset, hdr, key, tomb ? nullptr : plain.data(), tomb ? 0U : plain.size(), &plen,
                          nullptr) == 0U)
            return HAUS_STORE_ERR_CORRUPT;
        std::uint32_t newOff = 0U;
        const auto werr = writeRawRecord(s, hdr.kind, std::string_view(key, hdr.keyLen), tomb ? nullptr : plain.data(),
                                         plen, tomb, (hdr.flags & kFlagEncrypted) != 0U, e.seq, newOff);
        haus::crypto::zeroize(std::span<std::uint8_t>(plain.data(), plain.size()));
        if (werr != HAUS_STORE_OK) return werr;
        e.flash_offset = newOff;
    }
    if (!s.flash.erase_sector(s.flash.ctx, victim)) return HAUS_STORE_ERR_IO;
    // Drop a tombstone only after erase succeeds and only if no older record could survive.
    for (std::uint32_t i = 0U; i < s.index_count;) {
        if (s.index[i].flash_offset / size != victim) { ++i; continue; }
        if (s.index[i].seq > s.floor_seq) s.floor_seq = s.index[i].seq;
        s.index[i] = s.index[--s.index_count];
    }
    if (victim == s.write_sector) s.write_offset = 0U;
    ++s.stats.flash_erases;
    ++s.stats.compactions;
    recountStats(s);
    return HAUS_STORE_OK;
}

haus_store_err_t reclaimTombstones(haus_domain_store_t &s) {
    for (std::uint32_t pass = 0U;
         pass < s.flash.sector_count && s.index_count >= HAUS_DOMAIN_INDEX_CAP && s.stats.tombstones > 0U; ++pass) {
        const haus_store_err_t err = haus_domain_compact(&s);
        if (err != HAUS_STORE_OK) return err;
    }
    return s.index_count < HAUS_DOMAIN_INDEX_CAP ? HAUS_STORE_OK : HAUS_STORE_ERR_SPACE;
}

haus_store_err_t appendWithCompact(haus_domain_store_t &s, std::uint8_t kind, std::string_view kv,
                                   const std::uint8_t *val, std::size_t valLen, bool tomb, bool enc,
                                   std::uint64_t *outSeq) {
    std::uint32_t off = 0U;
    int pos = findIndex(s, kind, kv);
    if (pos == -2) return HAUS_STORE_ERR_IO;
    std::uint64_t seq = s.next_seq;
    haus_store_err_t err = writeRawRecord(s, kind, kv, val, valLen, tomb, enc, seq, off);
    if (err == HAUS_STORE_ERR_SPACE) {
        err = haus_domain_compact(&s);
        if (err != HAUS_STORE_OK) return err;
        pos = findIndex(s, kind, kv);
        if (pos == -2) return HAUS_STORE_ERR_IO;
        seq = s.next_seq;
        err = writeRawRecord(s, kind, kv, val, valLen, tomb, enc, seq, off);
    }
    if (err != HAUS_STORE_OK) return err;
    s.next_seq = seq + 1ULL;
    const std::uint8_t flags = static_cast<std::uint8_t>((tomb ? kFlagTombstone : 0U) |
                                                         (!tomb && enc ? kFlagEncrypted : 0U) |
                                                         (s.domain == HAUS_DOMAIN_PROD ? kFlagProd : 0U));
    if (!upsertIndex(s, kind, kv, flags, tomb ? 0U : static_cast<std::uint16_t>(valLen), off, seq, pos))
        return HAUS_STORE_ERR_SPACE;
    if (outSeq != nullptr) *outSeq = seq;
    return HAUS_STORE_OK;
}

} // namespace

extern "C" {

haus_store_err_t haus_domain_mount(haus_domain_store_t *store, haus_block_flash_ops_t flash,
                                   haus_trust_domain_t domain,
                                   const uint8_t master_key[HAUS_TRUST_KEY_BYTES]) {
    if (store == nullptr || master_key == nullptr || !flashReady(flash) || !haus_key_nonzero(master_key))
        return HAUS_STORE_ERR_ARG;
    std::memset(store, 0, sizeof *store);
    store->flash = flash;
    store->domain = domain;
    store->schema_version = HAUS_DOMAIN_SCHEMA_VERSION;
    deriveKeys(domain, master_key, store->auth_key, store->enc_key);

    std::uint64_t maxSeq = 0U;
    std::uint64_t maxSeenSeq = 0U;
    std::uint32_t tailSec = 0U, tailOff = 0U;
    bool foundAny = false, tailDirty = false;
    const auto mountFail = [&](haus_store_err_t err) {
        haus::crypto::zeroize(std::span<std::uint8_t>(store->auth_key, sizeof store->auth_key));
        haus::crypto::zeroize(std::span<std::uint8_t>(store->enc_key, sizeof store->enc_key));
        return err;
    };
    for (std::uint32_t sec = 0U; sec < flash.sector_count; ++sec) {
        bool secDirty = false;
        for (std::uint32_t off = 0U; off + HAUS_DOMAIN_HEADER_BYTES <= flash.sector_size;) {
            Header hdr{};
            char key[HAUS_DOMAIN_MAX_KEY + 1U] = {};
            std::size_t plen = 0U;
            bool erased = false;
            std::uint64_t tornSeq = 0U;
            const std::uint32_t absOff = sec * flash.sector_size + off;
            bool ioFailure = false;
            bool schemaMismatch = false;
            const std::size_t used = readAndVerify(*store, absOff, hdr, key, nullptr, 0U, &plen, &erased, &tornSeq,
                                                   &ioFailure, &schemaMismatch);
            if (ioFailure) return mountFail(HAUS_STORE_ERR_IO);
            if (schemaMismatch) return mountFail(HAUS_STORE_ERR_SCHEMA);
            if (tornSeq > maxSeenSeq) maxSeenSeq = tornSeq;
            if (erased) break;
            if (used == 0U) {
                ++store->stats.corrupt_skipped;
                secDirty = true;
                off += 4U;
                continue;
            }
            const std::string_view storedKey(key, hdr.keyLen);
            const int idx = findIndex(*store, hdr.kind, storedKey);
            if (idx == -2) return mountFail(HAUS_STORE_ERR_IO);
            if (!upsertIndex(*store, hdr.kind, storedKey,
                             static_cast<std::uint8_t>(hdr.flags & 0xffU), static_cast<std::uint16_t>(plen), absOff,
                             hdr.seq, idx)) return mountFail(HAUS_STORE_ERR_SPACE);
            if (hdr.seq > maxSeenSeq) maxSeenSeq = hdr.seq;
            if (!foundAny || hdr.seq >= maxSeq) {
                foundAny = true;
                maxSeq = hdr.seq;
                tailSec = sec;
                tailOff = off + static_cast<std::uint32_t>(used);
                tailDirty = secDirty;
            }
            off += static_cast<std::uint32_t>(used);
        }
        if (foundAny && sec == tailSec && secDirty) tailDirty = true;
    }
    store->next_seq = maxSeenSeq + 1ULL;
    // A previous boot may have physically retired tombstones. A pre-boot cursor cannot
    // distinguish a compacted deletion from a missing record and must take a fresh snapshot.
    store->floor_seq = maxSeenSeq;
    store->write_sector = foundAny ? tailSec : 0U;
    // Never append over torn/dirty NOR-flash bytes left by a power cut: force next write to a clean sector.
    store->write_offset = foundAny ? (tailDirty ? flash.sector_size : tailOff) : 0U;
    store->head_sector = foundAny ? (tailSec + 1U) % flash.sector_count : 0U;
    store->mounted = true;
    recountStats(*store);
    return HAUS_STORE_OK;
}

haus_store_err_t haus_domain_put(haus_domain_store_t *store, haus_record_kind_t kind, const char *key,
                                 const uint8_t *val, size_t val_len, bool encrypt, uint64_t *out_seq) {
    if (store == nullptr || !store->mounted || kind == HAUS_REC_NONE || key == nullptr ||
        (val == nullptr && val_len > 0U) || val_len > HAUS_DOMAIN_MAX_VAL)
        return HAUS_STORE_ERR_ARG;
    const std::string_view kv(key, strnlen(key, HAUS_DOMAIN_MAX_KEY + 1U));
    if (!validKey(kv)) return HAUS_STORE_ERR_ARG;
    const int idx = findIndex(*store, static_cast<std::uint8_t>(kind), kv);
    if (idx == -2) return HAUS_STORE_ERR_IO;
    if (idx < 0 && store->index_count >= HAUS_DOMAIN_INDEX_CAP) {
        if (store->stats.tombstones == 0U || reclaimTombstones(*store) != HAUS_STORE_OK) return HAUS_STORE_ERR_SPACE;
    }
    return appendWithCompact(*store, static_cast<std::uint8_t>(kind), kv, val, val_len, false, encrypt, out_seq);
}

haus_store_err_t haus_domain_delete(haus_domain_store_t *store, haus_record_kind_t kind, const char *key,
                                    uint64_t *out_seq) {
    if (store == nullptr || !store->mounted || kind == HAUS_REC_NONE || key == nullptr) return HAUS_STORE_ERR_ARG;
    const std::string_view kv(key, strnlen(key, HAUS_DOMAIN_MAX_KEY + 1U));
    if (!validKey(kv)) return HAUS_STORE_ERR_ARG;
    const int idx = findIndex(*store, static_cast<std::uint8_t>(kind), kv);
    if (idx == -2) return HAUS_STORE_ERR_IO;
    if (idx < 0 || (store->index[idx].flags & kFlagTombstone) != 0U) return HAUS_STORE_ERR_NOT_FOUND;
    return appendWithCompact(*store, static_cast<std::uint8_t>(kind), kv, nullptr, 0U, true, false, out_seq);
}

haus_store_err_t haus_domain_get(const haus_domain_store_t *store, haus_record_kind_t kind, const char *key,
                                 uint8_t *out_val, size_t out_cap, size_t *out_len, uint64_t *out_seq) {
    if (store == nullptr || !store->mounted || kind == HAUS_REC_NONE || key == nullptr) return HAUS_STORE_ERR_ARG;
    const std::string_view kv(key, strnlen(key, HAUS_DOMAIN_MAX_KEY + 1U));
    if (!validKey(kv)) return HAUS_STORE_ERR_ARG;
    const int idx = findIndex(*store, static_cast<std::uint8_t>(kind), kv);
    if (idx == -2) return HAUS_STORE_ERR_IO;
    if (idx < 0 || (store->index[idx].flags & kFlagTombstone) != 0U) return HAUS_STORE_ERR_NOT_FOUND;
    Header hdr{};
    std::size_t plen = 0U;
    if (readAndVerify(*store, store->index[idx].flash_offset, hdr, nullptr, out_val, out_cap, &plen, nullptr) == 0U)
        return HAUS_STORE_ERR_CORRUPT;
    if (out_len != nullptr) *out_len = plen;
    if (out_seq != nullptr) *out_seq = hdr.seq;
    return HAUS_STORE_OK;
}

haus_store_err_t haus_domain_scan(const haus_domain_store_t *store, haus_record_kind_t kind,
                                  haus_domain_scan_fn fn, void *ctx) {
    if (store == nullptr || !store->mounted || fn == nullptr) return HAUS_STORE_ERR_ARG;
    ScratchBuf plain(HAUS_DOMAIN_MAX_VAL);
    if (!plain) return HAUS_STORE_ERR_IO;
    char key[HAUS_DOMAIN_MAX_KEY + 1U] = {};
    for (std::uint32_t i = 0U; i < store->index_count; ++i) {
        const auto &e = store->index[i];
        if ((e.flags & kFlagTombstone) != 0U || (kind != HAUS_REC_NONE && e.kind != static_cast<std::uint8_t>(kind)))
            continue;
        Header hdr{};
        std::size_t plen = 0U;
        if (readAndVerify(*store, e.flash_offset, hdr, key, plain.data(), plain.size(), &plen, nullptr) == 0U)
            return HAUS_STORE_ERR_CORRUPT;
        const bool cont = fn(ctx, static_cast<haus_record_kind_t>(e.kind), key, e.seq, false, plain.data(), plen);
        haus::crypto::zeroize(std::span<std::uint8_t>(plain.data(), plain.size()));
        if (!cont) break;
    }
    return HAUS_STORE_OK;
}

haus_store_err_t haus_domain_changes(const haus_domain_store_t *store, uint64_t since_seq,
                                     haus_domain_scan_fn fn, void *ctx) {
    if (store == nullptr || !store->mounted || fn == nullptr) return HAUS_STORE_ERR_ARG;
    if (since_seq < store->floor_seq) return HAUS_STORE_ERR_SCHEMA;
    ScratchBuf plain(HAUS_DOMAIN_MAX_VAL);
    if (!plain) return HAUS_STORE_ERR_IO;
    char key[HAUS_DOMAIN_MAX_KEY + 1U] = {};
    for (std::uint32_t i = 0U; i < store->index_count; ++i) {
        const auto &e = store->index[i];
        if (e.seq <= since_seq) continue;
        const bool tomb = (e.flags & kFlagTombstone) != 0U;
        Header hdr{};
        std::size_t plen = 0U;
        if (readAndVerify(*store, e.flash_offset, hdr, key, tomb ? nullptr : plain.data(),
                          tomb ? 0U : plain.size(), &plen, nullptr) == 0U)
            return HAUS_STORE_ERR_CORRUPT;
        const bool cont = fn(ctx, static_cast<haus_record_kind_t>(e.kind), key, e.seq, tomb,
                             tomb ? nullptr : plain.data(), tomb ? 0U : plen);
        haus::crypto::zeroize(std::span<std::uint8_t>(plain.data(), plain.size()));
        if (!cont) break;
    }
    return HAUS_STORE_OK;
}

haus_store_err_t haus_domain_compact(haus_domain_store_t *store) {
    if (store == nullptr || !store->mounted) return HAUS_STORE_ERR_ARG;
    std::uint32_t bestTombSec = store->flash.sector_count, bestTombs = 0U;
    std::uint32_t oldestRef = store->flash.sector_count;
    for (std::uint32_t step = 1U; step <= store->flash.sector_count; ++step) {
        const std::uint32_t sec = (store->write_sector + step) % store->flash.sector_count;
        std::uint32_t live = 0U, tombs = 0U;
        sectorCounts(*store, sec, live, tombs);
        if ((live + tombs) > 0U && oldestRef == store->flash.sector_count) oldestRef = sec;
        if (tombs > bestTombs) {
            bestTombs = tombs;
            bestTombSec = sec;
        }
    }
    if (oldestRef == store->flash.sector_count) return HAUS_STORE_OK;
    std::uint32_t victim = bestTombs > 0U ? bestTombSec : oldestRef;
    Tombstones keep = bestTombs ? retainedTombstones(*store, victim) : Tombstones{};
    if (bestTombs > 0U && keep.count() == bestTombs && oldestRef != victim) {
        victim = oldestRef;
        keep = retainedTombstones(*store, victim);
    }
    std::uint32_t live = 0U, tombs = 0U;
    sectorCounts(*store, victim, live, tombs);
    if (live == 0U && keep.none()) return evacuateSector(*store, victim, keep);
    for (std::uint32_t step = 1U; step < store->flash.sector_count; ++step) {
        const std::uint32_t cand = (store->write_sector + step) % store->flash.sector_count;
        if (cand == victim || sectorReferenced(*store, cand)) continue;
        if (!sectorBlank(*store, cand)) {
            if (!store->flash.erase_sector(store->flash.ctx, cand)) return HAUS_STORE_ERR_IO;
            ++store->stats.flash_erases;
        }
        store->write_sector = cand;
        store->write_offset = 0U;
        return evacuateSector(*store, victim, keep);
    }
    return HAUS_STORE_ERR_SPACE;
}

haus_store_err_t haus_domain_backup(const haus_domain_store_t *store, uint8_t *out_buf, size_t out_cap,
                                    size_t *out_total) {
    if (store == nullptr) return HAUS_STORE_ERR_ARG;
    return exportBackup(*store, out_buf, out_cap, out_total);
}

haus_store_err_t haus_domain_restore(haus_domain_store_t *store, const uint8_t *backup, size_t backup_len) {
    if (store == nullptr) return HAUS_STORE_ERR_ARG;
    return restoreBackup(*store, backup, backup_len, reclaimTombstones);
}

} // extern "C"
