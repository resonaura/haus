/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "haus/camera.h"
#include "haus/caps.h"
#include "protocols.h"

/*
 * Device admission for the embedded registry (Phase 78 §51). Nano and Mini never own camera
 * workloads: every embedded design mask excludes camera.live, so a device whose protocol facts
 * identify a camera is refused here, before a session, pairing or media path exists. Every
 * path that adds a device (discovery, commissioning, the local API) goes through this gate,
 * which also keeps a changed advertisement or a manual API call from bypassing it.
 */

typedef enum {
    HAUS_ADMIT_OK = 0,
    HAUS_ADMIT_INVALID = 1,         // Bad arguments, policy denial or registry full.
    HAUS_ADMIT_CAMERA_REFUSED = 2,  // Camera workload: add it to an Air/Pro/Max/DIY Hub instead.
} haus_admit_result_t;

static inline bool haus_design_serves(const uint8_t *design_mask, unsigned code) {
    return design_mask != NULL && code <= HAUS_CAP_MAX_CODE &&
           ((design_mask[code >> 3] >> (code & 7U)) & 1U) != 0U;
}

/** Signals that refuse the device on this design; 0 when it may be admitted. */
static inline uint32_t haus_camera_refusal(const uint8_t *design_mask,
                                           const haus_camera_evidence_t *evidence) {
    if (haus_design_serves(design_mask, HAUS_CAP_CAMERA_LIVE)) return 0U;
    return haus_camera_classify(evidence);
}

/**
 * Upserts a device after camera admission. `evidence` is what discovery or commissioning
 * learned (advertised type, device types, clusters, category, services); NULL means none was
 * gathered yet. `signals_out` (optional) receives the refusal signals.
 */
static inline haus_admit_result_t haus_local_registry_admit(
    haus_local_registry_t *reg, const haus_net_policy_t *policy, const uint8_t *design_mask,
    uint32_t device_id, haus_local_proto_t proto, const haus_net_addr_t *addr,
    const char *stable_id, const haus_camera_evidence_t *evidence, uint32_t *signals_out) {
    const uint32_t signals = evidence != NULL ? haus_camera_refusal(design_mask, evidence) : 0U;
    if (signals_out != NULL) *signals_out = signals;
    if (design_mask == NULL) return HAUS_ADMIT_INVALID;
    if (signals != 0U) return HAUS_ADMIT_CAMERA_REFUSED;
    return haus_local_registry_upsert(reg, policy, device_id, proto, addr, stable_id)
               ? HAUS_ADMIT_OK
               : HAUS_ADMIT_INVALID;
}

/** Admission for a DNS-SD advertisement (service type plus Matter `DT` / HAP `ci`). */
static inline bool haus_advert_admissible(const uint8_t *design_mask, const char *service_type,
                                          const char *dt, const char *ci) {
    if (haus_design_serves(design_mask, HAUS_CAP_CAMERA_LIVE)) return true;
    return haus_camera_classify_advert(service_type, dt, ci) == 0U;
}
