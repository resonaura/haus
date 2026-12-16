/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Shared Native Cluster engine implementation (haus/cluster/cluster.h).
 * Zero heap, zero exceptions/RTTI, zero libstdc++.
 */

#include "haus/cluster/cluster.h"

#include "haus/runtime/admission.h"
#include "haus/wire/le.hpp"

#include <array>
#include <cstdint>
#include <cstring>
#include <span>

namespace {

void copyStr(char *dst, std::size_t cap, const char *src) {
    std::memset(dst, 0, cap);
    if (src == nullptr || cap == 0U) return;
    std::size_t n = 0U;
    while (n + 1U < cap && src[n] != '\0') ++n;
    std::memcpy(dst, src, n);
}

bool capServed(const std::uint8_t mask[HAUS_CAP_MASK_BYTES], std::uint16_t cap) {
    return cap == 0U || haus_design_serves(mask, cap);
}

void persistMeta(haus_cluster_t &c) {
    if (c.store == nullptr || !c.store->mounted) return;
    std::array<std::uint8_t, 20> buf{};
    haus::wire::put64(buf, 0U, c.epoch);
    haus::wire::put64(buf, 8U, c.next_fence);
    haus::wire::put32(buf, 16U, c.storage_generation);
    (void)haus_domain_put(c.store, HAUS_REC_CLUSTER_CONFIG, "meta", buf.data(), buf.size(), false, nullptr);
}

bool nodeCapable(const haus_cluster_t &c, const char *nodeId, std::uint16_t cap) {
    if (std::strcmp(nodeId, c.self_id) == 0) return capServed(c.self_cap_mask, cap);
    for (const auto &p : c.peers) {
        if (p.in_use && std::strcmp(p.node_id, nodeId) == 0) return capServed(p.cap_mask, cap);
    }
    return false;
}

std::uint64_t storageScore(const std::uint8_t capMask[HAUS_CAP_MASK_BYTES], std::uint32_t storageMib,
                           std::uint8_t reliabilityPct, std::uint8_t workloads) {
    if (!haus_design_serves(capMask, HAUS_CAP_HUB_STORAGE) || storageMib < 4U) return 0U;
    const std::uint64_t capScore = storageMib > 65536U ? 65536U : storageMib;
    const std::uint64_t rel = reliabilityPct == 0U ? 50U : (reliabilityPct > 100U ? 100U : reliabilityPct);
    const std::uint64_t loadPenalty = static_cast<std::uint64_t>(workloads) * 4U;
    const std::uint64_t base = (capScore * rel) / 10U;
    return base > loadPenalty ? base - loadPenalty : 1U;
}

std::uint64_t placementScore(std::uint32_t ramKib, std::uint8_t reliabilityPct, std::uint8_t workloads) {
    const std::uint64_t ram = ramKib > 1048576U ? 1048576U : ramKib;
    const std::uint64_t rel = reliabilityPct == 0U ? 50U : reliabilityPct;
    const std::uint64_t pen = static_cast<std::uint64_t>(workloads) * 64U;
    const std::uint64_t base = ram + rel * 16U;
    return base > pen ? base - pen : 1U;
}

} // namespace

