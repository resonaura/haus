/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the HAP controller (src/hap) against the retired C11 client, both run
 * against one loopback accessory (tests/hap/accessory.hpp) on real sockets. Where they differ,
 * the case says which answer is the corrected one and counts it; what only the core does is
 * checked against the accessory's own state.
 */

#include "hap/faults.hpp"

int main() {
    using namespace hapt;
    Tally t;
    plainPath(t);
    database(t);
    pairingsAdmin(t);
    records(t);
    setupFaults(t);
    sessionFaults(t);
    refusals(t);
    const auto &c = t.corrections;
    std::printf("hap differential passed: %u outcomes agree with the old client, %u checks of what only the core "
                "does (database, notifications, pairing management, records, advertisements, policy). "
                "Corrections: %u short B, %u hardware-authentication method, %u other identifier, %u NUL-cut "
                "identifier, %u notification before an answer, %u chunked answer, %u answer across frames, %u "
                "207 status, %u injected value, %u oversize frame\n",
                t.agree, t.features, c.shortB, c.method, c.otherId, c.nulId, c.eventFirst, c.chunked, c.frames,
                c.status207, c.injection, c.oversize);
    return 0;
}
