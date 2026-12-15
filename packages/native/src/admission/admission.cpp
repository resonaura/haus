/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of device admission (haus/runtime/admission.h) over haus/runtime/admission.hpp. */

#include "haus/runtime/admission.hpp"

#include <array>
#include <cstdint>
#include <cstring>
#include <string_view>

namespace {

namespace runtime = haus::runtime;
using runtime::Design;

constexpr std::array<std::array<std::uint8_t, HAUS_CAP_MASK_BYTES>, 6> kEmbedded = {{
    HAUS_CAP_DESIGN_NANO_WROOM,
    HAUS_CAP_DESIGN_NANO_S3,
    HAUS_CAP_DESIGN_MINI_P4_C5,
    HAUS_CAP_DESIGN_MINI_P4_C6,
    HAUS_CAP_DESIGN_MINI_P4_C5_H2,
    HAUS_CAP_DESIGN_MINI_P4_C6_H2,
}};

static_assert([] {
    for (const auto &mask : kEmbedded)
        if (runtime::serves(mask, HAUS_CAP_CAMERA_LIVE) || !runtime::serves(mask, HAUS_CAP_HUB_CORE)) return false;
    return true;
}(), "no embedded design serves camera.live; every one serves hub.core");

static_assert([] {
    std::array<std::uint8_t, HAUS_CAP_MASK_BYTES> all{};
    all.fill(0xFFU);
    const std::uint32_t doorbell[] = {HAUS_CAMERA_MATTER_DT_VIDEO_DOORBELL};
    const haus_camera_evidence_t ev{doorbell, 1U, nullptr, 0U, -1, nullptr, 0U, nullptr, 0U, nullptr, 0U};
    return runtime::cameraRefusal(kEmbedded[0], ev) == HAUS_CAMERA_SIGNAL_MATTER_DEVICE_TYPE &&
           runtime::cameraRefusal(all, ev) == 0U && !runtime::serves(all, HAUS_CAP_MAX_CODE + 1U) &&
           runtime::serves(all, HAUS_CAP_MAX_CODE) && runtime::advertAdmissible(all, "_rtsp._tcp", nullptr, nullptr) &&
           !runtime::advertAdmissible(kEmbedded[1], "_rtsp._tcp.local.", nullptr, nullptr) &&
           runtime::advertAdmissible(kEmbedded[1], "_matterc._udp", "257", nullptr);
}(), "a design that serves camera.live admits cameras; codes past the registry are never served");

static_assert([] {
    haus_local_registry_t reg{};
    haus_net_policy_t policy = haus::net::defaultPolicy();
    policy.allowed_caps = HAUS_NET_CAP_MATTER; // HAP denied
    const haus_net_addr_t addr = haus::net::ipv4(192U, 168U, 1U, 60U, 5540U);
    const std::uint32_t light[] = {0x0101U};
    const std::uint32_t streams[] = {0x0006U, HAUS_CAMERA_MATTER_CLUSTER_CAMERA_AV_STREAM_MANAGEMENT};
    const haus_camera_evidence_t disguised{light, 1U, streams, 2U, -1, nullptr, 0U, nullptr, 0U, nullptr, 0U};
    const haus_camera_evidence_t plain{light, 1U, nullptr, 0U, -1, nullptr, 0U, nullptr, 0U, nullptr, 0U};
    std::uint32_t signals = 7U;
    if (runtime::admit(reg, policy, kEmbedded[0], 1U, HAUS_PROTO_MATTER_WIFI, addr, "m-1", &disguised, signals) !=
            HAUS_ADMIT_CAMERA_REFUSED ||
        signals != HAUS_CAMERA_SIGNAL_MATTER_CLUSTER || reg.count != 0U)
        return false;
    if (runtime::admit(reg, policy, kEmbedded[0], 2U, HAUS_PROTO_MATTER_WIFI, addr, "m-2", &plain, signals) !=
            HAUS_ADMIT_OK ||
        signals != 0U || reg.count != 1U)
        return false;
    // Without evidence the gate cannot refuse; the upsert still applies the network policy.
    return runtime::admit(reg, policy, kEmbedded[0], 3U, HAUS_PROTO_HAP_IP, addr, "h-3", nullptr, signals) ==
               HAUS_ADMIT_INVALID &&
           reg.count == 1U;
}(), "a light exposing camera stream clusters is refused before it reaches the registry");

} // namespace

extern "C" {

bool haus_design_serves(const std::uint8_t *design_mask, unsigned code) {
    return design_mask != nullptr && runtime::serves(Design{design_mask, HAUS_CAP_MASK_BYTES}, code);
}

uint32_t haus_camera_refusal(const std::uint8_t *design_mask, const haus_camera_evidence_t *evidence) {
    if (evidence == nullptr) return 0U;
    // Without a mask nothing is served, so every camera signal refuses.
    if (design_mask == nullptr) return haus::camera::classify(*evidence);
    return runtime::cameraRefusal(Design{design_mask, HAUS_CAP_MASK_BYTES}, *evidence);
}

haus_admit_result_t haus_local_registry_admit(haus_local_registry_t *reg, const haus_net_policy_t *policy,
                                              const std::uint8_t *design_mask, std::uint32_t device_id,
                                              haus_local_proto_t proto, const haus_net_addr_t *addr,
                                              const char *stable_id, const haus_camera_evidence_t *evidence,
                                              std::uint32_t *signals_out) {
    std::uint32_t signals = haus_camera_refusal(design_mask, evidence);
    if (signals_out != nullptr) *signals_out = signals;
    if (design_mask == nullptr) return HAUS_ADMIT_INVALID;
    if (signals != 0U) return HAUS_ADMIT_CAMERA_REFUSED;
    if (reg == nullptr || policy == nullptr || addr == nullptr || stable_id == nullptr) return HAUS_ADMIT_INVALID;
    return runtime::admit(*reg, *policy, Design{design_mask, HAUS_CAP_MASK_BYTES}, device_id, proto, *addr,
                          std::string_view{stable_id, std::strlen(stable_id)}, nullptr, signals);
}

bool haus_advert_admissible(const std::uint8_t *design_mask, const char *service_type, const char *dt, const char *ci) {
    if (design_mask == nullptr) return haus::camera::classifyAdvert(service_type, dt, ci) == 0U;
    return runtime::advertAdmissible(Design{design_mask, HAUS_CAP_MASK_BYTES}, service_type, dt, ci);
}

} // extern "C"
