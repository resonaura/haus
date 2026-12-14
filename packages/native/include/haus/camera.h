/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Camera workload classification (Phase 78 §51), the C11 twin of
 * packages/core/src/capabilities/camera.ts. Identifier tables come from the generated
 * haus/camera_ids.h; both sides run the vectors in haus/camera_vectors.h. Only protocol facts
 * are inspected: device types, clusters, accessory categories, services and metadata, never
 * names. Nothing here touches a media stream.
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

/** Evidence gathered without starting camera processing. Absent lists have count 0. */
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

static inline bool haus_camera_space(char c) {
    return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == '\v';
}

static inline char haus_camera_lower(char c) {
    return (c >= 'A' && c <= 'Z') ? (char)(c - 'A' + 'a') : c;
}

static inline bool haus_camera_u32_in(uint32_t value, const uint32_t *set, size_t count) {
    for (size_t i = 0; i < count; ++i)
        if (set[i] == value) return true;
    return false;
}

/** Trimmed bounds of `text`; returns its length after trimming. */
static inline size_t haus_camera_trim(const char *text, const char **start) {
    size_t len = 0;
    while (*text != '\0' && haus_camera_space(*text)) ++text;
    while (text[len] != '\0') ++len;
    while (len > 0 && haus_camera_space(text[len - 1])) --len;
    *start = text;
    return len;
}

/** `type` normalized (trim, lowercase, no trailing dots, no ".local") equals `want`. */
static inline bool haus_camera_service_type_is(const char *type, const char *want) {
    if (type == NULL || want == NULL) return false;
    const char *start;
    size_t len = haus_camera_trim(type, &start);
    while (len > 0 && start[len - 1] == '.') --len;
    static const char local[] = ".local";
    const size_t local_len = sizeof(local) - 1;
    if (len >= local_len) {
        bool suffix = true;
        for (size_t i = 0; i < local_len; ++i)
            if (haus_camera_lower(start[len - local_len + i]) != local[i]) suffix = false;
        if (suffix) len -= local_len;
    }
    size_t i = 0;
    for (; i < len; ++i)
        if (want[i] == '\0' || haus_camera_lower(start[i]) != want[i]) return false;
    return want[i] == '\0';
}

/** Trimmed, ASCII case-insensitive equality with lowercase `want`. */
static inline bool haus_camera_name_is(const char *name, const char *want) {
    if (name == NULL || want == NULL) return false;
    const char *start;
    const size_t len = haus_camera_trim(name, &start);
    size_t i = 0;
    for (; i < len; ++i)
        if (want[i] == '\0' || haus_camera_lower(start[i]) != want[i]) return false;
    return want[i] == '\0';
}

/** Short HAP service code from short hex or an Apple-base UUID; false for anything else. */
static inline bool haus_camera_hap_service_code(const char *text, uint32_t *out) {
    if (text == NULL || out == NULL) return false;
    static const char base[] = "-0000-1000-8000-0026BB765291";
    const size_t base_len = sizeof(base) - 1;
    const char *start;
    size_t len = haus_camera_trim(text, &start);
    if (len > base_len) {
        bool suffix = true;
        for (size_t i = 0; i < base_len; ++i) {
            char c = start[len - base_len + i];
            if (c >= 'a' && c <= 'z') c = (char)(c - 'a' + 'A');
            if (c != base[i]) suffix = false;
        }
        if (suffix) len -= base_len;
    }
    if (len == 0 || len > 8) return false;
    uint32_t value = 0;
    for (size_t i = 0; i < len; ++i) {
        const char c = haus_camera_lower(start[i]);
        uint32_t digit;
        if (c >= '0' && c <= '9') digit = (uint32_t)(c - '0');
        else if (c >= 'a' && c <= 'f') digit = (uint32_t)(c - 'a' + 10);
        else return false;
        value = (value << 4) | digit;
    }
    *out = value;
    return true;
}

