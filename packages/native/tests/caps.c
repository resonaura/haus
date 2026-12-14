/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* The C header must stay usable from C11 firmware components and the C ABI. */

#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "haus/caps.h"

_Static_assert(HAUS_CAP_HUB_CORE == 1u, "hub.core is code 1");
_Static_assert(HAUS_CAP_MASK_BYTES * 8u > HAUS_CAP_MAX_CODE, "mask covers every code");

static int has(const uint8_t *mask, unsigned code) {
    return (mask[code >> 3] >> (code & 7u)) & 1u;
}

int main(void) {
    static const uint8_t wroom[HAUS_CAP_MASK_BYTES] = HAUS_CAP_DESIGN_NANO_WROOM;
    static const uint8_t mini_h2[HAUS_CAP_MASK_BYTES] = HAUS_CAP_DESIGN_MINI_P4_C5_H2;
    int failures = 0;
    failures += !has(wroom, HAUS_CAP_HUB_CORE);
    failures += has(wroom, HAUS_CAP_CAMERA_LIVE);
    failures += has(wroom, HAUS_CAP_RADIO_BLUETOOTH);
    failures += !has(mini_h2, HAUS_CAP_PROTOCOL_THREAD_BORDER_ROUTER);
    failures += strcmp(HAUS_CAP_SCHEMA, "haus.capabilities.v1") != 0;
    if (failures != 0) {
        fprintf(stderr, "caps.c: %d failures\n", failures);
        return 1;
    }
    printf("caps.c: OK\n");
    return 0;
}
