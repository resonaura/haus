/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Runs the vectors shared with packages/core/test/capabilities/camera.test.ts. */

#include <stdio.h>

#include "haus/camera.h"
#include "haus/camera_vectors.h"

int main(void) {
    static const haus_camera_vector_t vectors[] = HAUS_CAMERA_VECTORS;
    static const haus_camera_advert_vector_t adverts[] = HAUS_CAMERA_ADVERT_VECTORS;
    int failures = 0;
    for (size_t i = 0; i < HAUS_CAMERA_VECTOR_COUNT; ++i) {
        const haus_camera_vector_t *v = &vectors[i];
        const haus_camera_evidence_t ev = {
            v->matter_device_types, v->matter_device_type_count, v->matter_clusters,
            v->matter_cluster_count, v->homekit_category, v->hap_services, v->hap_service_count,
            v->service_types, v->service_type_count, v->platforms, v->platform_count,
        };
        const uint32_t got = haus_camera_classify(&ev);
        if (got != v->signals) {
            fprintf(stderr, "camera vector %s: signals 0x%x, want 0x%x\n", v->name, (unsigned)got,
                    (unsigned)v->signals);
            ++failures;
        }
    }
    for (size_t i = 0; i < HAUS_CAMERA_ADVERT_VECTOR_COUNT; ++i) {
        const haus_camera_advert_vector_t *v = &adverts[i];
        const int camera = haus_camera_classify_advert(v->service_type, v->dt, v->ci) != 0u;
        if (camera != v->camera) {
            fprintf(stderr, "camera advert %s: camera=%d, want %d\n", v->name, camera, v->camera);
            ++failures;
        }
    }
    uint32_t code = 0;
    failures += !haus_camera_hap_service_code("00000110-0000-1000-8000-0026bb765291", &code) ||
                code != 0x110u;
    failures += haus_camera_hap_service_code("123456789", &code);
    failures += haus_camera_txt_number("99999999999", &code);
    failures += haus_camera_classify(NULL) != 0u;
    if (failures != 0) {
        fprintf(stderr, "camera.c: %d failures\n", failures);
        return 1;
    }
    printf("camera.c: OK (%u vectors, %u adverts)\n", (unsigned)HAUS_CAMERA_VECTOR_COUNT,
           (unsigned)HAUS_CAMERA_ADVERT_VECTOR_COUNT);
    return 0;
}
