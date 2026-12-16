/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Production ESP-Matter (esp_matter@1.6.1, NO-BT on-network controller/commissioner) adapter
 * binding real Matter SDK operations to haus_matter_port_t in haus_hub_t.
 */

#pragma once

#include "haus/runtime/hub.h"

#ifdef __cplusplus
extern "C" {
#endif

/** Initializes real esp_matter@1.6.1 controller + commissioner and populates `out_port`. */
bool haus_esp_matter_init(haus_matter_port_t *out_port, uint64_t fabric_id, uint64_t controller_node_id);

#ifdef __cplusplus
}
#endif
