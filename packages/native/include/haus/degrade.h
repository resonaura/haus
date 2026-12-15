/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Resource degradation levels shared by the native core and every firmware image (C ABI). */

#pragma once

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    HAUS_DEGRADE_NORMAL = 0,         // All features admitted
    HAUS_DEGRADE_SHED_DISCOVERY = 1, // Pause passive discovery, commissioning & verbose telemetry
    HAUS_DEGRADE_AUTO_ONLY = 2,      // Preserve local automations, critical transport & OTA recovery
} haus_degrade_level_t;

#ifdef __cplusplus
}
#endif
