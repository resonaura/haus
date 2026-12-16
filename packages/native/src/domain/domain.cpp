/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Embedded domain store C ABI implementation (haus/storage/domain.h).
 * All reads verify HMAC-SHA256 before returning data; encrypted records are authenticated and
 * decrypted with ChaCha20-Poly1305 and zeroized on any failure.
 */

#include "haus/storage/domain.hpp"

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
           (f.sector_size % 4U) == 0U && f.sector_count >= 3U;
}

bool sectorBlank(const haus_domain_store_t &s, std::uint32_t sector) {
    std::array<std::uint8_t, 32> probe{};
    if (!s.flash.read(s.flash.ctx, sector * s.flash.sector_size, probe.data(), probe.size())) return false;
    for (const std::uint8_t b : probe)
        if (b != 0xffU) return false;
    return true;
}

bool keyMatchesAt(const haus_domain_store_t &s, const haus_domain_index_entry_t &e, std::string_view key) {
    std::array<std::uint8_t, HAUS_DOMAIN_HEADER_BYTES> rawHdr{};
    Header hdr{};
    if (!s.flash.read(s.flash.ctx, e.flash_offset, rawHdr.data(), rawHdr.size()) || !unpackHeader(rawHdr, hdr) ||
        hdr.keyLen != key.size())
        return false;
    std::array<char, HAUS_DOMAIN_MAX_KEY> kbuf{};
    return s.flash.read(s.flash.ctx, e.flash_offset + HAUS_DOMAIN_HEADER_BYTES,
                        reinterpret_cast<std::uint8_t *>(kbuf.data()), hdr.keyLen) &&
           std::string_view(kbuf.data(), hdr.keyLen) == key;
}

