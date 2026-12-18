/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI of device admission for the embedded registry (Phase 78 §51; haus/runtime/admission.hpp).
 * Nano and Mini never own camera workloads: every embedded design mask excludes camera.live, so
 * a device whose protocol facts identify a camera is refused here, before a session, pairing or
 * media path exists. Every path that adds a device (discovery, commissioning, the local API)
 * goes through this gate, which also keeps a changed advertisement or a manual API call from
 * bypassing it.
 */

#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "haus/camera.h"
#include "haus/caps.h"
#include "haus/policy.h"
#include "haus/protocols.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Single outstanding code request bound to a peer. No setup secrets retained. */
typedef struct {
    uint64_t expires, node;
    uint32_t id;
    uint16_t discriminator;
    haus_net_addr_t addr;
    int32_t category;
} haus_commission_prompt_t;

typedef enum {
    HAUS_ADMIT_OK = 0,
    HAUS_ADMIT_INVALID = 1,        /* Bad arguments, policy denial or registry full. */
    HAUS_ADMIT_CAMERA_REFUSED = 2, /* Camera workload: add it to an Air/Pro/Max/DIY Hub instead. */
} haus_admit_result_t;

/** Whether the design mask (HAUS_CAP_MASK_BYTES bytes) serves capability `code`. */
bool haus_design_serves(const uint8_t *design_mask, unsigned code);

/** Signals that refuse the device on this design; 0 when it may be admitted. */
uint32_t haus_camera_refusal(const uint8_t *design_mask, const haus_camera_evidence_t *evidence);

/**
 * Upserts a device after camera admission. `evidence` is what discovery or commissioning
 * learned (advertised type, device types, clusters, category, services); NULL means none was
 * gathered yet. `signals_out` (optional) receives the refusal signals.
 */
haus_admit_result_t haus_local_registry_admit(haus_local_registry_t *reg, const haus_net_policy_t *policy,
                                              const uint8_t *design_mask, uint32_t device_id, haus_local_proto_t proto,
                                              const haus_net_addr_t *addr, const char *stable_id,
                                              const haus_camera_evidence_t *evidence, uint32_t *signals_out);

/** Admission for a DNS-SD advertisement (service type plus Matter `DT` / HAP `ci`). */
bool haus_advert_admissible(const uint8_t *design_mask, const char *service_type, const char *dt, const char *ci);

#ifdef __cplusplus
}
#endif
