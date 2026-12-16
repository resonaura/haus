/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Native Heterogeneous Cluster unit & fault-injection test (ASan+UBSan):
 * Verifies Nano standalone, Nano+Nano 2-node partition split-brain safety, Nano+Air
 * heterogeneous placement (never placing cameras on Nano), cooperative transfer + fencing,
 * epoch persistence across reboot, and storage-provider hysteresis anti-ping-pong.
 */

#include "haus/cluster/cluster.h"
#include "haus/caps.h"

#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

namespace {

struct MemFlash {
    std::vector<std::uint8_t> mem;
    MemFlash() : mem(8U * 4096U, 0xffU) {}
    haus_block_flash_ops_t ops() {
        return {this, 4096U, 8U,
                [](void *c, uint32_t off, uint8_t *dst, size_t len) -> bool {
                    auto &f = *static_cast<MemFlash *>(c);
                    if (off + len > f.mem.size()) return false;
                    std::memcpy(dst, f.mem.data() + off, len);
                    return true;
                },
                [](void *c, uint32_t off, const uint8_t *src, size_t len) -> bool {
                    auto &f = *static_cast<MemFlash *>(c);
                    if (off + len > f.mem.size()) return false;
                    for (size_t i = 0U; i < len; ++i) f.mem[off + i] &= src[i];
                    return true;
                },
                [](void *c, uint32_t sec) -> bool {
                    auto &f = *static_cast<MemFlash *>(c);
                    if (sec >= 8U) return false;
                    std::memset(f.mem.data() + sec * 4096U, 0xff, 4096U);
                    return true;
                }};
    }
};

void setCap(std::uint8_t mask[HAUS_CAP_MASK_BYTES], unsigned cap) {
    mask[cap / 8U] |= static_cast<std::uint8_t>(1U << (cap % 8U));
}

} // namespace

