/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of the snapshot store (haus/storage/snapshot.h) over haus/storage/snapshot.hpp. */

#include "haus/storage/snapshot.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>

namespace {

namespace storage = haus::storage;
using storage::Bytes;

static_assert(sizeof(haus_snapshot_header_t) == storage::kHeaderBytes && offsetof(haus_snapshot_header_t, generation) == 8U &&
                  offsetof(haus_snapshot_header_t, payload_len) == 16U && offsetof(haus_snapshot_header_t, mac) == 20U &&
                  sizeof(haus_snapshot_trailer_t) == storage::kTrailerBytes,
              "the explicit flash encoding matches the struct the C code wrote");

/** Two slots in memory with one injectable failure (the n-th flash call fails) or a lying mode. */
struct MemFlash {
    std::array<std::array<std::uint8_t, storage::kSlotSize>, 2> slots{};
    int failAt = 0;
    int calls = 0;
    bool lie = false; // writes and erases report success and do nothing
    constexpr bool fails() { return ++calls == failAt; }
    constexpr bool read(std::uint8_t slot, std::uint32_t off, std::span<std::uint8_t> dst) {
        if (fails() || slot > 1U || off + dst.size() > storage::kSlotSize) return false;
        std::ranges::copy(std::span{slots[slot]}.subspan(off, dst.size()), dst.begin());
        return true;
    }
    constexpr bool write(std::uint8_t slot, std::uint32_t off, Bytes src) {
        if (fails() || slot > 1U || off + src.size() > storage::kSlotSize) return false;
        if (!lie) std::ranges::copy(src, slots[slot].begin() + off);
        return true;
    }
    constexpr bool erase(std::uint8_t slot) {
        if (fails() || slot > 1U) return false;
        if (!lie) slots[slot].fill(0xffU);
        return true;
    }
};
static_assert(storage::Flash<MemFlash> && storage::Flash<storage::Ops>);

constexpr std::array<std::uint8_t, 32> kKey = [] {
    std::array<std::uint8_t, 32> k{};
    for (std::size_t i = 0; i < k.size(); ++i) k[i] = static_cast<std::uint8_t>(0xa0U + i);
    return k;
}();

template <std::size_t N> constexpr std::array<std::uint8_t, N> payload(std::uint8_t seed) {
    std::array<std::uint8_t, N> p{};
    for (std::size_t i = 0; i < N; ++i) p[i] = static_cast<std::uint8_t>(seed + i * 3U);
    return p;
}

static_assert([] {
    std::array<std::uint8_t, 32> key{};
    storage::devDefaultStateKey(key);
    return key[0] == 0x9dU && key[1] == 0x63U && key[30] == 0xacU && key[31] == 0xa9U;
}(), "the development key is SHA-256 of its public label");

static_assert([] {
    MemFlash flash{};
    flash.slots[0].fill(0xffU);
    flash.slots[1].fill(0xffU);
    haus_snapshot_store_t s{};
    if (storage::initKeyed(s, flash, 1U, 3U, 0U, 8U, HAUS_DOMAIN_PROD, kKey) != HAUS_STORE_OK || s.mounted) return false;
    const auto a = payload<40>(1U);
    const auto b = payload<70>(9U);
    if (storage::commit(s, flash, 10U, 2U, a) != HAUS_STORE_OK || s.active_slot != 0U || s.active_generation != 1U)
        return false;
    if (storage::commit(s, flash, 20U, 3U, b) != HAUS_STORE_OK || s.active_slot != 1U || s.active_generation != 2U)
        return false;
    haus_snapshot_store_t again{};
    storage::initKeyed(again, flash, 1U, 3U, 0U, 8U, HAUS_DOMAIN_PROD, kKey);
    std::array<std::uint8_t, 80> out{};
    std::uint16_t schema = 0U;
    std::uint32_t len = 0U;
    if (!again.mounted || again.active_slot != 1U ||
        storage::load(again, flash, &schema, out, len) != HAUS_STORE_OK || schema != 3U || len != 70U)
        return false;
    for (std::size_t i = 0; i < b.size(); ++i)
        if (out[i] != b[i]) return false;
    haus_snapshot_store_t dev{};
    storage::initKeyed(dev, flash, 1U, 3U, 0U, 8U, HAUS_DOMAIN_DEV, kKey);
    return !dev.mounted && flash.slots[0][52] == 0U && flash.slots[0][55] == 0U;
}(), "commits alternate slots, the newest authentic slot mounts, another domain mounts nothing");

static_assert([] {
    MemFlash flash{};
    haus_snapshot_store_t s{};
    storage::initKeyed(s, flash, 1U, 1U, 0U, 8U, HAUS_DOMAIN_DEV, kKey);
    const auto a = payload<30>(5U);
    storage::commit(s, flash, 0U, 1U, a);
    flash.calls = 0;
    flash.failAt = 4; // erase, header, payload, then the trailer write fails: a torn commit
    if (storage::commit(s, flash, 1U, 1U, payload<30>(7U)) != HAUS_STORE_ERR_IO || s.active_slot != 0U) return false;
    flash.failAt = 0;
    haus_snapshot_store_t again{};
    storage::initKeyed(again, flash, 1U, 1U, 0U, 8U, HAUS_DOMAIN_DEV, kKey);
    return again.mounted && again.active_slot == 0U && again.active_generation == 1U;
}(), "a commit torn before its trailer never mounts; the previous snapshot stays");

static_assert([] {
    MemFlash flash{};
    haus_snapshot_store_t s{};
    storage::initKeyed(s, flash, 1U, 1U, 0U, 8U, HAUS_DOMAIN_DEV, kKey);
    storage::commit(s, flash, 0U, 1U, payload<300>(3U));
    std::array<std::uint8_t, 300> out{};
    std::uint32_t len = 0U;
    flash.calls = 0;
    flash.failAt = 4; // header, trailer, first chunk, then the second chunk read fails
    if (storage::load(s, flash, nullptr, out, len) != HAUS_STORE_ERR_CORRUPT) return false;
    for (const std::uint8_t b : out)
        if (b != 0U) return false;
    flash.failAt = 0;
    flash.slots[0][storage::kHeaderBytes + 299U] ^= 1U;
    out.fill(0x77U);
    if (storage::load(s, flash, nullptr, out, len) != HAUS_STORE_ERR_CORRUPT) return false;
    for (const std::uint8_t b : out)
        if (b != 0U) return false;
    return true;
}(), "no unauthenticated payload byte is left in the caller's buffer, on a read error or a bad tag");

static_assert([] {
    MemFlash flash{};
    haus_snapshot_store_t s{};
    storage::initKeyed(s, flash, 1U, 1U, 1000U, 2U, HAUS_DOMAIN_DEV, kKey);
    const auto a = payload<4>(1U);
    if (storage::commit(s, flash, 5000U, 1U, a) != HAUS_STORE_OK) return false;
    if (storage::commit(s, flash, 5999U, 1U, a) != HAUS_STORE_ERR_WEAR_LIMIT) return false;
    if (storage::commit(s, flash, 4000U, 1U, a) != HAUS_STORE_ERR_WEAR_LIMIT) return false;
    if (storage::commit(s, flash, 6000U, 1U, a) != HAUS_STORE_OK) return false;
    if (storage::commit(s, flash, 9000U, 1U, a) != HAUS_STORE_ERR_WEAR_LIMIT) return false; // two per hour
    return storage::commit(s, flash, 5000U + HAUS_WEAR_WINDOW_MS, 1U, a) == HAUS_STORE_OK &&
           storage::commit(s, flash, 5000U, 2U, a) == HAUS_STORE_ERR_SCHEMA;
}(), "wear limits: minimum interval, a clock going back, commits per hour");

static_assert([] {
    MemFlash flash{};
    haus_snapshot_store_t s{};
    storage::initKeyed(s, flash, 1U, 2U, 0U, 8U, HAUS_DOMAIN_DEV, kKey);
    const auto a = payload<50>(2U);
    storage::commit(s, flash, 0U, 2U, a);
    std::array<std::uint8_t, storage::kBackupHeader + 50U> backup{};
    std::size_t total = 0U;
    if (storage::exportBackup(s, flash, std::span{backup}.first(93U), total) != HAUS_STORE_ERR_SPACE ||
        storage::exportBackup(s, flash, backup, total) != HAUS_STORE_OK || total != backup.size())
        return false;
    MemFlash other{};
    haus_snapshot_store_t t{};
    storage::initKeyed(t, other, 1U, 2U, 0U, 8U, HAUS_DOMAIN_DEV, kKey);
    auto tampered = backup;
    tampered[60] ^= 1U;
    if (storage::importBackup(t, other, 0U, tampered) != HAUS_STORE_ERR_AUTH || t.mounted) return false;
    if (storage::importBackup(t, other, 0U, std::span{backup}.first(90U)) != HAUS_STORE_ERR_CORRUPT) return false;
    if (storage::importBackup(t, other, 0U, backup) != HAUS_STORE_OK || t.active_schema != 2U) return false;
    std::array<std::uint8_t, 50> out{};
    std::uint32_t len = 0U;
    return storage::load(t, other, nullptr, out, len) == HAUS_STORE_OK && out == a;
}(), "backups export and import with the same key; a changed byte or length is refused");

static_assert([] {
    MemFlash flash{};
    haus_snapshot_store_t s{};
    storage::initKeyed(s, flash, 1U, 1U, 0U, 8U, HAUS_DOMAIN_DEV, kKey);
    storage::commit(s, flash, 0U, 1U, payload<20>(1U));
    storage::commit(s, flash, 1U, 1U, payload<20>(2U));
    flash.lie = true; // the erase and the writes to slot 0 vanish; its generation-1 snapshot stays
    if (storage::commit(s, flash, 2U, 1U, payload<20>(3U)) != HAUS_STORE_ERR_CORRUPT) return false;
    return s.active_slot == 1U && s.active_generation == 2U && s.flash_writes == 9U;
}(), "a commit whose writes did not land is refused, even when an older authentic snapshot reads back");

static_assert([] {
    MemFlash flash{};
    haus_snapshot_store_t s{};
    storage::initKeyed(s, flash, 1U, 1U, 0U, 8U, HAUS_DOMAIN_DEV, kKey);
    // An authentic slot (the key's own tag) of generation 0, as a wrapped counter would write.
    haus_snapshot_header_t h{HAUS_SNAPSHOT_MAGIC, 1U, storage::kFlagAuth, 0U, 0U, {}};
    storage::computeMac(s, h, {}, h.mac);
    const auto header = storage::detail::encode(h);
    std::ranges::copy(header, flash.slots[0].begin());
    std::array<std::uint8_t, 8> trailer{};
    haus::wire::put32(trailer, 0U, HAUS_SNAPSHOT_COMMIT);
    std::ranges::copy(trailer, flash.slots[0].begin() + storage::kHeaderBytes);
    haus_snapshot_store_t again{};
    storage::initKeyed(again, flash, 1U, 1U, 0U, 8U, HAUS_DOMAIN_DEV, kKey);
    if (again.mounted) return false;
    // A committed slot whose trailer magic is broken is uncommitted, whatever its tag says.
    storage::commit(s, flash, 0U, 1U, payload<10>(4U));
    flash.slots[0][storage::kHeaderBytes + 10U] ^= 1U;
    storage::initKeyed(again, flash, 1U, 1U, 0U, 8U, HAUS_DOMAIN_DEV, kKey);
    return !again.mounted;
}(), "authentic slots with generation 0 or a broken commit trailer never mount");

// C ABI.

Bytes view(const std::uint8_t *data, std::size_t len) { return data != nullptr ? Bytes{data, len} : Bytes{}; }

bool usable(const haus_flash_ops_t &ops) { return ops.read != nullptr && ops.write != nullptr && ops.erase != nullptr; }

} // namespace

