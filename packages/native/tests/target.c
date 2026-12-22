/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Target configuration regression test. Built like a native unit inside an ESP-IDF image:
 * ESP_PLATFORM defined, the target only in sdkconfig.h (tests/target/sdkconfig.h), and the
 * native headers included before anything else. Each header must pull in the configuration
 * itself, so every capacity resolves to its ESP32 value, as it does in firmware sources that
 * happen to include an ESP-IDF header first. Otherwise the two sides disagree on struct layouts.
 */

#include "haus/automation.h"
#include "haus/protocols.h"
#include "haus/recovery.h"
#include "haus/scheduler.h"
#include "haus/state.h"

#include <stdio.h>

#if !defined(ESP_PLATFORM)
#error "build with -DESP_PLATFORM and -Itests/target"
#endif

_Static_assert(HAUS_MAX_RULES == 96U, "rule engine uses the ESP32 tables");
_Static_assert(HAUS_LOCAL_MAX_DEVICES == 24U, "device registry uses the ESP32 table");
_Static_assert(HAUS_SCHED_TASK_CAP == 16U && HAUS_POLL_TARGET_CAP == 24U, "scheduler uses the ESP32 tables");
_Static_assert(HAUS_STATE_MAX_ENDPOINTS == 24U && HAUS_STATE_FIELDS_PER_EP == 4U, "state cache uses the ESP32 table");
_Static_assert(HAUS_REC_QUEUE_CAP == 24U, "recovery queue uses the ESP32 table");

int main(void) {
    printf("target configuration passed: native headers read sdkconfig.h under ESP_PLATFORM\n");
    return 0;
}
