/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "diagnostics.h"
#include <assert.h>
#include <stdio.h>

int main(void) {
    uint8_t input[256] = {HAUS_HEALTH_VERSION, 0xfe, 0, 0, 1};
    uint8_t reply[HAUS_HEALTH_BYTES];
    const uint8_t golden[] = {1, 0xfe, 0, 0, 1, 9, 0x78, 0x56, 0x34, 0x12};
    assert(!haus_health_reply(NULL, 5, 0, 0, reply));
    for (size_t n = 0; n <= sizeof(input); ++n) {
        bool ok = haus_health_reply(input, n, 9, 0x12345678, reply);
        assert(ok == (n == 5));
        if (ok) assert(sizeof(golden) == sizeof(reply) && !memcmp(golden, reply, sizeof(golden)));
    }
    input[0] = 0xff;
    assert(!haus_health_reply(input, 5, 0, 0, reply));
    puts("Nano Hosted health frame passed");
    return 0;
}
