/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include <array>
#include <cstdio>
#include <string_view>

#include "haus/caps.hpp"

using haus::caps::Capability;
using haus::caps::Mask;

// Compile-time contract: names, codes and design masks agree with the registry.
static_assert(haus::caps::from_name("hub.core") == Capability::HubCore);
static_assert(haus::caps::from_name("protocol.matter.controller") ==
              Capability::ProtocolMatterController);
static_assert(!haus::caps::from_name("no.such.capability").has_value());
static_assert(haus::caps::code(Capability::HubCore) == 1);
static_assert(haus::caps::from_code(haus::caps::code(Capability::CameraLive)) ==
              Capability::CameraLive);
static_assert(!haus::caps::from_code(0).has_value());
static_assert(haus::caps::kMaskBytes * 8 > haus::caps::kMaxCode);
static_assert(haus::caps::info(Capability::CameraNvr)->weight == haus::caps::Weight::Media);

static_assert(haus::caps::kDesign_nano_wroom.test(Capability::HubCore));
static_assert(haus::caps::kDesign_nano_wroom.test(Capability::ProtocolHomekitIp));
static_assert(!haus::caps::kDesign_nano_wroom.test(Capability::CameraLive));
static_assert(!haus::caps::kDesign_nano_wroom.test(Capability::RadioBluetooth));
static_assert(!haus::caps::kDesign_nano_wroom.test(Capability::ProtocolHomekitBle));
static_assert(!haus::caps::kDesign_nano_wroom.test(Capability::IntegrationKitsuneWasm));
static_assert(haus::caps::kDesign_nano_s3.test(Capability::IntegrationKitsuneWasm));
static_assert(!haus::caps::kDesign_mini_p4_c5.test(Capability::ProtocolZigbee));
static_assert(haus::caps::kDesign_mini_p4_c5_h2.test(Capability::ProtocolZigbee));
static_assert(haus::caps::kDesign_mini_p4_c5_h2.test(Capability::ProtocolHomekitBle));

namespace {

int failures = 0;

void expect(bool condition, const char *what) {
    if (!condition) {
        std::fprintf(stderr, "FAIL: %s\n", what);
        ++failures;
    }
}

} // namespace

int main() {
    Mask runtime;
    runtime.set(Capability::HubCore);
    runtime.set(Capability::CameraLive);
    const Mask allowed = runtime & haus::caps::kDesign_nano_wroom;
    expect(allowed.test(Capability::HubCore), "design mask keeps hub.core");
    expect(!allowed.test(Capability::CameraLive), "design mask drops camera.live on WROOM");

    runtime.reset(Capability::HubCore);
    expect(!runtime.test(Capability::HubCore), "reset clears a bit");

    std::array<char, haus::caps::kMaskBytes * 2> hex{};
    Mask one;
    one.set(Capability::HubCore);
    expect(one.to_hex(hex), "to_hex fits exact buffer");
    expect(std::string_view(hex.data(), 2) == "02", "code 1 is bit 1 of byte 0");
    std::array<char, 3> small{};
    expect(!one.to_hex(small), "to_hex refuses a short buffer");

    for (const auto &entry : haus::caps::kRegistry) {
        expect(haus::caps::from_name(entry.name) == entry.id, "every name round-trips");
    }

    if (failures == 0) std::printf("caps.cpp: %zu capabilities OK\n", haus::caps::kRegistry.size());
    return failures == 0 ? 0 : 1;
}
