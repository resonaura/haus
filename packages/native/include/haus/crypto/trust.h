/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Trust domains that keys and authenticated state belong to (snapshots, HBus sessions). */

#pragma once

#define HAUS_TRUST_KEY_BYTES 32U

typedef enum {
    HAUS_DOMAIN_DEV = 1,
    HAUS_DOMAIN_PROD = 2,
} haus_trust_domain_t;