extern "C" {

bool haus_cluster_init(haus_cluster_t *c, haus_domain_store_t *store, const char *self_id, const char *self_product,
                       const uint8_t self_cap_mask[HAUS_CAP_MASK_BYTES], uint32_t self_storage_free_mib,
                       uint32_t self_ram_free_kib) {
    if (c == nullptr || self_id == nullptr || self_id[0] == '\0' || self_cap_mask == nullptr) return false;
    std::memset(c, 0, sizeof *c);
    c->store = store;
    copyStr(c->self_id, sizeof c->self_id, self_id);
    copyStr(c->self_product, sizeof c->self_product, self_product != nullptr ? self_product : "nano");
    std::memcpy(c->self_cap_mask, self_cap_mask, HAUS_CAP_MASK_BYTES);
    c->self_storage_free_mib = self_storage_free_mib;
    c->self_ram_free_kib = self_ram_free_kib;
    c->epoch = 1U;
    c->next_fence = 1U;
    c->storage_generation = 1U;

    if (store != nullptr && store->mounted) {
        std::array<std::uint8_t, 20> buf{};
        std::size_t len = 0U;
        if (haus_domain_get(store, HAUS_REC_CLUSTER_CONFIG, "meta", buf.data(), buf.size(), &len, nullptr) ==
                HAUS_STORE_OK &&
            len == buf.size()) {
            c->epoch = haus::wire::get64(buf, 0U) + 1U; // Strictly monotonic across reboots!
            c->next_fence = haus::wire::get64(buf, 8U) + 1U;
            c->storage_generation = haus::wire::get32(buf, 16U);
        }
        persistMeta(*c);
    }
    return true;
}

bool haus_cluster_peer_upsert(haus_cluster_t *c, const char *node_id, const char *product,
                              const uint8_t cap_mask[HAUS_CAP_MASK_BYTES], uint32_t storage_free_mib,
                              uint32_t ram_free_kib, uint8_t reliability_pct, uint8_t active_workloads,
                              uint64_t now_ms) {
    if (c == nullptr || node_id == nullptr || node_id[0] == '\0' || cap_mask == nullptr) return false;
    if (std::strcmp(node_id, c->self_id) == 0) return false;
    haus_cluster_peer_t *slot = nullptr;
    for (auto &p : c->peers) {
        if (p.in_use && std::strcmp(p.node_id, node_id) == 0) {
            slot = &p;
            break;
        }
        if (!p.in_use && slot == nullptr) slot = &p;
    }
    if (slot == nullptr) return false;
    slot->in_use = true;
    slot->healthy = true;
    copyStr(slot->node_id, sizeof slot->node_id, node_id);
    copyStr(slot->product, sizeof slot->product, product != nullptr ? product : "diy");
    std::memcpy(slot->cap_mask, cap_mask, HAUS_CAP_MASK_BYTES);
    slot->storage_free_mib = storage_free_mib;
    slot->ram_free_kib = ram_free_kib;
    slot->reliability_pct = reliability_pct > 100U ? 100U : reliability_pct;
    slot->active_workloads = active_workloads;
    slot->last_seen_ms = now_ms;
    return true;
}

uint32_t haus_cluster_tick(haus_cluster_t *c, uint64_t now_ms) {
    if (c == nullptr) return 0U;
    std::uint32_t healthyCount = 1U; // self
    for (auto &p : c->peers) {
        if (!p.in_use) continue;
        if (now_ms >= p.last_seen_ms && (now_ms - p.last_seen_ms) > HAUS_CLUSTER_PEER_STALE_MS) {
            p.healthy = false;
        }
        if (p.healthy) ++healthyCount;
    }
    return healthyCount;
}

bool haus_cluster_has_quorum(const haus_cluster_t *c) {
    if (c == nullptr) return false;
    std::uint32_t total = 1U, reachable = 1U;
    for (const auto &p : c->peers) {
        if (!p.in_use) continue;
        ++total;
        if (p.healthy) ++reachable;
    }
    return reachable * 2U > total;
}

bool haus_cluster_select_placement(const haus_cluster_t *c, uint16_t required_cap,
                                   char out_node_id[HAUS_CLUSTER_ID_MAX]) {
    if (c == nullptr || out_node_id == nullptr) return false;
    const char *bestId = nullptr;
    std::uint64_t bestScore = 0U;
    if (capServed(c->self_cap_mask, required_cap)) {
        bestId = c->self_id;
        bestScore = placementScore(c->self_ram_free_kib, 100U, 0U);
    }
    for (const auto &p : c->peers) {
        if (!p.in_use || !p.healthy || !capServed(p.cap_mask, required_cap)) continue;
        const std::uint64_t sc = placementScore(p.ram_free_kib, p.reliability_pct, p.active_workloads);
        if (bestId == nullptr || sc > bestScore) {
            bestId = p.node_id;
            bestScore = sc;
        }
    }
    if (bestId == nullptr) return false;
    copyStr(out_node_id, HAUS_CLUSTER_ID_MAX, bestId);
    return true;
}

haus_lease_status_t haus_cluster_acquire_lease(haus_cluster_t *c, const char *workload_id, const char *requester_id,
                                               uint16_t required_cap, uint64_t ttl_ms, uint64_t now_ms,
                                               uint64_t *out_epoch, uint64_t *out_fence) {
    if (c == nullptr || workload_id == nullptr || requester_id == nullptr || ttl_ms == 0U)
        return HAUS_LEASE_DENIED_CAPABILITY;
    if (!nodeCapable(*c, requester_id, required_cap)) return HAUS_LEASE_DENIED_CAPABILITY;

    haus_cluster_lease_t *slot = nullptr;
    for (auto &l : c->leases) {
        if (l.in_use && std::strcmp(l.workload_id, workload_id) == 0) {
            slot = &l;
            break;
        }
        if (!l.in_use && slot == nullptr) slot = &l;
    }
    if (slot == nullptr) return HAUS_LEASE_DENIED_FULL;

    if (slot->in_use) {
        // Renewal by the current active owner (allowed even during partition to preserve local autonomy!).
        if (!slot->released && std::strcmp(slot->owner_id, requester_id) == 0) {
            slot->expires_ms = now_ms + ttl_ms;
            if (out_epoch != nullptr) *out_epoch = slot->epoch;
            if (out_fence != nullptr) *out_fence = slot->fence_token;
            return HAUS_LEASE_RENEWED;
        }
        // Takeover from a different owner requires EITHER explicit release OR (quorum AND expiry + grace).
        if (!slot->released) {
            if (now_ms < slot->expires_ms + HAUS_CLUSTER_LEASE_GRACE_MS) return HAUS_LEASE_DENIED_HELD;
            if (!haus_cluster_has_quorum(c)) return HAUS_LEASE_DENIED_QUORUM;
        }
    } else if (!haus_cluster_has_quorum(c) && std::strcmp(requester_id, c->self_id) != 0) {
        return HAUS_LEASE_DENIED_QUORUM;
    }

    slot->in_use = true;
    slot->released = false;
    copyStr(slot->workload_id, sizeof slot->workload_id, workload_id);
    copyStr(slot->owner_id, sizeof slot->owner_id, requester_id);
    slot->required_cap = required_cap;
    slot->epoch = ++c->epoch;
    slot->fence_token = ++c->next_fence;
    slot->expires_ms = now_ms + ttl_ms;
    persistMeta(*c);
    if (out_epoch != nullptr) *out_epoch = slot->epoch;
    if (out_fence != nullptr) *out_fence = slot->fence_token;
    return HAUS_LEASE_GRANTED;
}

bool haus_cluster_release_lease(haus_cluster_t *c, const char *workload_id, const char *owner_id,
                                uint64_t fence_token) {
    if (c == nullptr || workload_id == nullptr || owner_id == nullptr) return false;
    for (auto &l : c->leases) {
        if (l.in_use && !l.released && std::strcmp(l.workload_id, workload_id) == 0 &&
            std::strcmp(l.owner_id, owner_id) == 0 && l.fence_token == fence_token) {
            l.released = true;
            l.expires_ms = 0U;
            return true;
        }
    }
    return false;
}

bool haus_cluster_fencing_valid(const haus_cluster_t *c, const char *workload_id, const char *owner_id,
                                uint64_t fence_token, uint64_t now_ms) {
    if (c == nullptr || workload_id == nullptr || owner_id == nullptr) return false;
    for (const auto &l : c->leases) {
        if (l.in_use && !l.released && std::strcmp(l.workload_id, workload_id) == 0) {
            return std::strcmp(l.owner_id, owner_id) == 0 && l.fence_token == fence_token && now_ms < l.expires_ms;
        }
    }
    return false;
}

bool haus_cluster_select_storage_provider(haus_cluster_t *c, uint64_t now_ms,
                                          char out_provider_id[HAUS_CLUSTER_ID_MAX], uint32_t *out_generation) {
    if (c == nullptr || out_provider_id == nullptr) return false;
    const char *bestId = nullptr;
    std::uint64_t bestScore = 0U;
    std::uint64_t currentScore = 0U;
    bool currentHealthy = false;

    const std::uint64_t selfSc = storageScore(c->self_cap_mask, c->self_storage_free_mib, 100U, 0U);
    if (selfSc > 0U) {
        bestId = c->self_id;
        bestScore = selfSc;
        if (std::strcmp(c->storage_provider_id, c->self_id) == 0) {
            currentScore = selfSc;
            currentHealthy = true;
        }
    }
    for (const auto &p : c->peers) {
        if (!p.in_use || !p.healthy) continue;
        const std::uint64_t sc = storageScore(p.cap_mask, p.storage_free_mib, p.reliability_pct, p.active_workloads);
        if (std::strcmp(c->storage_provider_id, p.node_id) == 0) {
            currentScore = sc;
            currentHealthy = sc > 0U;
        }
        if (sc > bestScore) {
            bestScore = sc;
            bestId = p.node_id;
        }
    }
    if (bestId == nullptr) return false;

    // Hysteresis: keep healthy current provider during cooldown or unless challenger beats by >= 20%.
    if (currentHealthy && std::strcmp(bestId, c->storage_provider_id) != 0) {
        const bool inCooldown = now_ms < c->storage_selected_ms + HAUS_CLUSTER_STORAGE_COOLDOWN_MS;
        const bool marginal = bestScore * 100U < currentScore * 120U;
        if (inCooldown || marginal) {
            copyStr(out_provider_id, HAUS_CLUSTER_ID_MAX, c->storage_provider_id);
            if (out_generation != nullptr) *out_generation = c->storage_generation;
            return true;
        }
    }

    if (std::strcmp(bestId, c->storage_provider_id) != 0) {
        copyStr(c->storage_provider_id, sizeof c->storage_provider_id, bestId);
        ++c->storage_generation;
        c->storage_selected_ms = now_ms;
        persistMeta(*c);
    }
    copyStr(out_provider_id, HAUS_CLUSTER_ID_MAX, c->storage_provider_id);
    if (out_generation != nullptr) *out_generation = c->storage_generation;
    return true;
}

} // extern "C"