/** Bitmask of HAUS_CAMERA_SIGNAL_*; non-zero means the device is a camera workload. */
static inline uint32_t haus_camera_classify(const haus_camera_evidence_t *ev) {
    static const uint32_t device_types[] = HAUS_CAMERA_MATTER_DT_LIST;
    static const uint32_t clusters[] = HAUS_CAMERA_MATTER_CLUSTER_LIST;
    static const uint32_t categories[] = HAUS_CAMERA_HOMEKIT_CATEGORY_LIST;
    static const uint32_t services[] = HAUS_CAMERA_HAP_SERVICE_LIST;
    static const char *const service_types[] = HAUS_CAMERA_SERVICE_TYPE_LIST;
    static const char *const platforms[] = HAUS_CAMERA_PLATFORM_LIST;
    uint32_t signals = 0;
    if (ev == NULL) return 0;
    for (size_t i = 0; i < ev->matter_device_type_count; ++i)
        if (haus_camera_u32_in(ev->matter_device_types[i], device_types,
                               HAUS_CAMERA_MATTER_DT_COUNT))
            signals |= HAUS_CAMERA_SIGNAL_MATTER_DEVICE_TYPE;
    for (size_t i = 0; i < ev->matter_cluster_count; ++i)
        if (haus_camera_u32_in(ev->matter_clusters[i], clusters, HAUS_CAMERA_MATTER_CLUSTER_COUNT))
            signals |= HAUS_CAMERA_SIGNAL_MATTER_CLUSTER;
    if (ev->homekit_category >= 0 &&
        haus_camera_u32_in((uint32_t)ev->homekit_category, categories,
                           HAUS_CAMERA_HOMEKIT_CATEGORY_COUNT))
        signals |= HAUS_CAMERA_SIGNAL_HOMEKIT_CATEGORY;
    for (size_t i = 0; i < ev->hap_service_count; ++i) {
        uint32_t code;
        if (haus_camera_hap_service_code(ev->hap_services[i], &code) &&
            haus_camera_u32_in(code, services, HAUS_CAMERA_HAP_SERVICE_COUNT))
            signals |= HAUS_CAMERA_SIGNAL_HAP_SERVICE;
    }
    for (size_t i = 0; i < ev->service_type_count; ++i)
        for (size_t j = 0; j < HAUS_CAMERA_SERVICE_TYPE_COUNT; ++j)
            if (haus_camera_service_type_is(ev->service_types[i], service_types[j]))
                signals |= HAUS_CAMERA_SIGNAL_SERVICE_TYPE;
    for (size_t i = 0; i < ev->platform_count; ++i)
        for (size_t j = 0; j < HAUS_CAMERA_PLATFORM_COUNT; ++j)
            if (haus_camera_name_is(ev->platforms[i], platforms[j]))
                signals |= HAUS_CAMERA_SIGNAL_PLATFORM;
    return signals;
}

/** Decimal TXT value of 1–10 digits (Matter `DT`, HAP `ci`); false when malformed. */
static inline bool haus_camera_txt_number(const char *text, uint32_t *out) {
    if (text == NULL) return false;
    const char *start;
    size_t len = haus_camera_trim(text, &start);
    if (len == 0 || len > 10) return false;
    uint64_t value = 0;
    for (size_t i = 0; i < len; ++i) {
        if (start[i] < '0' || start[i] > '9') return false;
        value = value * 10u + (uint64_t)(start[i] - '0');
    }
    if (value > UINT32_MAX) return false;
    *out = (uint32_t)value;
    return true;
}

/**
 * Classifies a DNS-SD advertisement from its service type and the Matter `DT` / HAP `ci` TXT
 * values (NULL when absent), before any session to the device exists.
 */
static inline uint32_t haus_camera_classify_advert(const char *service_type, const char *dt,
                                                   const char *ci) {
    uint32_t device_type = 0;
    uint32_t category = 0;
    const bool matter = haus_camera_service_type_is(service_type, "_matterc._udp") ||
                        haus_camera_service_type_is(service_type, "_matterd._udp") ||
                        haus_camera_service_type_is(service_type, "_matter._tcp");
    const bool hap = haus_camera_service_type_is(service_type, "_hap._tcp") ||
                     haus_camera_service_type_is(service_type, "_hap._udp");
    const bool has_dt = matter && haus_camera_txt_number(dt, &device_type);
    const bool has_ci = hap && haus_camera_txt_number(ci, &category) && category <= INT32_MAX;
    const char *const types[] = {service_type};
    haus_camera_evidence_t ev = {
        has_dt ? &device_type : NULL, has_dt ? 1u : 0u, NULL, 0u,
        has_ci ? (int32_t)category : -1, NULL, 0u, types, service_type != NULL ? 1u : 0u,
        NULL, 0u,
    };
    return haus_camera_classify(&ev);
}

#ifdef __cplusplus
}
#endif

#endif
