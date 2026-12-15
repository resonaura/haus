/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * C ABI of the camera workload classifier (Phase 78 §51; haus/camera.hpp), the twin of
 * packages/core/src/capabilities/camera.ts. Identifier tables come from the generated
 * haus/camera_ids.h; both sides run the vectors in haus/camera_vectors.h, which this unit also
 * proves at compile time. Only protocol facts are inspected: device types, clusters, accessory
 * categories, services and metadata, never names. Nothing here touches a media stream.
 */

#ifndef HAUS_CAMERA_H
#define HAUS_CAMERA_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/camera_ids.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HAUS_CAMERA_SIGNAL_MATTER_DEVICE_TYPE (1u << 0)
#define HAUS_CAMERA_SIGNAL_MATTER_CLUSTER (1u << 1)
#define HAUS_CAMERA_SIGNAL_HOMEKIT_CATEGORY (1u << 2)
#define HAUS_CAMERA_SIGNAL_HAP_SERVICE (1u << 3)
#define HAUS_CAMERA_SIGNAL_SERVICE_TYPE (1u << 4)
#define HAUS_CAMERA_SIGNAL_PLATFORM (1u << 5)

/**
 * Evidence gathered without starting camera processing. Absent lists have count 0; a list
 * without its pointer counts as absent, and so does a null entry.
 */
typedef struct {
    const uint32_t *matter_device_types;
    size_t matter_device_type_count;
    const uint32_t *matter_clusters;
    size_t matter_cluster_count;
    int32_t homekit_category; /* negative when unknown */
    const char *const *hap_services; /* short hex ("110") or full Apple-base UUID */
    size_t hap_service_count;
    const char *const *service_types; /* DNS-SD types, any case, with or without ".local." */
    size_t service_type_count;
    const char *const *platforms; /* entity platforms or discovered capability names */
    size_t platform_count;
} haus_camera_evidence_t;

/** `type` normalized (trim, lowercase, no trailing dots, no ".local") equals lowercase `want`. */
bool haus_camera_service_type_is(const char *type, const char *want);
/** Trimmed, ASCII case-insensitive equality with lowercase `want`. */
bool haus_camera_name_is(const char *name, const char *want);
/** Short HAP service code from short hex or an Apple-base UUID; false for anything else. */
bool haus_camera_hap_service_code(const char *text, uint32_t *out);
/** Decimal TXT value of 1–10 digits (Matter `DT`, HAP `ci`); false when malformed. */
bool haus_camera_txt_number(const char *text, uint32_t *out);
/** Bitmask of HAUS_CAMERA_SIGNAL_*; non-zero means the device is a camera workload. */
uint32_t haus_camera_classify(const haus_camera_evidence_t *ev);
/**
 * Classifies a DNS-SD advertisement from its service type and the Matter `DT` / HAP `ci` TXT
 * values (NULL when absent), before any session to the device exists.
 */
uint32_t haus_camera_classify_advert(const char *service_type, const char *dt, const char *ci);

#ifdef __cplusplus
}
#endif

#endif
