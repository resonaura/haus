/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Retired C11 device admission: the differential oracle for haus/runtime/admission.hpp. */

#include "haus/runtime/admission.h"

bool haus_design_serves(const uint8_t *design_mask, unsigned code) {
    return design_mask != NULL && code <= HAUS_CAP_MAX_CODE &&
           ((design_mask[code >> 3] >> (code & 7U)) & 1U) != 0U;
}

/** Signals that refuse the device on this design; 0 when it may be admitted. */
uint32_t haus_camera_refusal(const uint8_t *design_mask,
                                           const haus_camera_evidence_t *evidence) {
    if (haus_design_serves(design_mask, HAUS_CAP_CAMERA_LIVE)) return 0U;
    return haus_camera_classify(evidence);
}

/**
 * Upserts a device after camera admission. `evidence` is what discovery or commissioning
 * learned (advertised type, device types, clusters, category, services); NULL means none was
 * gathered yet. `signals_out` (optional) receives the refusal signals.
 */
haus_admit_result_t haus_local_registry_admit(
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
bool haus_advert_admissible(const uint8_t *design_mask, const char *service_type,
                                          const char *dt, const char *ci) {
    if (haus_design_serves(design_mask, HAUS_CAP_CAMERA_LIVE)) return true;
    return haus_camera_classify_advert(service_type, dt, ci) == 0U;
}
