/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the C++23 network policy and local protocols against the C11 code they
 * replaced (tests/reference/policy.c and protocols.c, linked under ref_* names). The embedded C
 * ABI build, the C++ API (the host registry at the embedded capacity) and the reference run the
 * same seeded inputs; every result and field must match. The Matter admission model is compared
 * on a grid around every threshold. Then the host registry runs past the embedded capacity.
 */

#include "haus/host/protocols.hpp"
#include "haus/protocols.h"
#include "protocols/net.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

extern "C" {
void ref_local_registry_init(haus_local_registry_t *reg);
uint32_t ref_proto_required_cap(haus_local_proto_t proto);
bool ref_local_registry_upsert(haus_local_registry_t *reg, const haus_net_policy_t *policy, uint32_t device_id,
                               haus_local_proto_t proto, const haus_net_addr_t *addr, const char *stable_id);
bool ref_tlv8_validate(const uint8_t *buf, size_t len);
bool ref_tlv8_find(const uint8_t *buf, size_t len, uint8_t tag, const uint8_t **out_val, size_t *out_len);
haus_matter_admission_t ref_matter_controller_evaluate(uint32_t flash_mib, uint32_t psram_mib,
                                                       uint32_t free_internal_kib, uint32_t ota_slot_kib,
                                                       bool ble_commissioning_requested, bool client_only_minimal_stack);
bool ref_matter_controller_admit(uint32_t flash_mib, uint32_t psram_mib, uint32_t free_internal_kib);
}

