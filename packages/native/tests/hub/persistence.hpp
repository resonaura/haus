/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

#include "haus/runtime/hub.h"
#include "haus/platform/entropy.h"
#include <array>

#include <algorithm>
#include <cassert>
#include <cstring>
#include <span>

namespace haus::test_persistence {

inline void verifyConfigFlashFailure(haus_hub_t &hub) {
    constexpr std::uint32_t id = 33U;
    haus_hub_group_t group{};
    std::strcpy(group.group_id, "storage-test");
    std::strcpy(group.name, "Group");
    group.member_count = 1U;
    group.member_ids[0] = 1U;
    haus_hub_schedule_t schedule{};
    schedule.schedule_id = id;
    schedule.enabled = 1U;
    schedule.hour = 8U;
    schedule.minute = 15U;
    schedule.endpoint_id = 1U;
    schedule.command_id = HAUS_CMD_SET_ON_OFF;
    haus_scene_t scene{};
    scene.scene_id = id;
    scene.action_count = 1U;
    scene.actions[0] = {1U, HAUS_CMD_SET_ON_OFF, 1U, 1};
    haus_rule_t rule{};
    rule.rule_id = id;
    rule.enabled = 1U;
    rule.trigger_count = 1U;
    rule.triggers[0].kind = HAUS_TRIG_EVENT;
    rule.triggers[0].u.event.event_type_id = 1U;
    rule.step_count = 1U;
    rule.steps[0].kind = HAUS_STEP_SCENE;
    rule.steps[0].u.scene_id = id;

    assert(haus_hub_room_upsert(&hub, "storage-test", "Room"));
    assert(haus_hub_group_upsert(&hub, &group));
    assert(haus_hub_schedule_upsert(&hub, &schedule));
    assert(haus_hub_scene_upsert(&hub, &scene));
    assert(haus_hub_rule_upsert(&hub, &rule));
    const auto room = std::ranges::find_if(std::span(hub.rooms, HAUS_HUB_MAX_ROOMS), [](const auto &r) {
        return r.in_use && std::strcmp(r.room_id, "storage-test") == 0;
    });
    const auto gr = std::ranges::find_if(std::span(hub.groups, HAUS_HUB_MAX_GROUPS), [](const auto &g) {
        return g.in_use && std::strcmp(g.group_id, "storage-test") == 0;
    });
    const auto sch = std::ranges::find_if(std::span(hub.schedules, HAUS_HUB_MAX_SCHEDULES), [](const auto &s) {
        return s.in_use && s.schedule_id == id;
    });
    const auto sc = std::ranges::find_if(hub.automations.scenes, [](const auto &s) { return s.scene_id == id; });
    const auto au = std::ranges::find_if(hub.automations.rules, [](const auto &r) { return r.in_use && r.rule_id == id; });

    auto broker = haus_addr_ipv4(127U, 0U, 0U, 1U, 1U);
    std::array<std::uint8_t, 17> ephemeral{};
    assert(haus_platform_entropy(ephemeral.data(), 16U));
    for (unsigned i = 0; i < 16U; ++i) ephemeral[i] = 'a' + (ephemeral[i] % 26);
    assert(haus_hub_mqtt_configure(&hub, &broker, "local", reinterpret_cast<char *>(ephemeral.data()), "first"));
    // Legacy paired records must still load and migrate on a same-broker edit.
    std::array<std::uint8_t, 156> buf{};
    std::size_t n{};
    const auto read = [&]() {
        assert(haus_domain_get(&hub.store, HAUS_REC_INTEGRATION, "mqtt", buf.data(), buf.size(), &n, nullptr) ==
               HAUS_STORE_OK && n == buf.size());
    };
    read();
    buf[1] = 0;
    assert(haus_domain_put(&hub.store, HAUS_REC_INTEGRATION, "mqtt", buf.data(), 92U, false, nullptr) == HAUS_STORE_OK);
    assert(haus_domain_put(&hub.store, HAUS_REC_CREDENTIAL, "mqtt", ephemeral.data(), 16U, true, nullptr) == HAUS_STORE_OK);
    assert(haus_hub_mqtt_configure(&hub, &broker, "local", nullptr, "second"));
    read();
    assert(!std::memcmp(buf.data() + 92, ephemeral.data(), ephemeral.size()));
    broker.port = 2U;
    // Each mutation receives a real failed NOR write through the store interface.
    const auto write = hub.store.flash.write;
    hub.store.flash.write = [](void *, std::uint32_t, const std::uint8_t *, std::size_t) { return false; };
    assert(!haus_hub_mqtt_configure(&hub, &broker, "local", nullptr, "changed"));
    assert(hub.mqtt_cfg.broker.port == 1U && !std::strcmp(hub.mqtt_cfg.topic_prefix, "second"));
    const auto cursor = hub.journal.stats.acked_seq;
    assert(!haus_hub_journal_ack(&hub, hub.journal.stats.head_seq, "rejected", 9U));
    assert(hub.journal.stats.acked_seq == cursor && hub.history_ack_gen == 0U);
    std::strcpy(group.name, "Changed group");
    schedule.hour = 9U;
    scene.actions[0].arg_i32 = 0;
    rule.enabled = 0U;
    const auto *meta = haus_hub_device_meta(&hub, 1U);
    assert(meta);
    const auto previous = *meta;
    assert(!haus_hub_device_update(&hub, 1U, "Uncommitted", "other"));
    assert(!haus_hub_device_remove(&hub, 1U));
    assert(haus_hub_device_meta(&hub, 1U) == meta && meta->config_seq == previous.config_seq);
    assert(!std::strcmp(meta->name, previous.name) && !std::strcmp(meta->room_id, previous.room_id));
    assert(!haus_hub_room_upsert(&hub, "storage-test", "Changed room"));
    assert(!haus_hub_group_upsert(&hub, &group));
    assert(!haus_hub_schedule_upsert(&hub, &schedule));
    assert(!haus_hub_scene_upsert(&hub, &scene));
    assert(!haus_hub_rule_upsert(&hub, &rule));
    assert(!haus_hub_room_delete(&hub, "storage-test"));
    assert(!haus_hub_group_delete(&hub, "storage-test"));
    assert(!haus_hub_schedule_delete(&hub, id));
    assert(!haus_hub_scene_delete(&hub, id));
    assert(!haus_hub_rule_delete(&hub, id));
    hub.store.flash.write = write;
    assert(haus_hub_mqtt_configure(&hub, &broker, "local", nullptr, "changed"));
    read();
    assert(buf[1] == 1U && buf[92] == 0U);

    assert(room->in_use && std::strcmp(room->name, "Room") == 0);
    assert(gr->in_use && std::strcmp(gr->name, "Group") == 0);
    assert(sch->in_use && sch->hour == 8U);
    assert(sc->scene_id == id && sc->actions[0].arg_i32 == 1);
    assert(au->in_use && au->enabled == 1U);
    assert(haus_hub_rule_delete(&hub, id));
    assert(haus_hub_scene_delete(&hub, id));
    assert(haus_hub_schedule_delete(&hub, id));
    assert(haus_hub_group_delete(&hub, "storage-test"));
    assert(haus_hub_room_delete(&hub, "storage-test"));
}

inline void verifyRecoveredSchedule(haus_hub_t &hub) {
    assert(hub.mqtt_cfg.broker.port == 2U && !std::strcmp(hub.mqtt_cfg.topic_prefix, "changed"));
    const auto accepted = hub.exec->stats.accepted;
    const auto at = hub.clock.mono_ms;
    assert(haus_clock_sync_wall(&hub.clock, HAUS_MIN_TRUSTED_UTC_S + 7LL * 3600LL + 30LL * 60LL));
    assert(haus_hub_tick(&hub, at, 0U) > 0U);
    assert(hub.exec->stats.accepted == accepted + 1U);
}

} // namespace haus::test_persistence
