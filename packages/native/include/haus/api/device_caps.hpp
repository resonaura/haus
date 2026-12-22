/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Shared device category, capability, and state JSON projection helpers for /api/devices,
 * /api/states, and /api/sync/snapshot. Keeps API and sync projections strictly identical.
 */

#pragma once

#include "haus/api/router.hpp"
#include "haus/matter/caps.hpp"
#include "haus/net/hap/mapping.hpp"

#include <cstdint>

namespace haus::api_detail {

inline bool isMatterDevice(std::uint8_t proto) {
    return proto == HAUS_PROTO_MATTER_WIFI || proto == HAUS_PROTO_MATTER_EXT_THREAD;
}

inline std::uint32_t effectiveMatterCaps(const haus_local_device_t &d, const haus_hub_device_meta_t *m) {
    if (!isMatterDevice(d.proto)) return 0U;
    return (m != nullptr && m->matter_cap_mask != 0U) ? m->matter_cap_mask : matter::kCapOnOff;
}

inline const char *deviceCategory(const haus_local_device_t &d, const haus_hub_device_meta_t *m) {
    if (isMatterDevice(d.proto)) {
        return matter::categoryFor(m != nullptr ? m->matter_device_type : 0U, effectiveMatterCaps(d, m));
    }
    if (d.proto == HAUS_PROTO_HAP_IP && m != nullptr && m->hap_bindings != nullptr) {
        return hap_map::categoryName(m->hap_bindings->category);
    }
    if (d.proto == HAUS_PROTO_ESPHOME && m != nullptr && m->esphome_binding != nullptr) {
        if (m->esphome_binding->is_foxyir && (m->esphome_binding->cap_mask & (matter::kCapIrTx | matter::kCapIrRx)) != 0U)
            return "remote";
        if (m->esphome_binding->entity_kind == HAUS_ESPHOME_ENT_BUTTON) return "button";
        if (m->esphome_binding->entity_kind == HAUS_ESPHOME_ENT_LOCK) return "lock";
        return matter::categoryFor(0U, m->esphome_binding->cap_mask);
    }
    if (d.proto == HAUS_PROTO_WLED_HTTP || d.proto == HAUS_PROTO_GOVEE_LAN) return "light";
    if (d.proto == HAUS_PROTO_HOMEWIZARD) return "sensor";
    return "switch";
}

inline std::uint32_t effectiveCapsFor(const haus_local_device_t &d, const haus_hub_device_meta_t *m) {
    if (isMatterDevice(d.proto)) return effectiveMatterCaps(d, m);
    if (d.proto == HAUS_PROTO_HAP_IP && m != nullptr && m->hap_bindings != nullptr) return m->hap_bindings->cap_mask;
    if (d.proto == HAUS_PROTO_MQTT && m != nullptr && m->mqtt_topics != nullptr && m->mqtt_topics->cap_mask != 0U)
        return m->mqtt_topics->cap_mask;
    if (d.proto == HAUS_PROTO_ESPHOME && m != nullptr && m->esphome_binding != nullptr && m->esphome_binding->cap_mask != 0U)
        return m->esphome_binding->cap_mask;
    return matter::kCapOnOff | (d.proto == HAUS_PROTO_WLED_HTTP ? matter::kCapLevel : 0U);
}

inline std::uint8_t stateSlotForCap(const haus_local_device_t &d, const haus_hub_device_meta_t *m,
                                    std::uint32_t caps, std::uint32_t singleCap, std::uint32_t hapCharType = 0U) {
    if (d.proto == HAUS_PROTO_HAP_IP && m != nullptr && m->hap_bindings != nullptr && hapCharType != 0U) {
        const std::uint8_t cnt =
            m->hap_bindings->count <= HAUS_HAP_MAX_BINDINGS ? m->hap_bindings->count : HAUS_HAP_MAX_BINDINGS;
        for (std::uint8_t i = 0U; i < cnt; ++i) {
            if (m->hap_bindings->items[i].char_type == hapCharType &&
                m->hap_bindings->items[i].prop_slot < HAUS_STATE_FIELDS_PER_EP)
                return m->hap_bindings->items[i].prop_slot;
        }
    }
    return matter::propSlotForCap(caps, singleCap);
}

HAUS_API_NOINLINE inline void writeDeviceCapabilities(wire::Text &w, const haus_local_device_t &d,
                                                      const haus_hub_device_meta_t *m) {
    w.put('[');
    bool first = true;
    const auto emit = [&](const char *id, bool writable, const char *extra) {
        if (!first) w.put(',');
        first = false;
        w.text("{\"id\":\"");
        w.text(id);
        w.text("\",\"kind\":\"");
        w.text(id);
        w.text(writable ? "\",\"operations\":[\"read\",\"write\"]" : "\",\"operations\":[\"read\"]");
        if (extra != nullptr) w.text(extra);
        w.put('}');
    };
    if (isMatterDevice(d.proto) || (d.proto == HAUS_PROTO_HAP_IP && m != nullptr && m->hap_bindings != nullptr) ||
        (d.proto == HAUS_PROTO_MQTT && m != nullptr && m->mqtt_topics != nullptr && m->mqtt_topics->cap_mask != 0U) ||
        (d.proto == HAUS_PROTO_ESPHOME && m != nullptr && m->esphome_binding != nullptr && m->esphome_binding->cap_mask != 0U)) {
        struct CapEntry {
            std::uint32_t bit;
            const char *id;
            bool writable;
            const char *extra;
        };
        static constexpr CapEntry kCaps[] = {
            {matter::kCapOnOff, "on_off", true, nullptr},
            {matter::kCapLock, "lock", true, nullptr},
            {matter::kCapLevel, "brightness", true, ",\"minimum\":0,\"maximum\":255"},
            {matter::kCapColorTemp, "color_temp", true, ",\"minimum\":1500,\"maximum\":9000,\"unit\":\"K\""},
            {matter::kCapColorHsv, "color_hsv", true, nullptr},
            {matter::kCapPowerW, "power", false, ",\"unit\":\"W\""},
            {matter::kCapTemp, "temperature", false, ",\"unit\":\"C\""},
            {matter::kCapHumidity, "humidity", false, ",\"unit\":\"%\""},
            {matter::kCapOccupancy, "motion", false, nullptr},
            {matter::kCapContact, "contact", false, nullptr},
            {matter::kCapIlluminance, "illuminance", false, ",\"unit\":\"lux\""},
            {matter::kCapCover, "cover", true, ",\"minimum\":0,\"maximum\":100,\"unit\":\"%\""},
            {matter::kCapThermostat, "thermostat", true, ",\"minimum\":500,\"maximum\":3500,\"unit\":\"cC\""},
            {matter::kCapFan, "fan", true, ",\"minimum\":0,\"maximum\":100,\"unit\":\"%\""},
            {matter::kCapButton, "button", true, nullptr},
            {matter::kCapIrTx, "ir_transmit", true, nullptr},
            {matter::kCapIrRx, "ir_receive", false, nullptr},
        };
        const std::uint32_t caps = effectiveCapsFor(d, m);
        for (const auto &c : kCaps)
            if ((caps & c.bit) != 0U) emit(c.id, c.writable, c.extra);
        w.put(']');
        return;
    }
    emit("on_off", true, nullptr);
    if (d.proto == HAUS_PROTO_WLED_HTTP) emit("brightness", true, ",\"minimum\":0,\"maximum\":255");
    w.put(']');
}

HAUS_API_NOINLINE inline void writeExtraEndpointState(wire::Text &w, bool &f, const haus_hub_t &hub,
                                                      const haus_ep_state_slot_t &s,
                                                      const haus_hub_device_meta_t *meta) {
    if (meta == nullptr) return;
    const haus_local_device_t *dev = nullptr;
    for (const auto &d : hub.devices.slots) {
        if (d.in_use != 0U && d.device_id == s.endpoint_id) {
            dev = &d;
            break;
        }
    }
    if (dev == nullptr) return;
    std::uint32_t caps = 0U;
    if (isMatterDevice(dev->proto)) caps = effectiveMatterCaps(*dev, meta);
    else if (dev->proto == HAUS_PROTO_HAP_IP && meta->hap_bindings != nullptr) caps = meta->hap_bindings->cap_mask;
    else if (dev->proto == HAUS_PROTO_MQTT && meta->mqtt_topics != nullptr && meta->mqtt_topics->cap_mask != 0U)
        caps = meta->mqtt_topics->cap_mask;
    else if (dev->proto == HAUS_PROTO_ESPHOME && meta->esphome_binding != nullptr && meta->esphome_binding->cap_mask != 0U)
        caps = meta->esphome_binding->cap_mask;
    else return;
    if ((caps & matter::kCapLock) != 0U) {
        kvBool(w, f, "locked", s.reported[stateSlotForCap(*dev, meta, caps, matter::kCapLock, hap_map::kCharLockCur)] != 0);
    }
    if ((caps & matter::kCapColorTemp) != 0U) {
        kvI64(w, f, "colorTempK",
              s.reported[stateSlotForCap(*dev, meta, caps, matter::kCapColorTemp, hap_map::kCharColorTemp)]);
    }
    if ((caps & matter::kCapColorHsv) != 0U) {
        const std::int32_t hsv = s.reported[stateSlotForCap(*dev, meta, caps, matter::kCapColorHsv)];
        kvI64(w, f, "hue", (hsv >> 8) & 0x1FF);
        kvI64(w, f, "saturation", hsv & 0xFF);
    }
    if ((caps & matter::kCapPowerW) != 0U) {
        kvI64(w, f, "powerW", s.reported[stateSlotForCap(*dev, meta, caps, matter::kCapPowerW)]);
    }
    if ((caps & matter::kCapTemp) != 0U) {
        kvI64(w, f, "temperatureCentiC",
              s.reported[stateSlotForCap(*dev, meta, caps, matter::kCapTemp, hap_map::kCharCurrentTemp)]);
    }
    if ((caps & matter::kCapHumidity) != 0U) {
        kvI64(w, f, "humidityCentiPct",
              s.reported[stateSlotForCap(*dev, meta, caps, matter::kCapHumidity, hap_map::kCharCurrentHumidity)]);
    }
    if ((caps & matter::kCapOccupancy) != 0U) {
        kvBool(w, f, "motion",
               s.reported[stateSlotForCap(*dev, meta, caps, matter::kCapOccupancy, hap_map::kCharMotion)] != 0);
    }
    if ((caps & matter::kCapContact) != 0U) {
        kvBool(w, f, "contact",
               s.reported[stateSlotForCap(*dev, meta, caps, matter::kCapContact, hap_map::kCharContact)] != 0);
    }
    if ((caps & matter::kCapIlluminance) != 0U) {
        kvI64(w, f, "illuminance", s.reported[stateSlotForCap(*dev, meta, caps, matter::kCapIlluminance)]);
    }
    if ((caps & matter::kCapCover) != 0U) {
        kvI64(w, f, "position",
              s.reported[stateSlotForCap(*dev, meta, caps, matter::kCapCover, hap_map::kCharCurPosition)]);
    }
    if ((caps & matter::kCapThermostat) != 0U) {
        kvI64(w, f, "localTempCentiC", s.reported[0]);
        kvI64(w, f, "targetTempCentiC", s.reported[1]);
        kvI64(w, f, "hvacMode", s.reported[2]);
    }
    if ((caps & matter::kCapFan) != 0U) {
        kvI64(w, f, "fanMode", s.reported[0]);
        kvI64(w, f, "fanSpeed", s.reported[1]);
    }
}

} // namespace haus::api_detail
