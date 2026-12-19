/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include "haus/storage/domain.hpp"
#include <bitset>

namespace haus::storage::domain {

using Tombstones = std::bitset<HAUS_DOMAIN_INDEX_CAP>;

/** Keep masks for any deleted key whose older live record may survive a completed or interrupted erase.
 * A read, format or authentication fault makes the pass conservative. Never infer absence
 * from the live index, which contains only the newest record for each key.
 */
inline Tombstones retainedTombstones(const haus_domain_store_t &s, std::uint32_t victim) {
    Tombstones candidates, keep;
    const auto size = s.flash.sector_size;
    for (std::size_t i = 0U; i < s.index_count; ++i) {
        const auto &entry = s.index[i];
        if (entry.flash_offset / size != victim || (entry.flags & kFlagTombstone) == 0U) continue;
        // Preserve the durable high-water sequence even if the newest record is a deletion.
        if (entry.seq + 1U == s.next_seq) keep.set(i);
        else candidates.set(i);
    }
    if (candidates.none()) return keep;

    for (std::uint32_t sec = 0U; sec < s.flash.sector_count; ++sec) {
        for (std::uint32_t off = 0U; off + HAUS_DOMAIN_HEADER_BYTES <= size;) {
            Header header{};
            char key[HAUS_DOMAIN_MAX_KEY + 1U] = {};
            bool blank = false;
            const auto used = readAndVerify(s, sec * size + off, header, key, nullptr, 0U, nullptr, &blank);
            if (blank) break;
            if (used == 0U) return keep | candidates;
            off += static_cast<std::uint32_t>(used);
            if ((header.flags & kFlagTombstone) != 0U) continue;
            const auto hash = fnv1a(header.kind, std::string_view(key, header.keyLen));
            for (std::size_t i = 0U; i < s.index_count; ++i) {
                const auto &entry = s.index[i];
                // A hash collision retains an extra tombstone and cannot resurrect a record.
                if (candidates.test(i) && entry.kind == header.kind && entry.key_hash == hash &&
                    header.seq < entry.seq) {
                    candidates.reset(i);
                    keep.set(i);
                }
            }
            if (candidates.none()) return keep;
        }
    }
    return keep;
}

} // namespace haus::storage::domain
