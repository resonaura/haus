/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Device admission of the native core, generic over the registry (embedded or host profile). */

#pragma once

#include "haus/camera.hpp"
#include "haus/protocols.hpp"
#include "haus/runtime/admission.h"

#include <cstdint>
#include <span>
#include <string_view>

namespace haus::runtime {

using Design = std::span<const std::uint8_t, HAUS_CAP_MASK_BYTES>;

constexpr bool serves(Design design, unsigned code) {
    return code <= HAUS_CAP_MAX_CODE && ((design[code >> 3U] >> (code & 7U)) & 1U) != 0U;
}

constexpr std::uint32_t cameraRefusal(Design design, const haus_camera_evidence_t &evidence) {
    if (serves(design, HAUS_CAP_CAMERA_LIVE)) return 0U;
    return camera::classify(evidence);
}

/**
 * Upserts a device after camera admission; `evidence` null when none was gathered yet. The
 * refusal signals are returned through `signals` either way.
 */
template <protocols::Registry R>
constexpr haus_admit_result_t admit(R &registry, const haus_net_policy_t &policy, Design design, std::uint32_t device,
                                    haus_local_proto_t proto, const haus_net_addr_t &addr, std::string_view stableId,
                                    const haus_camera_evidence_t *evidence, std::uint32_t &signals) {
    signals = evidence != nullptr ? cameraRefusal(design, *evidence) : 0U;
    if (signals != 0U) return HAUS_ADMIT_CAMERA_REFUSED;
    return protocols::upsert(registry, policy, device, proto, addr, stableId) ? HAUS_ADMIT_OK : HAUS_ADMIT_INVALID;
}

constexpr bool advertAdmissible(Design design, const char *serviceType, const char *dt, const char *ci) {
    if (serves(design, HAUS_CAP_CAMERA_LIVE)) return true;
    return camera::classifyAdvert(serviceType, dt, ci) == 0U;
}

} // namespace haus::runtime
