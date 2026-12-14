/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Camera admission on Nano/Mini registries (Phase 78 §51). */

#include <assert.h>
#include <stdio.h>

#include "admission.h"

int main(void) {
    static const uint8_t designs[][HAUS_CAP_MASK_BYTES] = {
        HAUS_CAP_DESIGN_NANO_WROOM, HAUS_CAP_DESIGN_NANO_S3, HAUS_CAP_DESIGN_MINI_P4_C5,
        HAUS_CAP_DESIGN_MINI_P4_C6, HAUS_CAP_DESIGN_MINI_P4_C5_H2, HAUS_CAP_DESIGN_MINI_P4_C6_H2,
    };
    haus_net_policy_t policy;
    haus_net_policy_default(&policy);
    const haus_net_addr_t lan = haus_addr_ipv4(192U, 168U, 1U, 60U, 5540U);

    const uint32_t camera_type[] = {HAUS_CAMERA_MATTER_DT_VIDEO_DOORBELL, 0x0107U};
    const uint32_t light_type[] = {0x0101U};
    const uint32_t stream_cluster[] = {0x0006U,
                                       HAUS_CAMERA_MATTER_CLUSTER_CAMERA_AV_STREAM_MANAGEMENT};
    const char *const rtp_service[] = {"110"};
    const haus_camera_evidence_t doorbell = {camera_type, 2U, NULL, 0U, -1, NULL,
                                             0U,          NULL, 0U, NULL, 0U};
    // A device that advertises a harmless type but exposes stream clusters is still refused.
    const haus_camera_evidence_t disguised = {light_type, 1U, stream_cluster, 2U, -1, NULL,
                                              0U,         NULL, 0U,           NULL, 0U};
    const haus_camera_evidence_t hap_camera = {NULL, 0U, NULL, 0U, 2, rtp_service,
                                               1U,   NULL, 0U, NULL, 0U};
    const haus_camera_evidence_t light = {light_type, 1U, NULL, 0U, -1, NULL,
                                          0U,         NULL, 0U, NULL, 0U};

    for (size_t d = 0; d < sizeof(designs) / sizeof(designs[0]); ++d) {
        const uint8_t *mask = designs[d];
        assert(!haus_design_serves(mask, HAUS_CAP_CAMERA_LIVE));
        haus_local_registry_t reg;
        haus_local_registry_init(&reg);
        uint32_t signals = 0U;
        assert(haus_local_registry_admit(&reg, &policy, mask, 1U, HAUS_PROTO_MATTER_WIFI, &lan,
                                         "m-1", &doorbell, &signals) == HAUS_ADMIT_CAMERA_REFUSED);
        assert(signals == HAUS_CAMERA_SIGNAL_MATTER_DEVICE_TYPE && reg.count == 0U);
        assert(haus_local_registry_admit(&reg, &policy, mask, 2U, HAUS_PROTO_MATTER_WIFI, &lan,
                                         "m-2", &disguised, &signals) == HAUS_ADMIT_CAMERA_REFUSED);
        assert(signals == HAUS_CAMERA_SIGNAL_MATTER_CLUSTER && reg.count == 0U);
        assert(haus_local_registry_admit(&reg, &policy, mask, 3U, HAUS_PROTO_HAP_IP, &lan, "h-3",
                                         &hap_camera, NULL) == HAUS_ADMIT_CAMERA_REFUSED);
        assert(haus_local_registry_admit(&reg, &policy, mask, 4U, HAUS_PROTO_MATTER_WIFI, &lan,
                                         "m-4", &light, &signals) == HAUS_ADMIT_OK);
        assert(signals == 0U && reg.count == 1U);
        // Discovery refuses camera adverts before any session; other adverts pass.
        assert(!haus_advert_admissible(mask, "_matterc._udp.local.", "322", NULL));
        assert(!haus_advert_admissible(mask, "_hap._udp", NULL, "18"));
        assert(!haus_advert_admissible(mask, "_rtsp._tcp.local.", NULL, NULL));
        assert(haus_advert_admissible(mask, "_matterc._udp.local.", "257", NULL));
        assert(haus_advert_admissible(mask, "_hap._tcp", NULL, "5"));
    }
    // Invalid arguments never admit.
    haus_local_registry_t reg;
    haus_local_registry_init(&reg);
    assert(haus_local_registry_admit(&reg, &policy, NULL, 9U, HAUS_PROTO_MATTER_WIFI, &lan, "m-9",
                                     &light, NULL) == HAUS_ADMIT_INVALID);
    puts("Nano/Mini camera admission fixture passed");
    return 0;
}
