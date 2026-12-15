/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of the camera classifier (haus/camera.h) over haus/camera.hpp. */

#include "haus/camera.hpp"
#include "haus/camera_vectors.h"

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string_view>

namespace {

namespace camera = haus::camera;

constexpr haus_camera_vector_t kVectors[] = HAUS_CAMERA_VECTORS;
constexpr haus_camera_advert_vector_t kAdverts[] = HAUS_CAMERA_ADVERT_VECTORS;
static_assert(std::size(kVectors) == HAUS_CAMERA_VECTOR_COUNT && std::size(kAdverts) == HAUS_CAMERA_ADVERT_VECTOR_COUNT);

/** The vectors packages/core/test/capabilities/camera.test.ts runs, classified at compile time. */
consteval bool vectorsAgree() {
    for (const haus_camera_vector_t &v : kVectors) {
        const haus_camera_evidence_t ev{v.matter_device_types, v.matter_device_type_count, v.matter_clusters,
                                        v.matter_cluster_count, v.homekit_category, v.hap_services,
                                        v.hap_service_count, v.service_types, v.service_type_count,
                                        v.platforms, v.platform_count};
        if (camera::classify(ev) != v.signals) return false;
    }
    for (const haus_camera_advert_vector_t &v : kAdverts)
        if ((camera::classifyAdvert(v.service_type, v.dt, v.ci) != 0U) != (v.camera != 0)) return false;
    return true;
}
static_assert(vectorsAgree(), "the classifier agrees with the TypeScript twin on every shared vector");

static_assert(camera::hapServiceCode("00000110-0000-1000-8000-0026bb765291") == 0x110U &&
              camera::hapServiceCode(" 204-0000-1000-8000-0026BB765291\t") == 0x204U &&
              !camera::hapServiceCode("123456789") && !camera::hapServiceCode("-0000-1000-8000-0026BB765291") &&
              !camera::hapServiceCode("") && !camera::hapServiceCode("11g") && camera::hapServiceCode("FFFFFFFF") == 0xFFFFFFFFU);
static_assert(camera::txtNumber(" 4294967295 ") == 4294967295U && !camera::txtNumber("4294967296") &&
              !camera::txtNumber("99999999999") && !camera::txtNumber("") && !camera::txtNumber("1 2") &&
              camera::txtNumber("0000000017") == 17U);
static_assert(camera::serviceTypeIs(" _RTSP._tcp.local.. ", "_rtsp._tcp") && camera::serviceTypeIs("_rtsp._tcp", "_rtsp._tcp") &&
              !camera::serviceTypeIs("_rtsp._tcp.lan", "_rtsp._tcp") && !camera::serviceTypeIs("x_rtsp._tcp", "_rtsp._tcp") &&
              camera::serviceTypeIs(".local", "") && !camera::serviceTypeIs("_rtsp._tcp .", "_rtsp._tcp"));
static_assert(camera::nameIs(" CAMERA\n", "camera") && !camera::nameIs("cameras", "camera") &&
              !camera::nameIs("camer", "camera") && !camera::nameIs("camera.", "camera") &&
              camera::nameIs("ZOOM", "zoom") && !camera::nameIs("zoom", "ZOOM") &&
              !camera::nameIs("camera", std::string_view{"camera"}.substr(0, 5)));

static_assert([] {
    // A list without its pointer, and null entries, count as absent.
    const char *const services[] = {nullptr, "110"};
    haus_camera_evidence_t ev{nullptr, 3U, nullptr, 2U, -1, services, 2U, nullptr, 0U, nullptr, 0U};
    if (camera::classify(ev) != HAUS_CAMERA_SIGNAL_HAP_SERVICE) return false;
    ev.homekit_category = 17;
    return camera::classify(ev) == (HAUS_CAMERA_SIGNAL_HAP_SERVICE | HAUS_CAMERA_SIGNAL_HOMEKIT_CATEGORY) &&
           camera::classifyAdvert("_hap._tcp", nullptr, "2147483665") == 0U &&
           camera::classifyAdvert("_hap._udp.local.", nullptr, "18") == HAUS_CAMERA_SIGNAL_HOMEKIT_CATEGORY &&
           camera::classifyAdvert("_matterc._udp", "322", "18") == HAUS_CAMERA_SIGNAL_MATTER_DEVICE_TYPE &&
           camera::classifyAdvert(nullptr, "322", "18") == 0U;
}(), "absent evidence is ignored; TXT values count only for their own protocol");

} // namespace

extern "C" {

bool haus_camera_service_type_is(const char *type, const char *want) {
    return type != nullptr && want != nullptr && camera::serviceTypeIs(type, want);
}

bool haus_camera_name_is(const char *name, const char *want) {
    return name != nullptr && want != nullptr && camera::nameIs(name, want);
}

bool haus_camera_hap_service_code(const char *s, uint32_t *out) {
    if (out == nullptr || s == nullptr) return false;
    const std::optional<uint32_t> code = camera::hapServiceCode(s);
    if (code) *out = *code;
    return code.has_value();
}

bool haus_camera_txt_number(const char *s, uint32_t *out) {
    if (out == nullptr || s == nullptr) return false;
    const std::optional<uint32_t> n = camera::txtNumber(s);
    if (n) *out = *n;
    return n.has_value();
}

uint32_t haus_camera_classify(const haus_camera_evidence_t *ev) { return ev != nullptr ? camera::classify(*ev) : 0U; }

uint32_t haus_camera_classify_advert(const char *service_type, const char *dt, const char *ci) {
    return camera::classifyAdvert(service_type, dt, ci);
}

} // extern "C"
