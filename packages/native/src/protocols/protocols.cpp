/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* C ABI of the local protocols (haus/protocols.h) over haus/protocols.hpp. */

#include "haus/protocols.hpp"

#include <cstring>
#include <string_view>

namespace {

namespace proto = haus::protocols;
namespace net = haus::net;

struct Three {
    haus_local_device_t slots[3]{};
    std::uint32_t count = 0U;
};

static_assert([] {
    const haus_net_policy_t policy = net::defaultPolicy();
    Three r;
    const haus_net_addr_t lan = net::ipv4(192, 168, 1, 20, 80);
    if (!proto::upsert(r, policy, 7U, HAUS_PROTO_WLED_HTTP, lan, "aa:bb:cc:dd:ee:ff")) return false;
    if (proto::upsert(r, policy, 8U, HAUS_PROTO_WLED_HTTP, net::ipv4(8, 8, 8, 8, 80), "x")) return false;
    if (proto::upsert(r, policy, 8U, HAUS_PROTO_NONE, lan, "x") || proto::upsert(r, policy, 0U, HAUS_PROTO_LIFX, lan, "x"))
        return false;
    if (!proto::upsert(r, policy, 7U, HAUS_PROTO_HAP_IP, lan, "0123456789abcdef0123456789")) return false;
    const std::string_view id(r.slots[0].stable_id);
    if (r.count != 1U || r.slots[0].proto != HAUS_PROTO_HAP_IP || id != "0123456789abcdef0123456") return false;
    for (std::uint32_t d = 20; d < 22U; ++d) proto::upsert(r, policy, d, HAUS_PROTO_MQTT, lan, "m");
    return r.count == 3U && !proto::upsert(r, policy, 30U, HAUS_PROTO_MQTT, lan, "m");
}(), "registry: policy-checked insert, update in place, 23-byte ids, bounded");

static_assert([] {
    const std::uint8_t ok[] = {1, 2, 0xAA, 0xBB, 6, 0, 1, 1, 0x7F};
    const auto found = proto::tlv8Find(ok, 1U);
    const auto empty = proto::tlv8Find(ok, 6U);
    const std::uint8_t cut[] = {1, 3, 0xAA, 0xBB};
    const std::uint8_t odd[] = {1, 0, 2};
    return proto::tlv8Valid(ok) && found && found->size() == 2U && (*found)[1] == 0xBBU && empty &&
           empty->empty() && !proto::tlv8Find(ok, 9U) && !proto::tlv8Valid(cut) && !proto::tlv8Valid(odd) &&
           proto::tlv8Valid({}) && !proto::tlv8Find(cut, 1U);
}(), "TLV8: items must fit the buffer exactly; lookup returns the first item");

static_assert([] {
    using proto::evaluate;
    const auto wroom = evaluate(4U, 0U, 150U, 1536U, false, true);
    const auto s3 = evaluate(16U, 8U, 300U, 4096U, true, false);
    return wroom.mode == HAUS_MATTER_MODE_ON_NETWORK_CLIENT && !wroom.supports_ble_commissioning &&
           s3.mode == HAUS_MATTER_MODE_FULL_BLE && s3.supports_ble_commissioning &&
           evaluate(4U, 0U, 150U, 1536U, true, false).limit_kind == HAUS_MATTER_LIMIT_PHYSICAL_FLASH_OTA &&
           evaluate(8U, 0U, 259U, 1900U, true, false).limit_kind == HAUS_MATTER_LIMIT_PHYSICAL_RAM_PEAK &&
           evaluate(8U, 0U, 127U, 1280U, false, true).limit_kind == HAUS_MATTER_LIMIT_PHYSICAL_RAM_PEAK &&
           evaluate(4U, 0U, 300U, 1599U, false, false).limit_kind == HAUS_MATTER_LIMIT_SDK_OVERHEAD &&
           evaluate(4U, 2U, 0U, 1600U, false, false).mode == HAUS_MATTER_MODE_ON_NETWORK_CLIENT &&
           proto::admit(4U, 0U, 128U) && !proto::admit(4U, 0U, 127U) && proto::admit(4U, 1U, 0U);
}(), "Matter admission: flash/OTA, RAM peak and SDK overhead limits");

} // namespace

extern "C" void haus_local_registry_init(haus_local_registry_t *reg) {
    if (reg != nullptr) proto::reset(*reg);
}

extern "C" uint32_t haus_proto_required_cap(haus_local_proto_t p) { return proto::requiredCap(p); }

extern "C" bool haus_local_registry_upsert(haus_local_registry_t *reg, const haus_net_policy_t *policy,
                                           uint32_t device_id, haus_local_proto_t p, const haus_net_addr_t *addr,
                                           const char *stable_id) {
    if (reg == nullptr || policy == nullptr || addr == nullptr || stable_id == nullptr) return false;
    return proto::upsert(*reg, *policy, device_id, p, *addr, std::string_view(stable_id, std::strlen(stable_id)));
}

extern "C" bool haus_tlv8_validate(const uint8_t *buf, size_t len) {
    if (buf == nullptr) return len == 0U;
    return proto::tlv8Valid(std::span<const std::uint8_t>(buf, len));
}

extern "C" bool haus_tlv8_find(const uint8_t *buf, size_t len, uint8_t tag, const uint8_t **out_val,
                               size_t *out_len) {
    if (buf == nullptr || out_val == nullptr || out_len == nullptr) return false; // no buffer, no item
    const auto value = proto::tlv8Find(std::span<const std::uint8_t>(buf, len), tag);
    if (!value) return false;
    *out_val = value->data();
    *out_len = value->size();
    return true;
}

extern "C" haus_matter_admission_t haus_matter_controller_evaluate(uint32_t flash_mib, uint32_t psram_mib,
                                                                   uint32_t free_internal_kib, uint32_t ota_slot_kib,
                                                                   bool ble_commissioning_requested,
                                                                   bool client_only_minimal_stack) {
    return proto::evaluate(flash_mib, psram_mib, free_internal_kib, ota_slot_kib, ble_commissioning_requested,
                           client_only_minimal_stack);
}

extern "C" bool haus_matter_controller_admit(uint32_t flash_mib, uint32_t psram_mib, uint32_t free_internal_kib) {
    return proto::admit(flash_mib, psram_mib, free_internal_kib);
}