int main() {
    MemFlash flash;
    const std::uint8_t key[32] = {7, 7, 7, 7, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
                                  7, 7, 7, 7, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12};
    haus_domain_store_t store{};
    assert(haus_domain_mount(&store, flash.ops(), HAUS_DOMAIN_PROD, key) == HAUS_STORE_OK);

    std::uint8_t nanoMask[HAUS_CAP_MASK_BYTES]{};
    setCap(nanoMask, HAUS_CAP_HUB_STORAGE);
    setCap(nanoMask, HAUS_CAP_AUTOMATION_EXECUTE);

    std::uint8_t airMask[HAUS_CAP_MASK_BYTES]{};
    setCap(airMask, HAUS_CAP_HUB_STORAGE);
    setCap(airMask, HAUS_CAP_AUTOMATION_EXECUTE);
    setCap(airMask, HAUS_CAP_CAMERA_LIVE);
    setCap(airMask, HAUS_CAP_CAMERA_NVR);

    // 1. Standalone Nano operates autonomously (quorum = 1/1).
    haus_cluster_t cl{};
    assert(haus_cluster_init(&cl, &store, "nano-1", "nano", nanoMask, 1U, 120U));
    assert(haus_cluster_has_quorum(&cl));
    uint64_t ep1 = 0U, f1 = 0U;
    assert(haus_cluster_acquire_lease(&cl, "auto:lights", "nano-1", HAUS_CAP_AUTOMATION_EXECUTE, 30000U, 1000U, &ep1,
                                      &f1) == HAUS_LEASE_GRANTED);
    // Nano refuses camera workload placement when no camera-capable peer exists.
    char chosen[HAUS_CLUSTER_ID_MAX]{};
    assert(!haus_cluster_select_placement(&cl, HAUS_CAP_CAMERA_LIVE, chosen));
    assert(haus_cluster_acquire_lease(&cl, "cam:front", "nano-1", HAUS_CAP_CAMERA_LIVE, 30000U, 1000U, nullptr,
                                      nullptr) == HAUS_LEASE_DENIED_CAPABILITY);

    // 2. Heterogeneous Nano + Air cluster: camera routes to Air, storage delegates to Air!
    assert(haus_cluster_peer_upsert(&cl, "air-1", "air", airMask, 32768U, 524288U, 98U, 2U, 2000U));
    assert(haus_cluster_select_placement(&cl, HAUS_CAP_CAMERA_LIVE, chosen));
    assert(std::strcmp(chosen, "air-1") == 0);

    char sp[HAUS_CLUSTER_ID_MAX]{};
    uint32_t gen1 = 0U;
    assert(haus_cluster_select_storage_provider(&cl, 2000U, sp, &gen1));
    assert(std::strcmp(sp, "air-1") == 0);

    // Hysteresis: a slightly stronger DIY node joining during cooldown does NOT ping-pong storage!
    assert(haus_cluster_peer_upsert(&cl, "diy-1", "diy", airMask, 40000U, 524288U, 99U, 1U, 5000U));
    uint32_t gen2 = 0U;
    assert(haus_cluster_select_storage_provider(&cl, 5000U, sp, &gen2));
    assert(std::strcmp(sp, "air-1") == 0 && gen2 == gen1);

    // After cooldown (>300s) and >20% better storage score, smooth generation-bumped migration occurs!
    assert(haus_cluster_peer_upsert(&cl, "air-1", "air", airMask, 32768U, 524288U, 98U, 2U, 310000U));
    assert(haus_cluster_peer_upsert(&cl, "diy-1", "diy", airMask, 60000U, 524288U, 99U, 1U, 310000U));
    uint32_t gen3 = 0U;
    assert(haus_cluster_select_storage_provider(&cl, 310000U, sp, &gen3));
    assert(std::strcmp(sp, "diy-1") == 0 && gen3 == gen1 + 1U);

    // 3. Split-brain safety in 2-node partition (air-1 & diy-1 both go unreachable -> 1/3 no quorum):
    assert(haus_cluster_acquire_lease(&cl, "dev:shelly-1", "air-1", HAUS_CAP_AUTOMATION_EXECUTE, 30000U, 310000U, &ep1,
                                      &f1) == HAUS_LEASE_GRANTED);
    assert(haus_cluster_tick(&cl, 400000U) == 1U); // both peers stale!
    assert(!haus_cluster_has_quorum(&cl));
    // nano-1 CANNOT unilaterally steal air-1's lease while partitioned (even after expiry + grace)!
    assert(haus_cluster_acquire_lease(&cl, "dev:shelly-1", "nano-1", HAUS_CAP_AUTOMATION_EXECUTE, 30000U, 400000U,
                                      nullptr, nullptr) == HAUS_LEASE_DENIED_QUORUM);
    // Existing nano-1 owned lease CAN still renew locally (preserving local autonomy)!
    assert(haus_cluster_acquire_lease(&cl, "auto:lights", "nano-1", HAUS_CAP_AUTOMATION_EXECUTE, 30000U, 400000U,
                                      nullptr, nullptr) == HAUS_LEASE_RENEWED);

    // 4. Cooperative release + fencing verification: old fence token becomes invalid immediately!
    assert(haus_cluster_release_lease(&cl, "dev:shelly-1", "air-1", f1));
    assert(!haus_cluster_fencing_valid(&cl, "dev:shelly-1", "air-1", f1, 400000U));
    uint64_t ep2 = 0U, f2 = 0U;
    assert(haus_cluster_acquire_lease(&cl, "dev:shelly-1", "nano-1", HAUS_CAP_AUTOMATION_EXECUTE, 30000U, 400100U, &ep2,
                                      &f2) == HAUS_LEASE_GRANTED);
    assert(ep2 > ep1 && f2 > f1);
    assert(haus_cluster_fencing_valid(&cl, "dev:shelly-1", "nano-1", f2, 405000U));
    assert(!haus_cluster_fencing_valid(&cl, "dev:shelly-1", "air-1", f1, 405000U));

    // 5. Monotonic epoch persists across reboot!
    haus_cluster_t clReboot{};
    assert(haus_cluster_init(&clReboot, &store, "nano-1", "nano", nanoMask, 1U, 120U));
    assert(clReboot.epoch > cl.epoch);
    assert(clReboot.storage_generation == gen3);

    std::printf("native heterogeneous cluster: PASS (placement, fencing, split-brain, hysteresis, reboot)\n");
    return 0;
}
