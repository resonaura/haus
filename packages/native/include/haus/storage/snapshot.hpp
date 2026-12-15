/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Authenticated snapshot store of the native core: two alternating flash slots, an HMAC-SHA256
 * over the domain, the metadata and the payload, a commit trailer written last, wear limits and
 * authenticated backups. Generic over the flash (the Flash concept); the C ABI adapts the
 * callbacks of haus_flash_ops_t (haus/storage/snapshot.h). Constexpr, heap-free.
 *
 * One difference from the retired C11 code: when a flash read fails while a payload is being
 * copied out, the bytes already copied are zeroized, as they were after a tag mismatch. Before,
 * unauthenticated bytes stayed in the caller's buffer.
 */

#pragma once

#include "haus/crypto/secure.hpp"
#include "haus/crypto/sha256.hpp"
#include "haus/storage/snapshot.h"
#include "haus/wire/le.hpp"

#include <algorithm>
#include <array>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <iterator>
#include <optional>
#include <span>

namespace haus::storage {

using crypto::Bytes;
using Key = std::span<const std::uint8_t, HAUS_TRUST_KEY_BYTES>;
using KeyOut = std::span<std::uint8_t, HAUS_TRUST_KEY_BYTES>;

inline constexpr std::uint32_t kHeaderBytes = 56U;
inline constexpr std::uint32_t kTrailerBytes = 8U;
inline constexpr std::uint32_t kMaxPayload = HAUS_SNAPSHOT_MAX_PAYLOAD;
inline constexpr std::uint32_t kSlotSize = HAUS_SNAPSHOT_SLOT_SIZE;
inline constexpr std::size_t kChunk = HAUS_SNAPSHOT_CHUNK_BYTES;
inline constexpr std::uint32_t kRing = HAUS_WEAR_RING_MAX;
inline constexpr std::size_t kBackupHeader = HAUS_BACKUP_HEADER_BYTES;
inline constexpr std::uint16_t kFlagNvs = 1U;
inline constexpr std::uint16_t kFlagProd = 2U;
inline constexpr std::uint16_t kFlagAuth = 4U;

template <class F>
concept Flash = requires(F &f, std::uint8_t slot, std::uint32_t offset, std::span<std::uint8_t> dst, Bytes src) {
    { f.read(slot, offset, dst) } -> std::convertible_to<bool>;
    { f.write(slot, offset, src) } -> std::convertible_to<bool>;
    { f.erase(slot) } -> std::convertible_to<bool>;
};

/** The callbacks of haus_flash_ops_t as a Flash. */
struct Ops {
    const haus_flash_ops_t &ops;
    bool read(std::uint8_t slot, std::uint32_t offset, std::span<std::uint8_t> dst) const {
        return ops.read(ops.ctx, slot, offset, dst.data(), dst.size());
    }
    bool write(std::uint8_t slot, std::uint32_t offset, Bytes src) const {
        return ops.write(ops.ctx, slot, offset, src.data(), src.size());
    }
    bool erase(std::uint8_t slot) const { return ops.erase(ops.ctx, slot); }
};

constexpr haus_nvs_posture_t nvsPosture() { return {HAUS_NVS_ENCRYPTION != 0, HAUS_NVS_ENCRYPTION == 0}; }

constexpr bool keyNonzero(Key key) { return crypto::nonzero(key); }

namespace detail {

template <std::size_t N> consteval std::array<std::uint8_t, N - 1U> text(const char (&s)[N]) {
    std::array<std::uint8_t, N - 1U> out{};
    for (std::size_t i = 0; i + 1U < N; ++i) out[i] = static_cast<std::uint8_t>(s[i]);
    return out;
}

inline constexpr auto kDevLabel = text("haus.dev.state.mac.key.v1.not-for-prod");
// The C code hashed these tags with their terminating NUL; the formats keep it.
inline constexpr std::array<std::uint8_t, 14> kStateTag = {'h', 'a', 'u', 's', '.', 's', 't',
                                                           'a', 't', 'e', '.', 'v', '2', 0};
inline constexpr std::array<std::uint8_t, 15> kBackupTag = {'h', 'a', 'u', 's', '.', 'b', 'a', 'c',
                                                            'k', 'u', 'p', '.', 'v', '2', 0};

constexpr std::array<std::uint8_t, kHeaderBytes> encode(const haus_snapshot_header_t &h) {
    std::array<std::uint8_t, kHeaderBytes> out{};
    wire::put32(out, 0U, h.magic);
    wire::put16(out, 4U, h.schema_version);
    wire::put16(out, 6U, h.flags);
    wire::put64(out, 8U, h.generation);
    wire::put32(out, 16U, h.payload_len);
    std::ranges::copy(h.mac, out.begin() + 20);
    return out;
}

constexpr void decode(Bytes in, haus_snapshot_header_t &h) {
    h.magic = wire::get32(in, 0U);
    h.schema_version = wire::get16(in, 4U);
    h.flags = wire::get16(in, 6U);
    h.generation = wire::get64(in, 8U);
    h.payload_len = wire::get32(in, 16U);
    std::ranges::copy(in.subspan(20U, HAUS_SHA256_BYTES), std::begin(h.mac));
}

constexpr void mount(haus_snapshot_store_t &store, std::uint8_t slot, const haus_snapshot_header_t &h) {
    store.mounted = true;
    store.active_slot = slot;
    store.active_schema = h.schema_version;
    store.active_generation = h.generation;
    store.active_len = h.payload_len;
    std::ranges::copy(h.mac, std::begin(store.active_mac));
}

constexpr void backupMac(const haus_snapshot_store_t &store, Bytes header, Bytes data, crypto::DigestOut out) {
    haus_hmac_sha256_ctx_t ctx{};
    crypto::init(ctx, Key{store.mac_key});
    crypto::update(ctx, kBackupTag);
    crypto::update(ctx, header);
    crypto::update(ctx, data);
    crypto::finish(ctx, out);
}

} // namespace detail

constexpr void devDefaultStateKey(KeyOut out) { crypto::sha256(detail::kDevLabel, out); }

// Tags.

constexpr void macMeta(haus_hmac_sha256_ctx_t &ctx, haus_trust_domain_t domain, const haus_snapshot_header_t &h) {
    std::array<std::uint8_t, 20> meta{};
    wire::put32(meta, 0U, h.magic);
    wire::put16(meta, 4U, h.schema_version);
    wire::put16(meta, 6U, h.flags);
    wire::put64(meta, 8U, h.generation);
    wire::put32(meta, 16U, h.payload_len);
    const std::uint8_t dom = static_cast<std::uint8_t>(domain);
    crypto::update(ctx, detail::kStateTag);
    crypto::update(ctx, Bytes{&dom, 1U});
    crypto::update(ctx, meta);
}

/** Tag of a header and its payload (payload_len bytes, or none when `payload` is empty). */
constexpr void computeMac(const haus_snapshot_store_t &store, const haus_snapshot_header_t &h, Bytes payload,
                          crypto::DigestOut out) {
    haus_hmac_sha256_ctx_t ctx{};
    crypto::init(ctx, Key{store.mac_key});
    macMeta(ctx, store.domain, h);
    crypto::update(ctx, payload);
    crypto::finish(ctx, out);
}

// Slots.

/** Reads and authenticates one slot, streaming the payload; copies it out when `payload` is set. */
template <Flash F>
constexpr bool verifySlot(const haus_snapshot_store_t &store, F &flash, std::uint8_t slot, haus_snapshot_header_t &h,
                          std::optional<std::span<std::uint8_t>> payload) {
    if (slot > 1U) return false;
    std::array<std::uint8_t, kHeaderBytes> raw{};
    if (!flash.read(slot, 0U, raw)) return false;
    detail::decode(raw, h);
    if (h.magic != HAUS_SNAPSHOT_MAGIC || (h.flags & kFlagAuth) == 0U) return false;
    if (((h.flags & kFlagProd) != 0U) != (store.domain == HAUS_DOMAIN_PROD)) return false;
    if (h.schema_version < store.min_schema || h.schema_version > store.max_schema) return false;
    if (h.generation == 0U || h.payload_len > kMaxPayload) return false;
    if (payload && h.payload_len > payload->size()) return false;
    const std::uint32_t trailerAt = kHeaderBytes + h.payload_len;
    if (trailerAt + kTrailerBytes > kSlotSize) return false;
    std::array<std::uint8_t, kTrailerBytes> trailer{};
    if (!flash.read(slot, trailerAt, trailer)) return false;
    if (wire::get32(trailer, 0U) != HAUS_SNAPSHOT_COMMIT ||
        wire::get32(trailer, 4U) != static_cast<std::uint32_t>(h.generation))
        return false;

    haus_hmac_sha256_ctx_t ctx{};
    crypto::init(ctx, Key{store.mac_key});
    macMeta(ctx, store.domain, h);
    std::array<std::uint8_t, kChunk> chunk{};
    std::uint32_t pos = 0U;
    bool ok = true;
    while (ok && pos < h.payload_len) {
        const std::size_t take = std::min<std::size_t>(h.payload_len - pos, kChunk);
        const std::span<std::uint8_t> piece = std::span{chunk}.first(take);
        if (!flash.read(slot, kHeaderBytes + pos, piece)) {
            ok = false;
            break;
        }
        crypto::update(ctx, piece);
        if (payload) std::ranges::copy(piece, payload->begin() + pos);
        pos += static_cast<std::uint32_t>(take);
    }
    if (ok) {
        crypto::Digest expected{};
        crypto::finish(ctx, expected);
        ok = crypto::equal(expected, h.mac);
        crypto::zeroize(expected);
    } else {
        crypto::zeroize(ctx);
    }
    crypto::zeroize(chunk);
    if (!ok && payload) crypto::zeroize(payload->first(pos));
    return ok;
}

/**
 * Sets up a store over `flash` and mounts the newest authentic slot, if any. The ops field of the
 * struct is left to the C ABI; C++ callers pass the flash to every call.
 */
template <Flash F>
constexpr haus_store_err_t initKeyed(haus_snapshot_store_t &store, F &flash, std::uint16_t minSchema,
                                     std::uint16_t maxSchema, std::uint64_t minCommitIntervalMs,
                                     std::uint32_t maxCommitsPerHour, haus_trust_domain_t domain, Key key) {
    if (minSchema == 0U || maxSchema < minSchema) return HAUS_STORE_ERR_ARG;
    if (domain != HAUS_DOMAIN_DEV && domain != HAUS_DOMAIN_PROD) return HAUS_STORE_ERR_ARG;
    if (!keyNonzero(key)) return HAUS_STORE_ERR_AUTH;
    if (maxCommitsPerHour == 0U || maxCommitsPerHour > kRing) return HAUS_STORE_ERR_ARG;
    crypto::clear(store);
    store.domain = domain;
    std::ranges::copy(key, std::begin(store.mac_key));
    store.min_schema = minSchema;
    store.max_schema = maxSchema;
    store.min_commit_interval_ms = minCommitIntervalMs;
    store.max_commits_per_hour = maxCommitsPerHour;
    haus_snapshot_header_t h0{};
    haus_snapshot_header_t h1{};
    const bool ok0 = verifySlot(store, flash, 0U, h0, std::nullopt);
    const bool ok1 = verifySlot(store, flash, 1U, h1, std::nullopt);
    if (ok0 && (!ok1 || h0.generation >= h1.generation)) detail::mount(store, 0U, h0);
    else if (ok1) detail::mount(store, 1U, h1);
    return HAUS_STORE_OK;
}

constexpr bool wearAllows(const haus_snapshot_store_t &store, std::uint64_t mono) {
    if (store.has_committed_since_boot) {
        if (mono < store.last_commit_mono_ms) return false;
        if (mono - store.last_commit_mono_ms < store.min_commit_interval_ms) return false;
    }
    std::uint32_t recent = 0U;
    for (std::uint32_t i = 0; i < store.commit_ring_count && i < kRing; ++i) {
        const std::uint64_t t = store.commit_times_ms[i];
        if (mono >= t && mono - t < HAUS_WEAR_WINDOW_MS) ++recent;
    }
    return recent < store.max_commits_per_hour;
}

/** Writes the payload to the inactive slot and switches to it once it reads back authentic. */
template <Flash F>
constexpr haus_store_err_t commit(haus_snapshot_store_t &store, F &flash, std::uint64_t mono, std::uint16_t schema,
                                  Bytes payload) {
    if (payload.size() > kMaxPayload) return HAUS_STORE_ERR_ARG;
    if (schema < store.min_schema || schema > store.max_schema) return HAUS_STORE_ERR_SCHEMA;
    if (!wearAllows(store, mono)) return HAUS_STORE_ERR_WEAR_LIMIT;
    const std::uint8_t next = store.mounted ? static_cast<std::uint8_t>(1U - store.active_slot) : std::uint8_t{0};
    const std::uint64_t generation = store.active_generation + 1U;
    const std::uint32_t len = static_cast<std::uint32_t>(payload.size());

    haus_snapshot_header_t h{};
    h.magic = HAUS_SNAPSHOT_MAGIC;
    h.schema_version = schema;
    h.flags = static_cast<std::uint16_t>((nvsPosture().nvs_encryption_compiled ? kFlagNvs : 0U) |
                                         (store.domain == HAUS_DOMAIN_PROD ? kFlagProd : 0U) | kFlagAuth);
    h.generation = generation;
    h.payload_len = len;
    computeMac(store, h, payload, h.mac);

    if (!flash.erase(next)) return HAUS_STORE_ERR_IO;
    ++store.flash_erases;
    if (!flash.write(next, 0U, detail::encode(h))) return HAUS_STORE_ERR_IO;
    ++store.flash_writes;
    if (len > 0U) {
        if (!flash.write(next, kHeaderBytes, payload)) return HAUS_STORE_ERR_IO;
        ++store.flash_writes;
    }
    std::array<std::uint8_t, kTrailerBytes> trailer{};
    wire::put32(trailer, 0U, HAUS_SNAPSHOT_COMMIT);
    wire::put32(trailer, 4U, static_cast<std::uint32_t>(generation));
    if (!flash.write(next, kHeaderBytes + len, trailer)) return HAUS_STORE_ERR_IO;
    ++store.flash_writes;
    store.logical_bytes_written += len;
    store.raw_bytes_written += std::uint64_t{kHeaderBytes} + len + kTrailerBytes;

    haus_snapshot_header_t check{};
    if (!verifySlot(store, flash, next, check, std::nullopt) || check.generation != generation)
        return HAUS_STORE_ERR_CORRUPT;
    detail::mount(store, next, h);
    store.last_commit_mono_ms = mono;
    store.has_committed_since_boot = true;
    store.commit_times_ms[store.commit_ring_head % kRing] = mono;
    store.commit_ring_head = (store.commit_ring_head + 1U) % kRing;
    if (store.commit_ring_count < kRing) ++store.commit_ring_count;
    return HAUS_STORE_OK;
}

template <Flash F>
constexpr haus_store_err_t load(const haus_snapshot_store_t &store, F &flash, std::uint16_t *schema,
                                std::span<std::uint8_t> out, std::uint32_t &len) {
    if (!store.mounted) return HAUS_STORE_ERR_NOT_FOUND;
    haus_snapshot_header_t h{};
    if (!verifySlot(store, flash, store.active_slot, h, out)) return HAUS_STORE_ERR_CORRUPT;
    if (schema != nullptr) *schema = h.schema_version;
    len = h.payload_len;
    return HAUS_STORE_OK;
}

// Backups.

template <Flash F>
constexpr haus_store_err_t exportBackup(const haus_snapshot_store_t &store, F &flash, std::span<std::uint8_t> out,
                                        std::size_t &total) {
    if (!store.mounted) return HAUS_STORE_ERR_NOT_FOUND;
    if (out.size() < kBackupHeader + store.active_len) return HAUS_STORE_ERR_SPACE;
    std::uint16_t schema = 0U;
    std::uint32_t len = 0U;
    const haus_store_err_t err = load(store, flash, &schema, out.subspan(kBackupHeader), len);
    if (err != HAUS_STORE_OK) return err;
    wire::put32(out, 0U, HAUS_BACKUP_MAGIC);
    wire::put16(out, 4U, schema);
    out[6] = static_cast<std::uint8_t>(store.domain);
    out[7] = 1U; // authenticated envelope version
    wire::put32(out, 8U, len);
    crypto::Digest mac{};
    detail::backupMac(store, out.first(12U), out.subspan(kBackupHeader, len), mac);
    std::ranges::copy(mac, out.begin() + 12);
    crypto::zeroize(mac);
    total = kBackupHeader + len;
    return HAUS_STORE_OK;
}

template <Flash F>
constexpr haus_store_err_t importBackup(haus_snapshot_store_t &store, F &flash, std::uint64_t mono, Bytes backup) {
    if (backup.size() < kBackupHeader || wire::get32(backup, 0U) != HAUS_BACKUP_MAGIC) return HAUS_STORE_ERR_CORRUPT;
    if (backup[6] != static_cast<std::uint8_t>(store.domain) || backup[7] != 1U) return HAUS_STORE_ERR_AUTH;
    const std::uint16_t schema = wire::get16(backup, 4U);
    if (schema < store.min_schema || schema > store.max_schema) return HAUS_STORE_ERR_SCHEMA;
    const std::uint32_t len = wire::get32(backup, 8U);
    if (len > kMaxPayload || backup.size() != kBackupHeader + len) return HAUS_STORE_ERR_CORRUPT;
    crypto::Digest expected{};
    detail::backupMac(store, backup.first(12U), backup.subspan(kBackupHeader, len), expected);
    const bool ok = crypto::equal(expected, backup.subspan(12U, HAUS_SHA256_BYTES));
    crypto::zeroize(expected);
    if (!ok) return HAUS_STORE_ERR_AUTH;
    return commit(store, flash, mono, schema, backup.subspan(kBackupHeader, len));
}

} // namespace haus::storage