namespace {

using namespace prototest;
namespace proto = haus::protocols;

bool same(const haus_local_device_t &a, const haus_local_device_t &b) {
    return a.in_use == b.in_use && a.proto == b.proto && a.online == b.online && a.last_on_off == b.last_on_off &&
           a.device_id == b.device_id && prototest::same(a.addr, b.addr) &&
           std::memcmp(a.stable_id, b.stable_id, sizeof a.stable_id) == 0; // bytes past the terminator too
}

/** Registry inserts and updates under random policies, addresses, protocols and ids. */
void registry(uint64_t seed) {
    gSeed = seed;
    gPart = "registry";
    Random rng{seed | 1U};
    haus_local_registry_t a, r;
    std::memset(&a, 0xA5, sizeof a); // init must clear every slot
    std::memset(&r, 0x5A, sizeof r);
    haus_local_registry_init(&a);
    ref_local_registry_init(&r);
    proto::HostRegistry h(HAUS_LOCAL_MAX_DEVICES);
    const haus_net_policy_t p = policy(rng);
    const uint32_t ids = rng.chance(2) ? 16U : HAUS_LOCAL_MAX_DEVICES + 16U; // overflow the table
    for (gStep = 0; gStep < 2000; ++gStep, ++gOps) {
        const uint32_t id = rng.chance(30) ? 0U : 1U + rng.below(ids);
        // Unknown protocols stay within the enum's value range (0..31); skip HAUS_PROTO_ESPHOME (post-oracle extension).
        auto rawKind = static_cast<unsigned>(rng.chance(10) ? rng.below(32) : rng.below(20));
        if (rawKind == static_cast<unsigned>(HAUS_PROTO_ESPHOME)) rawKind = static_cast<unsigned>(HAUS_PROTO_WLED_HTTP);
        const auto kind = static_cast<haus_local_proto_t>(rawKind);
        const haus_net_addr_t addr = address(rng, p.ext_prefix_count > 0U ? p.ext_prefixes[0] : nullptr);
        std::string stable(rng.chance(4) ? rng.below(40) : rng.below(12), 'x');
        for (char &c : stable) c = static_cast<char>('0' + rng.below(40));
        const char *text = rng.chance(30) ? nullptr : stable.c_str();
        const bool ua = haus_local_registry_upsert(&a, &p, id, kind, &addr, text);
        const bool ur = ref_local_registry_upsert(&r, &p, id, kind, &addr, text);
        const bool uh = text != nullptr && proto::upsert(h, p, id, kind, addr, stable);
        check(ua == ur && ua == uh, "upsert");
        check(a.count == r.count && a.count == h.count, "count");
        for (std::size_t i = 0; i < HAUS_LOCAL_MAX_DEVICES; ++i)
            check(same(a.slots[i], r.slots[i]) && same(a.slots[i], h.slots[i]), "slot");
        check(haus_proto_required_cap(kind) == ref_proto_required_cap(kind), "required capability");
    }
    check(!haus_local_registry_upsert(nullptr, &p, 1U, HAUS_PROTO_MQTT, nullptr, "x"), "null registry");
}

/** TLV8 buffers built from items, then cut, padded or corrupted. */
void tlv8(uint64_t seed) {
    gSeed = seed;
    gPart = "tlv8";
    Random rng{seed | 1U};
    for (gStep = 0; gStep < 3000; ++gStep, ++gOps) {
        std::vector<uint8_t> buf;
        for (uint32_t n = rng.below(6); n > 0U; --n) {
            buf.push_back(static_cast<uint8_t>(rng.below(8)));
            const uint32_t length = rng.chance(10) ? 255U : rng.below(20);
            buf.push_back(static_cast<uint8_t>(length));
            for (uint32_t i = 0; i < length; ++i) buf.push_back(rng.byte());
        }
        if (!buf.empty() && rng.chance(3)) buf.resize(rng.below(static_cast<uint32_t>(buf.size()) + 1U));
        if (rng.chance(5)) buf.push_back(rng.byte());
        if (!buf.empty() && rng.chance(5)) buf[rng.below(static_cast<uint32_t>(buf.size()))] = rng.byte();
        const bool nullBuffer = buf.empty() && rng.chance(2); // NULL with a zero or bogus length
        const uint8_t *data = nullBuffer ? nullptr : buf.data();
        const size_t size = nullBuffer && rng.chance(2) ? 3U : buf.size();
        check(haus_tlv8_validate(data, size) == ref_tlv8_validate(data, size), "validate");
        for (uint8_t tag = 0; tag < 9U; ++tag) {
            const uint8_t *va = nullptr, *vr = nullptr;
            size_t la = 99U, lr = 99U;
            const bool fa = haus_tlv8_find(data, size, tag, &va, &la);
            const bool fr = ref_tlv8_find(data, size, tag, &vr, &lr);
            check(fa == fr && va == vr && la == lr, "find");
        }
    }
}

bool same(const haus_matter_admission_t &a, const haus_matter_admission_t &b) {
    return a.mode == b.mode && a.limit_kind == b.limit_kind &&
           a.supports_ble_commissioning == b.supports_ble_commissioning &&
           a.supports_on_network_commissioning == b.supports_on_network_commissioning &&
           a.estimated_peak_ram_kib == b.estimated_peak_ram_kib;
}

/** Every combination of values at and around each threshold. */
void matter() {
    gPart = "matter";
    gStep = 0;
    static constexpr uint32_t kFlash[] = {0, 2, 4, 7, 8, 9, 15, 16, 17, 32, UINT32_MAX};
    static constexpr uint32_t kPsram[] = {0, 1, 2, 3, 8, UINT32_MAX};
    static constexpr uint32_t kFree[] = {0, 127, 128, 129, 209, 210, 211, 259, 260, 261, 512, UINT32_MAX};
    static constexpr uint32_t kSlot[] = {0, 1279, 1280, 1281, 1535, 1536, 1599, 1600, 1601, 1899, 1900, 1901, 4096, UINT32_MAX};
    for (const uint32_t flash : kFlash)
        for (const uint32_t psram : kPsram)
            for (const uint32_t free : kFree) {
                check(haus_matter_controller_admit(flash, psram, free) == ref_matter_controller_admit(flash, psram, free),
                      "admit");
                for (const uint32_t slot : kSlot)
                    for (int mode = 0; mode < 4; ++mode, ++gOps) {
                        const bool ble = (mode & 1) != 0, client = (mode & 2) != 0;
                        check(same(haus_matter_controller_evaluate(flash, psram, free, slot, ble, client),
                                   ref_matter_controller_evaluate(flash, psram, free, slot, ble, client)),
                              "evaluate");
                    }
            }
}

/** The host registry past the embedded capacity. */
void large() {
    gPart = "large";
    const haus_net_policy_t p = haus::net::defaultPolicy();
    proto::HostRegistry h(1000U);
    for (uint32_t id = 1; id <= 1000U; ++id) {
        const auto addr = haus::net::ipv4(10, static_cast<uint8_t>(id >> 8U), static_cast<uint8_t>(id), 1, 80);
        check(proto::upsert(h, p, id, HAUS_PROTO_SHELLY_GEN2, addr, "shelly"), "1000 devices");
    }
    const auto lan = haus::net::ipv4(10, 0, 0, 2, 80);
    check(!proto::upsert(h, p, 1001U, HAUS_PROTO_SHELLY_GEN2, lan, "late") && h.count == 1000U, "full at 1000");
    check(proto::upsert(h, p, 640U, HAUS_PROTO_MQTT, lan, "moved") && h.slots[639].proto == HAUS_PROTO_MQTT,
          "update in a large table");
    proto::HostRegistry tiny(0U);
    check(tiny.slots.size() == 1U, "capacity floor");
}

} // namespace

int main() {
    for (uint64_t seed = 1; seed <= 60; ++seed) {
        const uint64_t s = seed * 0xD1B54A32D192ED03ULL;
        policyPart(s);
        registry(s);
        tlv8(s);
    }
    matter();
    large();
    std::printf("protocols differential passed: %llu operations; C ABI == C++ == C11 (policy, format, registry, "
                "TLV8, Matter admission grid); large host OK\n",
                static_cast<unsigned long long>(gOps));
    return 0;
}
