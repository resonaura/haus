/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Confidential AEAD backup and atomic replacement restore for the embedded domain store
 * (Wave 1 §5.3). No plaintext secrets or keys are exported; backups are authenticated and
 * fully schema/bounds-validated in RAM before any flash mutation occurs.
 */

#pragma once

#include "haus/storage/domain.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::storage::domain {

inline bool backupContains(std::span<const std::uint8_t> body, std::uint32_t count, std::uint8_t kind,
                           std::string_view key) {
    std::size_t pos = 0U;
    for (std::uint32_t i = 0U; i < count; ++i) {
        const std::uint8_t klen = body[pos + 2U];
        const std::uint16_t vlen = haus::wire::get16(body, pos + 3U);
        if (body[pos] == kind && klen == key.size() &&
            std::memcmp(body.data() + pos + 5U, key.data(), klen) == 0)
            return true;
        pos += 5U + klen + vlen;
    }
    return false;
}

inline haus_store_err_t exportBackup(const haus_domain_store_t &store, std::uint8_t *outBuf, std::size_t outCap,
                                     std::size_t *outTotal) {
    if (!store.mounted || outBuf == nullptr || outTotal == nullptr) return HAUS_STORE_ERR_ARG;
    if (outCap < kBackupOverhead) return HAUS_STORE_ERR_SPACE;
    std::size_t plainTotal = 0U;
    std::size_t maxPlain = 0U;
    std::uint32_t count = 0U;
    std::array<std::uint8_t, HAUS_DOMAIN_HEADER_BYTES> rawHdr{};
    for (std::uint32_t i = 0U; i < store.index_count; ++i) {
        const auto &e = store.index[i];
        if ((e.flags & kFlagTombstone) != 0U) continue;
        Header hdr{};
        if (!store.flash.read(store.flash.ctx, e.flash_offset, rawHdr.data(), rawHdr.size()) ||
            !unpackHeader(rawHdr, hdr))
            return HAUS_STORE_ERR_CORRUPT;
        plainTotal += 5U + hdr.keyLen + e.val_len;
        if (e.val_len > maxPlain) maxPlain = e.val_len;
        ++count;
    }
    if (kBackupOverhead + plainTotal > outCap) return HAUS_STORE_ERR_SPACE;

    ScratchBuf body(plainTotal > 0U ? plainTotal : 1U);
    RecordScratch plain(maxPlain);
    if (!body || !plain) return HAUS_STORE_ERR_IO;
    char key[HAUS_DOMAIN_MAX_KEY + 1U] = {};
    std::size_t pos = 0U;
    for (std::uint32_t i = 0U; i < store.index_count; ++i) {
        const auto &e = store.index[i];
        if ((e.flags & kFlagTombstone) != 0U) continue;
        Header hdr{};
        std::size_t plen = 0U;
        if (readAndVerify(store, e.flash_offset, hdr, key, plain.data(), plain.size(), &plen, nullptr) == 0U)
            return HAUS_STORE_ERR_CORRUPT;
        if (pos + 5U + hdr.keyLen + plen > plainTotal) return HAUS_STORE_ERR_CORRUPT;
        body.data()[pos++] = e.kind;
        body.data()[pos++] = static_cast<std::uint8_t>((e.flags & kFlagEncrypted) != 0U ? 1U : 0U);
        body.data()[pos++] = hdr.keyLen;
        haus::wire::put16(std::span<std::uint8_t>(body.data(), body.size()), pos, static_cast<std::uint16_t>(plen));
        pos += 2U;
        std::memcpy(body.data() + pos, key, hdr.keyLen);
        pos += hdr.keyLen;
        if (plen > 0U) std::memcpy(body.data() + pos, plain.data(), plen);
        pos += plen;
        haus::crypto::zeroize(std::span<std::uint8_t>(plain.data(), plain.size()));
    }
    const std::span<std::uint8_t> out(outBuf, outCap);
    haus::wire::put32(out, 0U, HAUS_DOMAIN_BACKUP_MAGIC);
    haus::wire::put16(out, 4U, HAUS_DOMAIN_SCHEMA_VERSION);
    outBuf[6] = static_cast<std::uint8_t>(store.domain);
    haus::wire::put32(out, 7U, count);
    if (!haus_platform_entropy(outBuf + kBackupHeaderBytes, HAUS_DOMAIN_SALT_BYTES)) return HAUS_STORE_ERR_IO;
    std::array<std::uint8_t, 32> bKey{};
    std::array<std::uint8_t, 12> bNonce{};
    deriveBackupCipher(store.enc_key, store.domain, outBuf + kBackupHeaderBytes, bKey.data(), bNonce.data());
    constexpr std::size_t kAadLen = kBackupHeaderBytes + HAUS_DOMAIN_SALT_BYTES;
    const bool ok = haus_hap_aead_encrypt(bKey.data(), bNonce.data(), outBuf, kAadLen, body.data(), pos,
                                          outBuf + kAadLen, outBuf + kAadLen + pos);
    haus::crypto::zeroize(bKey);
    haus::crypto::zeroize(bNonce);
    if (!ok) return HAUS_STORE_ERR_IO;
    *outTotal = kBackupOverhead + pos;
    return HAUS_STORE_OK;
}