extern "C" {

haus_nvs_posture_t haus_nvs_posture(void) { return storage::nvsPosture(); }

bool haus_key_nonzero(const std::uint8_t key[HAUS_TRUST_KEY_BYTES]) {
    return key != nullptr && storage::keyNonzero(storage::Key{key, HAUS_TRUST_KEY_BYTES});
}

void haus_dev_default_state_key(std::uint8_t out[HAUS_TRUST_KEY_BYTES]) {
    if (out != nullptr) storage::devDefaultStateKey(storage::KeyOut{out, HAUS_TRUST_KEY_BYTES});
}

void haus_snapshot_mac_meta(haus_hmac_sha256_ctx_t *ctx, haus_trust_domain_t domain, const haus_snapshot_header_t *hdr) {
    if (ctx != nullptr && hdr != nullptr) storage::macMeta(*ctx, domain, *hdr);
}

void haus_snapshot_compute_mac(const haus_snapshot_store_t *store, const haus_snapshot_header_t *hdr,
                               const std::uint8_t *payload, std::uint8_t out[HAUS_SHA256_BYTES]) {
    if (store == nullptr || hdr == nullptr || out == nullptr) return;
    storage::computeMac(*store, *hdr, view(payload, hdr->payload_len), haus::crypto::DigestOut{out, HAUS_SHA256_BYTES});
}

bool haus_snapshot_verify_slot(const haus_snapshot_store_t *store, std::uint8_t slot, haus_snapshot_header_t *hdr,
                               std::uint8_t *payload_buf, std::size_t payload_cap) {
    if (store == nullptr || hdr == nullptr || store->flash.read == nullptr) return false;
    storage::Ops flash{store->flash};
    std::optional<std::span<std::uint8_t>> payload;
    if (payload_buf != nullptr) payload = std::span<std::uint8_t>{payload_buf, payload_cap};
    return storage::verifySlot(*store, flash, slot, *hdr, payload);
}

haus_store_err_t haus_snapshot_init_keyed(haus_snapshot_store_t *store, haus_flash_ops_t flash, std::uint16_t min_schema,
                                          std::uint16_t max_schema, std::uint64_t min_commit_interval_ms,
                                          std::uint32_t max_commits_per_hour, haus_trust_domain_t domain,
                                          const std::uint8_t mac_key[HAUS_TRUST_KEY_BYTES]) {
    if (store == nullptr || !usable(flash) || mac_key == nullptr) return HAUS_STORE_ERR_ARG;
    storage::Ops ops{flash};
    const haus_store_err_t err = storage::initKeyed(*store, ops, min_schema, max_schema, min_commit_interval_ms,
                                                    max_commits_per_hour, domain,
                                                    storage::Key{mac_key, HAUS_TRUST_KEY_BYTES});
    if (err == HAUS_STORE_OK) store->flash = flash;
    return err;
}

haus_store_err_t haus_snapshot_init(haus_snapshot_store_t *store, haus_flash_ops_t flash, std::uint16_t min_schema,
                                    std::uint16_t max_schema, std::uint64_t min_commit_interval_ms,
                                    std::uint32_t max_commits_per_hour) {
    std::array<std::uint8_t, HAUS_TRUST_KEY_BYTES> key{};
    storage::devDefaultStateKey(key);
    const haus_store_err_t err = haus_snapshot_init_keyed(store, flash, min_schema, max_schema, min_commit_interval_ms,
                                                          max_commits_per_hour, HAUS_DOMAIN_DEV, key.data());
    haus::crypto::zeroize(key);
    return err;
}

bool haus_snapshot_wear_allows(const haus_snapshot_store_t *store, std::uint64_t mono_ms) {
    return store != nullptr && storage::wearAllows(*store, mono_ms);
}

haus_store_err_t haus_snapshot_commit(haus_snapshot_store_t *store, std::uint64_t mono_ms, std::uint16_t schema_version,
                                      const std::uint8_t *payload, std::uint32_t payload_len) {
    if (store == nullptr || (payload == nullptr && payload_len > 0U) || payload_len > HAUS_SNAPSHOT_MAX_PAYLOAD ||
        !usable(store->flash))
        return HAUS_STORE_ERR_ARG;
    storage::Ops flash{store->flash};
    return storage::commit(*store, flash, mono_ms, schema_version, view(payload, payload_len));
}

haus_store_err_t haus_snapshot_load(const haus_snapshot_store_t *store, std::uint16_t *out_schema, std::uint8_t *out_buf,
                                    std::size_t out_cap, std::uint32_t *out_len) {
    if (store == nullptr || out_buf == nullptr || out_len == nullptr) return HAUS_STORE_ERR_ARG;
    if (store->mounted && store->flash.read == nullptr) return HAUS_STORE_ERR_ARG;
    storage::Ops flash{store->flash};
    return storage::load(*store, flash, out_schema, std::span<std::uint8_t>{out_buf, out_cap}, *out_len);
}

haus_store_err_t haus_snapshot_export(const haus_snapshot_store_t *store, std::uint8_t *out_buf, std::size_t out_cap,
                                      std::size_t *out_total) {
    if (store == nullptr || out_buf == nullptr || out_total == nullptr) return HAUS_STORE_ERR_ARG;
    if (store->mounted && store->flash.read == nullptr) return HAUS_STORE_ERR_ARG;
    storage::Ops flash{store->flash};
    return storage::exportBackup(*store, flash, std::span<std::uint8_t>{out_buf, out_cap}, *out_total);
}

haus_store_err_t haus_snapshot_import(haus_snapshot_store_t *store, std::uint64_t mono_ms, const std::uint8_t *backup,
                                      std::size_t backup_len) {
    if (store == nullptr || backup == nullptr || backup_len < HAUS_BACKUP_HEADER_BYTES) return HAUS_STORE_ERR_CORRUPT;
    if (!usable(store->flash)) return HAUS_STORE_ERR_ARG;
    storage::Ops flash{store->flash};
    return storage::importBackup(*store, flash, mono_ms, Bytes{backup, backup_len});
}

} // extern "C"