int findIndex(const haus_domain_store_t &s, std::uint8_t kind, std::string_view key) {
    const std::uint32_t h = fnv1a(kind, key);
    for (std::uint32_t i = 0U; i < s.index_count; ++i)
        if (s.index[i].kind == kind && s.index[i].key_hash == h && keyMatchesAt(s, s.index[i], key))
            return static_cast<int>(i);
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
                 std::uint16_t plainLen, std::uint32_t offset, std::uint64_t seq) {
    const int pos = findIndex(s, kind, key);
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

bool sectorReferenced(const haus_domain_store_t &s, std::uint32_t sector) {
    const std::uint32_t start = sector * s.flash.sector_size, end = start + s.flash.sector_size;
    for (std::uint32_t i = 0U; i < s.index_count; ++i)
        if (s.index[i].flash_offset >= start && s.index[i].flash_offset < end) return true;
    return false;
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
        if (sectorReferenced(s, nextSec)) return HAUS_STORE_ERR_SPACE;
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

    std::array<std::uint8_t, HAUS_DOMAIN_MAX_VAL + HAUS_DOMAIN_AEAD_OVERHEAD> wireBuf{};
    if (doEnc) {
        std::uint8_t nonce[12];
        recordNonce(seq, kind, s.domain, nonce);
        std::memcpy(wireBuf.data(), nonce, 12U);
        if (!haus_hap_aead_encrypt(s.enc_key, nonce, rawHdr.data(), rawHdr.size(), val, valLen, wireBuf.data() + 12U,
                                   wireBuf.data() + 12U + valLen)) {
            haus::crypto::zeroize(wireBuf);
            return HAUS_STORE_ERR_IO;
        }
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
    haus::crypto::zeroize(wireBuf);
    if (!ok) return HAUS_STORE_ERR_IO;

    s.write_offset += static_cast<std::uint32_t>(total);
    s.stats.flash_writes += 4U + (wireLen > 0U ? 1U : 0U);
    s.stats.logical_bytes += key.size() + valLen;
    s.stats.raw_bytes += total;
    outOffset = base;
    return HAUS_STORE_OK;
}

haus_store_err_t evacuateSector(haus_domain_store_t &s, std::uint32_t victim) {
    const std::uint32_t start = victim * s.flash.sector_size, end = start + s.flash.sector_size;
    std::array<std::uint8_t, HAUS_DOMAIN_MAX_VAL> plain{};
    char key[HAUS_DOMAIN_MAX_KEY + 1U] = {};
    for (std::uint32_t i = 0U; i < s.index_count; ++i) {
        auto &e = s.index[i];
        if (e.flash_offset < start || e.flash_offset >= end) continue;
        if ((e.flags & kFlagTombstone) != 0U) {
            if (e.seq > s.floor_seq) s.floor_seq = e.seq;
            s.index[i] = s.index[--s.index_count];
            --i;
            continue;
        }
        Header hdr{};
        std::size_t plen = 0U;
        if (readAndVerify(s, e.flash_offset, hdr, key, plain.data(), plain.size(), &plen, nullptr) == 0U) {
            haus::crypto::zeroize(plain);
            return HAUS_STORE_ERR_CORRUPT;
        }
        std::uint32_t newOff = 0U;
        const std::uint64_t newSeq = s.next_seq++;
        const haus_store_err_t werr = writeRawRecord(s, hdr.kind, std::string_view(key, hdr.keyLen), plain.data(),
                                                     plen, false, (hdr.flags & kFlagEncrypted) != 0U, newSeq, newOff);
        haus::crypto::zeroize(plain);
        if (werr != HAUS_STORE_OK) return werr;
        e.flash_offset = newOff;
        e.seq = newSeq;
    }
    if (!s.flash.erase_sector(s.flash.ctx, victim)) return HAUS_STORE_ERR_IO;
    ++s.stats.flash_erases;
    ++s.stats.compactions;
    recountStats(s);
    return HAUS_STORE_OK;
}

haus_store_err_t appendWithCompact(haus_domain_store_t &s, std::uint8_t kind, std::string_view kv,
                                   const std::uint8_t *val, std::size_t valLen, bool tomb, bool enc,
                                   std::uint64_t *outSeq) {
    std::uint32_t off = 0U;
    std::uint64_t seq = s.next_seq;
    haus_store_err_t err = writeRawRecord(s, kind, kv, val, valLen, tomb, enc, seq, off);
    if (err == HAUS_STORE_ERR_SPACE) {
        err = haus_domain_compact(&s);
        if (err != HAUS_STORE_OK) return err;
        seq = s.next_seq;
        err = writeRawRecord(s, kind, kv, val, valLen, tomb, enc, seq, off);
    }
    if (err != HAUS_STORE_OK) return err;
    s.next_seq = seq + 1ULL;
    const std::uint8_t flags = static_cast<std::uint8_t>((tomb ? kFlagTombstone : 0U) |
                                                         (!tomb && enc ? kFlagEncrypted : 0U) |
                                                         (s.domain == HAUS_DOMAIN_PROD ? kFlagProd : 0U));
    (void)upsertIndex(s, kind, kv, flags, tomb ? 0U : static_cast<std::uint16_t>(valLen), off, seq);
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
    std::uint32_t tailSec = 0U, tailOff = 0U;
    bool foundAny = false, tailDirty = false;
    for (std::uint32_t sec = 0U; sec < flash.sector_count; ++sec) {
        bool secDirty = false;
        for (std::uint32_t off = 0U; off + HAUS_DOMAIN_HEADER_BYTES <= flash.sector_size;) {
            Header hdr{};
            char key[HAUS_DOMAIN_MAX_KEY + 1U] = {};
            std::size_t plen = 0U;
            bool erased = false;
            const std::uint32_t absOff = sec * flash.sector_size + off;
            const std::size_t used = readAndVerify(*store, absOff, hdr, key, nullptr, 0U, &plen, &erased);
            if (erased) break;
            if (used == 0U) {
                ++store->stats.corrupt_skipped;
                secDirty = true;
                off += 4U;
                continue;
            }
            (void)upsertIndex(*store, hdr.kind, std::string_view(key, hdr.keyLen),
                              static_cast<std::uint8_t>(hdr.flags & 0xffU), static_cast<std::uint16_t>(plen), absOff,
                              hdr.seq);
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
    store->next_seq = maxSeq + 1ULL;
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
    if (findIndex(*store, static_cast<std::uint8_t>(kind), kv) < 0 && store->index_count >= HAUS_DOMAIN_INDEX_CAP)
        return HAUS_STORE_ERR_SPACE;
    return appendWithCompact(*store, static_cast<std::uint8_t>(kind), kv, val, val_len, false, encrypt, out_seq);
}

haus_store_err_t haus_domain_delete(haus_domain_store_t *store, haus_record_kind_t kind, const char *key,
                                    uint64_t *out_seq) {
    if (store == nullptr || !store->mounted || kind == HAUS_REC_NONE || key == nullptr) return HAUS_STORE_ERR_ARG;
    const std::string_view kv(key, strnlen(key, HAUS_DOMAIN_MAX_KEY + 1U));
    if (!validKey(kv)) return HAUS_STORE_ERR_ARG;
    const int idx = findIndex(*store, static_cast<std::uint8_t>(kind), kv);
    if (idx < 0 || (store->index[idx].flags & kFlagTombstone) != 0U) return HAUS_STORE_ERR_NOT_FOUND;
    return appendWithCompact(*store, static_cast<std::uint8_t>(kind), kv, nullptr, 0U, true, false, out_seq);
}

haus_store_err_t haus_domain_get(const haus_domain_store_t *store, haus_record_kind_t kind, const char *key,
                                 uint8_t *out_val, size_t out_cap, size_t *out_len, uint64_t *out_seq) {
    if (store == nullptr || !store->mounted || kind == HAUS_REC_NONE || key == nullptr) return HAUS_STORE_ERR_ARG;
    const std::string_view kv(key, strnlen(key, HAUS_DOMAIN_MAX_KEY + 1U));
    if (!validKey(kv)) return HAUS_STORE_ERR_ARG;
    const int idx = findIndex(*store, static_cast<std::uint8_t>(kind), kv);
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
    std::array<std::uint8_t, HAUS_DOMAIN_MAX_VAL> plain{};
    char key[HAUS_DOMAIN_MAX_KEY + 1U] = {};
    for (std::uint32_t i = 0U; i < store->index_count; ++i) {
        const auto &e = store->index[i];
        if ((e.flags & kFlagTombstone) != 0U || (kind != HAUS_REC_NONE && e.kind != static_cast<std::uint8_t>(kind)))
            continue;
        Header hdr{};
        std::size_t plen = 0U;
        if (readAndVerify(*store, e.flash_offset, hdr, key, plain.data(), plain.size(), &plen, nullptr) == 0U) {
            haus::crypto::zeroize(plain);
            return HAUS_STORE_ERR_CORRUPT;
        }
        const bool cont = fn(ctx, static_cast<haus_record_kind_t>(e.kind), key, e.seq, false, plain.data(), plen);
        haus::crypto::zeroize(plain);
        if (!cont) break;
    }
    return HAUS_STORE_OK;
}

haus_store_err_t haus_domain_changes(const haus_domain_store_t *store, uint64_t since_seq,
                                     haus_domain_scan_fn fn, void *ctx) {
    if (store == nullptr || !store->mounted || fn == nullptr) return HAUS_STORE_ERR_ARG;
    if (since_seq < store->floor_seq) return HAUS_STORE_ERR_SCHEMA;
    std::array<std::uint8_t, HAUS_DOMAIN_MAX_VAL> plain{};
    char key[HAUS_DOMAIN_MAX_KEY + 1U] = {};
    for (std::uint32_t i = 0U; i < store->index_count; ++i) {
        const auto &e = store->index[i];
        if (e.seq <= since_seq) continue;
        const bool tomb = (e.flags & kFlagTombstone) != 0U;
        Header hdr{};
        std::size_t plen = 0U;
        if (readAndVerify(*store, e.flash_offset, hdr, key, tomb ? nullptr : plain.data(),
                          tomb ? 0U : plain.size(), &plen, nullptr) == 0U) {
            haus::crypto::zeroize(plain);
            return HAUS_STORE_ERR_CORRUPT;
        }
        const bool cont = fn(ctx, static_cast<haus_record_kind_t>(e.kind), key, e.seq, tomb,
                             tomb ? nullptr : plain.data(), tomb ? 0U : plen);
        haus::crypto::zeroize(plain);
        if (!cont) break;
    }
    return HAUS_STORE_OK;
}

haus_store_err_t haus_domain_compact(haus_domain_store_t *store) {
    if (store == nullptr || !store->mounted) return HAUS_STORE_ERR_ARG;
    const std::uint32_t nextSec = (store->write_sector + 1U) % store->flash.sector_count;
    if (!sectorReferenced(*store, nextSec)) {
        if (!sectorBlank(*store, nextSec)) {
            if (!store->flash.erase_sector(store->flash.ctx, nextSec)) return HAUS_STORE_ERR_IO;
            ++store->stats.flash_erases;
        }
        return HAUS_STORE_OK;
    }
    for (std::uint32_t step = 1U; step < store->flash.sector_count; ++step) {
        const std::uint32_t cand = (store->write_sector + step) % store->flash.sector_count;
        if (!sectorReferenced(*store, cand)) {
            if (!sectorBlank(*store, cand)) {
                if (!store->flash.erase_sector(store->flash.ctx, cand)) return HAUS_STORE_ERR_IO;
                ++store->stats.flash_erases;
            }
            store->write_sector = cand;
            store->write_offset = 0U;
            return evacuateSector(*store, nextSec);
        }
    }
    return HAUS_STORE_ERR_SPACE;
}

haus_store_err_t haus_domain_backup(const haus_domain_store_t *store, uint8_t *out_buf, size_t out_cap,
                                    size_t *out_total) {
    constexpr std::size_t kHdr = 11U;
    if (store == nullptr || !store->mounted || out_buf == nullptr || out_total == nullptr) return HAUS_STORE_ERR_ARG;
    if (out_cap < kHdr + HAUS_SHA256_BYTES) return HAUS_STORE_ERR_SPACE;
    std::size_t pos = kHdr;
    std::uint32_t count = 0U;
    std::array<std::uint8_t, HAUS_DOMAIN_MAX_VAL> plain{};
    char key[HAUS_DOMAIN_MAX_KEY + 1U] = {};
    for (std::uint32_t i = 0U; i < store->index_count; ++i) {
        const auto &e = store->index[i];
        if ((e.flags & kFlagTombstone) != 0U) continue;
        Header hdr{};
        std::size_t plen = 0U;
        if (readAndVerify(*store, e.flash_offset, hdr, key, plain.data(), plain.size(), &plen, nullptr) == 0U) {
            haus::crypto::zeroize(plain);
            return HAUS_STORE_ERR_CORRUPT;
        }
        if (pos + 5U + hdr.keyLen + plen + HAUS_SHA256_BYTES > out_cap) {
            haus::crypto::zeroize(plain);
            return HAUS_STORE_ERR_SPACE;
        }
        out_buf[pos++] = e.kind;
        out_buf[pos++] = static_cast<std::uint8_t>((e.flags & kFlagEncrypted) != 0U ? 1U : 0U);
        out_buf[pos++] = hdr.keyLen;
        haus::wire::put16(std::span<std::uint8_t>(out_buf, out_cap), pos, static_cast<std::uint16_t>(plen));
        pos += 2U;
        std::memcpy(out_buf + pos, key, hdr.keyLen);
        pos += hdr.keyLen;
        if (plen > 0U) std::memcpy(out_buf + pos, plain.data(), plen);
        pos += plen;
        ++count;
        haus::crypto::zeroize(plain);
    }
    const std::span<std::uint8_t> out(out_buf, out_cap);
    haus::wire::put32(out, 0U, HAUS_DOMAIN_BACKUP_MAGIC);
    haus::wire::put16(out, 4U, HAUS_DOMAIN_SCHEMA_VERSION);
    out_buf[6] = static_cast<std::uint8_t>(store->domain);
    haus::wire::put32(out, 7U, count);
    backupMac(store->auth_key, std::span<const std::uint8_t>(out_buf, pos),
              std::span<std::uint8_t, HAUS_SHA256_BYTES>(out_buf + pos, HAUS_SHA256_BYTES));
    *out_total = pos + HAUS_SHA256_BYTES;
    return HAUS_STORE_OK;
}

haus_store_err_t haus_domain_restore(haus_domain_store_t *store, const uint8_t *backup, size_t backup_len) {
    constexpr std::size_t kHdr = 11U;
    if (store == nullptr || !store->mounted || backup == nullptr || backup_len < kHdr + HAUS_SHA256_BYTES)
        return HAUS_STORE_ERR_ARG;
    const std::size_t bodyEnd = backup_len - HAUS_SHA256_BYTES;
    const std::span<const std::uint8_t> in(backup, backup_len);
    std::array<std::uint8_t, HAUS_SHA256_BYTES> expected{};
    backupMac(store->auth_key, in.first(bodyEnd), expected);
    if (!haus::crypto::equal(expected, in.subspan(bodyEnd, HAUS_SHA256_BYTES))) return HAUS_STORE_ERR_AUTH;
    if (haus::wire::get32(in, 0U) != HAUS_DOMAIN_BACKUP_MAGIC ||
        haus::wire::get16(in, 4U) != HAUS_DOMAIN_SCHEMA_VERSION || backup[6] != static_cast<std::uint8_t>(store->domain))
        return HAUS_STORE_ERR_SCHEMA;
    const std::uint32_t count = haus::wire::get32(in, 7U);
    std::size_t pos = kHdr;
    for (std::uint32_t i = 0U; i < count; ++i) {
        if (pos + 5U > bodyEnd) return HAUS_STORE_ERR_CORRUPT;
        const std::uint8_t klen = backup[pos + 2U];
        const std::uint16_t vlen = haus::wire::get16(in, pos + 3U);
        if (klen == 0U || klen > HAUS_DOMAIN_MAX_KEY || vlen > HAUS_DOMAIN_MAX_VAL || pos + 5U + klen + vlen > bodyEnd)
            return HAUS_STORE_ERR_CORRUPT;
        pos += 5U + klen + vlen;
    }
    if (pos != bodyEnd) return HAUS_STORE_ERR_CORRUPT;
    pos = kHdr;
    for (std::uint32_t i = 0U; i < count; ++i) {
        const auto kind = static_cast<haus_record_kind_t>(backup[pos]);
        const bool enc = backup[pos + 1U] != 0U;
        const std::uint8_t klen = backup[pos + 2U];
        const std::uint16_t vlen = haus::wire::get16(in, pos + 3U);
        char key[HAUS_DOMAIN_MAX_KEY + 1U] = {};
        std::memcpy(key, backup + pos + 5U, klen);
        const haus_store_err_t err = haus_domain_put(store, kind, key, backup + pos + 5U + klen, vlen, enc, nullptr);
        if (err != HAUS_STORE_OK) return err;
        pos += 5U + klen + vlen;
    }
    return HAUS_STORE_OK;
}

} // extern "C"