template <typename ReclaimFn>
inline haus_store_err_t restoreBackup(haus_domain_store_t &store, const std::uint8_t *backup, std::size_t backupLen,
                                      ReclaimFn reclaimTombs) {
    if (!store.mounted || backup == nullptr || backupLen < kBackupOverhead) return HAUS_STORE_ERR_ARG;
    constexpr std::size_t kAadLen = kBackupHeaderBytes + HAUS_DOMAIN_SALT_BYTES;
    const std::size_t plainLen = backupLen - kBackupOverhead;
    ScratchBuf body(plainLen > 0U ? plainLen : 1U);
    if (!body) return HAUS_STORE_ERR_IO;
    std::array<std::uint8_t, 32> bKey{};
    std::array<std::uint8_t, 12> bNonce{};
    deriveBackupCipher(store.enc_key, store.domain, backup + kBackupHeaderBytes, bKey.data(), bNonce.data());
    const bool authOk = haus_hap_aead_decrypt(bKey.data(), bNonce.data(), backup, kAadLen, backup + kAadLen, plainLen,
                                              backup + kAadLen + plainLen, body.data());
    haus::crypto::zeroize(bKey);
    haus::crypto::zeroize(bNonce);
    if (!authOk) return HAUS_STORE_ERR_AUTH;

    const std::span<const std::uint8_t> hdrIn(backup, kBackupHeaderBytes);
    if (haus::wire::get32(hdrIn, 0U) != HAUS_DOMAIN_BACKUP_MAGIC ||
        haus::wire::get16(hdrIn, 4U) != HAUS_DOMAIN_SCHEMA_VERSION ||
        backup[6] != static_cast<std::uint8_t>(store.domain))
        return HAUS_STORE_ERR_SCHEMA;
    const std::uint32_t count = haus::wire::get32(hdrIn, 7U);
    if (count > HAUS_DOMAIN_INDEX_CAP) return HAUS_STORE_ERR_SPACE;

    const std::span<const std::uint8_t> bspan(body.data(), plainLen);
    std::size_t pos = 0U, estWire = 0U;
    for (std::uint32_t i = 0U; i < count; ++i) {
        if (pos + 5U > plainLen) return HAUS_STORE_ERR_CORRUPT;
        const std::uint8_t kind = body.data()[pos];
        const std::uint8_t encFlag = body.data()[pos + 1U];
        const std::uint8_t klen = body.data()[pos + 2U];
        const std::uint16_t vlen = haus::wire::get16(bspan, pos + 3U);
        if (kind == HAUS_REC_NONE || kind > HAUS_REC_OTA_STATE || encFlag > 1U || klen == 0U ||
            klen > HAUS_DOMAIN_MAX_KEY || vlen > HAUS_DOMAIN_MAX_VAL || pos + 5U + klen + vlen > plainLen)
            return HAUS_STORE_ERR_CORRUPT;
        const std::string_view kv(reinterpret_cast<const char *>(body.data() + pos + 5U), klen);
        if (!validKey(kv)) return HAUS_STORE_ERR_CORRUPT;
        estWire += recordWireSize(klen, encFlag != 0U ? vlen + HAUS_DOMAIN_AEAD_OVERHEAD : vlen);
        pos += 5U + klen + vlen;
    }
    if (pos != plainLen) return HAUS_STORE_ERR_CORRUPT;
    if (estWire > static_cast<std::size_t>(store.flash.sector_count - 1U) * store.flash.sector_size)
        return HAUS_STORE_ERR_SPACE;

    const std::uint64_t restoreStartSeq = store.next_seq;
    if (store.stats.live_entries + count > HAUS_DOMAIN_INDEX_CAP) {
        for (;;) {
            std::uint8_t k = 0U;
            char skey[HAUS_DOMAIN_MAX_KEY + 1U] = {};
            bool drop = false;
            for (std::uint32_t i = 0U; i < store.index_count; ++i) {
                const auto &e = store.index[i];
                if ((e.flags & kFlagTombstone) != 0U) continue;
                Header h{};
                if (readAndVerify(store, e.flash_offset, h, skey, nullptr, 0U, nullptr, nullptr) == 0U)
                    return HAUS_STORE_ERR_CORRUPT;
                if (!backupContains(bspan, count, e.kind, std::string_view(skey, h.keyLen))) {
                    k = e.kind;
                    drop = true;
                    break;
                }
            }
            if (!drop) break;
            const haus_store_err_t derr = haus_domain_delete(&store, static_cast<haus_record_kind_t>(k), skey, nullptr);
            if (derr != HAUS_STORE_OK) return derr;
        }
        (void)reclaimTombs(store);
    }
    pos = 0U;
    for (std::uint32_t i = 0U; i < count; ++i) {
        const auto kind = static_cast<haus_record_kind_t>(body.data()[pos]);
        const bool enc = body.data()[pos + 1U] != 0U;
        const std::uint8_t klen = body.data()[pos + 2U];
        const std::uint16_t vlen = haus::wire::get16(bspan, pos + 3U);
        char key[HAUS_DOMAIN_MAX_KEY + 1U] = {};
        std::memcpy(key, body.data() + pos + 5U, klen);
        const haus_store_err_t err =
            haus_domain_put(&store, kind, key, body.data() + pos + 5U + klen, vlen, enc, nullptr);
        if (err != HAUS_STORE_OK) return err;
        pos += 5U + klen + vlen;
    }
    // Atomically retire any pre-restore live keys absent from the restored snapshot.
    for (;;) {
        std::uint8_t staleKind = 0U;
        char staleKey[HAUS_DOMAIN_MAX_KEY + 1U] = {};
        bool foundStale = false;
        for (std::uint32_t i = 0U; i < store.index_count; ++i) {
            const auto &e = store.index[i];
            if ((e.flags & kFlagTombstone) != 0U || e.seq >= restoreStartSeq) continue;
            Header h{};
            if (readAndVerify(store, e.flash_offset, h, staleKey, nullptr, 0U, nullptr, nullptr) == 0U)
                return HAUS_STORE_ERR_CORRUPT;
            staleKind = e.kind;
            foundStale = true;
            break;
        }
        if (!foundStale) break;
        const haus_store_err_t derr =
            haus_domain_delete(&store, static_cast<haus_record_kind_t>(staleKind), staleKey, nullptr);
        if (derr != HAUS_STORE_OK) return derr;
    }
    return HAUS_STORE_OK;
}

} // namespace haus::storage::domain
