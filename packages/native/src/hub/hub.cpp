/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Autonomous embedded Hub runtime composition (haus/runtime/hub.h).
 * Zero libstdc++/exceptions/RTTI; stack-safe for ESP32 4 KB main task.
 */

#include "haus/runtime/crud.hpp"
#include "haus/runtime/store.hpp"

#include "haus/crypto/secure.hpp"
#include "haus/platform/entropy.h"
#include "haus/wire/le.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>

namespace {

using namespace haus::hub_detail;

void emitLive(haus_hub_t &h, haus_live_event_kind_t kind, std::uint32_t id, const char *detail) {
    if (h.on_live != nullptr) h.on_live(h.live_ctx, kind, id, detail != nullptr ? detail : "");
}

void onAuthPairingNotify(void *ctx, const char *reqId, const char *, const char *, uint64_t) {
    auto *h = static_cast<haus_hub_t *>(ctx);
    if (h != nullptr) emitLive(*h, HAUS_LIVE_PAIRING_REQ, 0U, reqId);
}

bool applyState(haus_hub_t &h, std::uint32_t devId, std::uint16_t propId, std::int32_t val,
                std::uint8_t originKind, std::uint64_t nowMs) {
    auto *slot = haus_state_find_or_alloc(&h.state, devId);
    if (slot == nullptr || propId >= HAUS_STATE_FIELDS_PER_EP) return false;
    const bool had = slot->rev != 0U;
    const std::int32_t prev = slot->reported[propId];
    slot->available = 1U;
    if (auto *meta = findMeta(h, devId)) {
        if (propId < 4U) meta->optimistic_mask &= static_cast<std::uint8_t>(~(1U << propId));
    }
    if (auto *dev = findDevice(h, devId)) {
        dev->online = 1U;
        if (propId == HAUS_PROP_ON_OFF) dev->last_on_off = val != 0 ? 1U : 0U;
    }
    const bool changed = haus_state_apply_field(&h.state, devId, static_cast<std::uint8_t>(propId), val, false, nowMs);
    if (!changed && had) return false;

    std::int64_t wallS = 0;
    (void)haus_clock_wall_utc(&h.clock, &wallS);
    if (h.journal.mounted) {
        (void)haus_journal_append(&h.journal, nowMs, wallS > 0 ? static_cast<std::uint32_t>(wallS) : 0U, devId, propId,
                                  propId == HAUS_PROP_ON_OFF ? 1U : 2U, originKind, val, nullptr);
    }
    emitLive(h, HAUS_LIVE_STATE_DELTA, devId, propId == HAUS_PROP_ON_OFF ? (val != 0 ? "on" : "off") : "val");
    if (had && prev != val) {
        ++h.next_trigger_seq;
        const std::uint32_t fired =
            haus_auto_dispatch_state(&h.automations, devId, propId, prev, val, h.next_trigger_seq);
        if (fired > 0U) emitLive(h, HAUS_LIVE_AUTOMATION_RUN, devId, "triggered");
    }
    return true;
}

bool hubReadState(void *ctx, uint32_t ep, uint16_t prop, int32_t *out) {
    auto *h = static_cast<haus_hub_t *>(ctx);
    if (h == nullptr || out == nullptr || prop >= HAUS_STATE_FIELDS_PER_EP) return false;
    for (const auto &s : h->state.slots) {
        if (s.in_use != 0U && s.endpoint_id == ep) {
            *out = s.reported[prop];
            return true;
        }
    }
    if (prop == HAUS_PROP_ON_OFF) {
        if (const auto *d = findDevice(*h, ep)) {
            *out = d->last_on_off;
            return true;
        }
    }
    return false;
}

haus_cmd_result_t hubDispatchCmd(void *ctx, uint64_t, const haus_device_cmd_t *cmd) {
    auto *h = static_cast<haus_hub_t *>(ctx);
    if (h == nullptr || cmd == nullptr) return HAUS_CMD_FAILED;
    return haus_hub_device_command(h, cmd->endpoint_id, cmd->command_id, cmd->arg_i32, h->clock.mono_ms);
}

bool onReconnectPoll(void *ctx, uint32_t endpointId) {
    auto *h = static_cast<haus_hub_t *>(ctx);
    return h != nullptr && haus_hub_poll_device(h, endpointId, h->clock.mono_ms);
}

} // namespace

extern "C" {

bool haus_hub_boot(haus_hub_t *hub, const haus_hub_config_t *cfg, uint64_t now_ms) {
    if (hub == nullptr || cfg == nullptr) return false;
    std::memset(hub, 0, sizeof *hub);
    hub->boot_mono_ms = now_ms;
    hub->next_device_id = 1U;
    hub->caps_rev = 1U;
    hub->nvs_encrypted = cfg->nvs_encrypted;
    hub->trust_domain = cfg->trust_domain;
    hub->matter = cfg->matter;
    hub->on_live = cfg->on_live;
    hub->live_ctx = cfg->live_ctx;
    hub->caps = haus_target_capabilities(cfg->nvs_encrypted);

    haus_diag_init(&hub->diag);
    haus_clock_init(&hub->clock, now_ms, nullptr);
    haus_net_policy_default(&hub->policy);
    hub->policy.allow_loopback = cfg->allow_loopback;
    haus_local_registry_init(&hub->devices);
    haus_state_cache_init(&hub->state);
    haus_net_scheduler_init(&hub->sched);
    haus_mqtt_init(&hub->mqtt, 60U);

    if (cfg->domain_flash.read != nullptr &&
        haus_domain_mount(&hub->store, cfg->domain_flash, cfg->trust_domain, cfg->storage_key) != HAUS_STORE_OK)
        return false;

    std::uint8_t bootBuf[4]{};
    std::size_t blen = 0U;
    if (hub->store.mounted &&
        haus_domain_get(&hub->store, HAUS_REC_OTA_STATE, "boot", bootBuf, sizeof bootBuf, &blen, nullptr) ==
            HAUS_STORE_OK &&
        blen == 4U) {
        hub->boot_count = haus::wire::get32(bootBuf, 0U) + 1U;
    } else {
        hub->boot_count = 1U;
    }
    if (hub->store.mounted) {
        haus::wire::put32(bootBuf, 0U, hub->boot_count);
        (void)haus_domain_put(&hub->store, HAUS_REC_OTA_STATE, "boot", bootBuf, sizeof bootBuf, false, nullptr);
    }

    if (cfg->journal_flash.read != nullptr &&
        haus_journal_mount(&hub->journal, cfg->journal_flash, hub->boot_count) != HAUS_STORE_OK)
        return false;

    if (!haus_auth_init(&hub->auth, hub->store.mounted ? &hub->store : nullptr, now_ms)) return false;
    haus_auth_attach_clock(&hub->auth, &hub->clock, hub->boot_count, now_ms);
    hub->auth.on_pairing_notify = onAuthPairingNotify;
    hub->auth.notify_ctx = hub;

    // Seed Wi-Fi recovery PRNG from real platform CSPRNG (remediates deterministic seed finding).
    std::uint32_t seed = 0U;
    if (!haus_platform_entropy(reinterpret_cast<std::uint8_t *>(&seed), sizeof seed) || seed == 0U)
        seed = static_cast<std::uint32_t>(now_ms ^ 0x9e3779b9U);
    haus_wifi_rec_init(&hub->wifi_rec, now_ms, seed, hub->auth.wifi.configured);

    const haus_auto_ports_t ports = {hub, hubReadState, hubDispatchCmd};
    if (!haus_auto_init(&hub->automations, &hub->clock, &hub->diag, ports)) return false;

    loadPersistedDomain(*hub, now_ms);
    (void)haus_cluster_init(&hub->cluster, hub->store.mounted ? &hub->store : nullptr,
                            hub->auth.identity.hub_id, hub->caps.product, hub->caps.design_mask,
                            hub->caps.flash_mib, 128U);
    hub->booted = true;
    return true;
}

void haus_hub_shutdown(haus_hub_t *hub) {
    if (hub == nullptr) return;
    haus_auth_checkpoint_sessions(&hub->auth, hub->clock.mono_ms);
    if (hub->mqtt.connected) haus_mqtt_disconnect(&hub->mqtt);
    haus::crypto::zeroize(std::span<std::uint8_t>(hub->store.auth_key, sizeof hub->store.auth_key));
    haus::crypto::zeroize(std::span<std::uint8_t>(hub->store.enc_key, sizeof hub->store.enc_key));
    haus::crypto::zeroize(std::span<std::uint8_t>(hub->auth.identity.ed_seed, sizeof hub->auth.identity.ed_seed));
    haus::crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(hub->auth.wifi.password),
                                                  sizeof hub->auth.wifi.password));
    haus::crypto::zeroize(std::span<std::uint8_t>(hub->hap_id.seed, sizeof hub->hap_id.seed));
    hub->booted = false;
}

uint32_t haus_hub_tick(haus_hub_t *hub, uint64_t now_ms, size_t max_polls) {
    if (hub == nullptr || !hub->booted) return 0U;
    (void)haus_clock_advance_mono(&hub->clock, now_ms);
    haus_auth_tick(&hub->auth, now_ms);
    (void)haus_cluster_tick(&hub->cluster, now_ms);
    const std::uint32_t autoRuns = haus_auto_tick(&hub->automations);
    (void)haus_net_scheduler_pump(&hub->sched, now_ms, 8U);
    if (haus_wifi_rec_lan_ready(&hub->wifi_rec)) {
        std::size_t exec = 0U, exp = 0U;
        (void)haus_wifi_rec_drain_batch(&hub->wifi_rec, now_ms, 4U, &exec, &exp);
        if (max_polls > 0U) {
            std::array<std::uint32_t, 8> due{};
            const std::size_t lim = max_polls < due.size() ? max_polls : due.size();
            const std::size_t n = haus_poll_collect_due(&hub->sched, now_ms, due.data(), lim);
            for (std::size_t i = 0U; i < n; ++i) (void)haus_hub_poll_device(hub, due[i], now_ms);
        }
        pumpMqtt(*hub, now_ms, applyState);
    }
    return autoRuns;
}

haus_admit_result_t haus_hub_device_add(haus_hub_t *hub, const haus_hub_device_spec_t *spec, uint64_t now_ms,
                                        uint32_t *out_device_id, uint32_t *out_camera_signals) {
    if (hub == nullptr || !hub->booted || spec == nullptr) return HAUS_ADMIT_INVALID;
    const std::uint32_t id = spec->device_id != 0U ? spec->device_id : hub->next_device_id;
    const haus_admit_result_t adm =
        haus_local_registry_admit(&hub->devices, &hub->policy, hub->caps.design_mask, id, spec->proto, &spec->addr,
                                  spec->stable_id, spec->camera_evidence, out_camera_signals);
    if (adm != HAUS_ADMIT_OK) return adm;

    auto *dev = findDevice(*hub, id);
    auto *meta = allocMeta(*hub, id);
    if (dev == nullptr || meta == nullptr) return HAUS_ADMIT_INVALID;
    copyStr(meta->name, sizeof meta->name, spec->name != nullptr ? spec->name : "Device");
    copyStr(meta->room_id, sizeof meta->room_id, spec->room_id);
    meta->channel = spec->channel;
    meta->proto_ver = spec->proto_ver;
    meta->hap_aid = spec->hap_aid;
    meta->hap_iid = spec->hap_iid;
    meta->matter_node_id = spec->matter_node_id;
    copyStr(meta->mqtt_cmd_topic, sizeof meta->mqtt_cmd_topic, spec->mqtt_cmd_topic);
    copyStr(meta->mqtt_state_topic, sizeof meta->mqtt_state_topic, spec->mqtt_state_topic);
    meta->has_credential = spec->credential != nullptr && spec->credential_len > 0U;

    if (id >= hub->next_device_id) hub->next_device_id = id + 1U;
    if (hub->store.mounted) {
        char key[24];
        makeIdKey(key, "dev:", id);
        std::array<std::uint8_t, kDevRecBytes> enc{};
        encodeDevice(*dev, *meta, enc);
        (void)haus_domain_put(&hub->store, HAUS_REC_DEVICE, key, enc.data(), enc.size(), false, &meta->config_seq);
        if (meta->has_credential) {
            (void)haus_domain_put(&hub->store, HAUS_REC_CREDENTIAL, key, spec->credential, spec->credential_len, true,
                                  nullptr);
        }
    }
    (void)haus_poll_register(&hub->sched, id, laneForProto(spec->proto), false,
                             spec->proto == HAUS_PROTO_MQTT, now_ms);
    if (spec->proto == HAUS_PROTO_MQTT && hub->mqtt.connected && meta->mqtt_state_topic[0] != '\0')
        (void)haus_mqtt_subscribe(&hub->mqtt, meta->mqtt_state_topic, 1U);
    if (out_device_id != nullptr) *out_device_id = id;
    emitLive(*hub, HAUS_LIVE_DEVICE_CHANGE, id, "added");
    return HAUS_ADMIT_OK;
}

bool haus_hub_device_remove(haus_hub_t *hub, uint32_t device_id) {
    if (hub == nullptr || !hub->booted) return false;
    auto *dev = findDevice(*hub, device_id);
    if (dev == nullptr) return false;
    const auto *meta = findMeta(*hub, device_id);
    if (meta != nullptr && (dev->proto == HAUS_PROTO_MATTER_WIFI || dev->proto == HAUS_PROTO_MATTER_EXT_THREAD) &&
        hub->matter.remove_node != nullptr && meta->matter_node_id != 0U) {
        (void)hub->matter.remove_node(hub->matter.ctx, meta->matter_node_id);
    }
    std::memset(dev, 0, sizeof *dev);
    if (hub->devices.count > 0U) --hub->devices.count;
    if (auto *m = findMeta(*hub, device_id)) std::memset(m, 0, sizeof *m);
    for (auto &p : hub->hap_peers)
        if (p.in_use && p.device_id == device_id) std::memset(&p, 0, sizeof p);
    for (auto &p : hub->sched.polls)
        if (p.in_use != 0U && p.endpoint_id == device_id) std::memset(&p, 0, sizeof p);
    if (hub->store.mounted) {
        char key[24];
        makeIdKey(key, "dev:", device_id);
        (void)haus_domain_delete(&hub->store, HAUS_REC_DEVICE, key, nullptr);
        (void)haus_domain_delete(&hub->store, HAUS_REC_CREDENTIAL, key, nullptr);
        char hkey[24];
        std::snprintf(hkey, sizeof hkey, "%lu", static_cast<unsigned long>(device_id));
        (void)haus_domain_delete(&hub->store, HAUS_REC_HAP_PEER, hkey, nullptr);
    }
    emitLive(*hub, HAUS_LIVE_DEVICE_CHANGE, device_id, "removed");
    return true;
}

const haus_hub_device_meta_t *haus_hub_device_meta(const haus_hub_t *hub, uint32_t device_id) {
    if (hub == nullptr) return nullptr;
    for (const auto &m : hub->device_meta)
        if (m.in_use && m.device_id == device_id) return &m;
    return nullptr;
}

haus_cmd_result_t haus_hub_device_command(haus_hub_t *hub, uint32_t device_id, uint16_t command_id, int32_t arg_i32,
                                          uint64_t now_ms) {
    if (hub == nullptr || !hub->booted) return HAUS_CMD_FAILED;
    const auto *dev = findDevice(*hub, device_id);
    auto *meta = findMeta(*hub, device_id);
    if (dev == nullptr || meta == nullptr) return HAUS_CMD_FAILED;
    const bool ok = execProtoCommand(*hub, *dev, *meta, command_id, arg_i32);
    if (!ok) {
        ++hub->cmd_err_count;
        return HAUS_CMD_FAILED;
    }
    ++hub->cmd_ok_count;
    haus_poll_notify_command(&hub->sched, device_id, now_ms);
    // Wave 1 §9: record desired & optimistic state ONLY; never overwrite reported state until device confirms!
    const std::int32_t nextOn =
        command_id == HAUS_CMD_TOGGLE ? (dev->last_on_off == 0U ? 1 : 0) : (arg_i32 != 0 ? 1 : 0);
    auto *slot = haus_state_find_or_alloc(&hub->state, device_id);
    if (command_id == HAUS_CMD_SET_LEVEL) {
        meta->desired_val[HAUS_PROP_LEVEL] = arg_i32;
        meta->desired_val[HAUS_PROP_ON_OFF] = arg_i32 > 0 ? 1 : 0;
        meta->desired_mask |= (1U << HAUS_PROP_LEVEL) | (1U << HAUS_PROP_ON_OFF);
        meta->optimistic_mask |= (1U << HAUS_PROP_LEVEL) | (1U << HAUS_PROP_ON_OFF);
        if (slot != nullptr) {
            slot->desired[HAUS_PROP_LEVEL] = arg_i32;
            slot->desired[HAUS_PROP_ON_OFF] = arg_i32 > 0 ? 1 : 0;
        }
    } else {
        meta->desired_val[HAUS_PROP_ON_OFF] = nextOn;
        meta->desired_mask |= (1U << HAUS_PROP_ON_OFF);
        meta->optimistic_mask |= (1U << HAUS_PROP_ON_OFF);
        if (slot != nullptr) slot->desired[HAUS_PROP_ON_OFF] = nextOn;
    }
    ++hub->state.home_revision;
    if (slot != nullptr) slot->rev = hub->state.home_revision;
    if (hub->journal.mounted) {
        std::int64_t wallS = 0;
        (void)haus_clock_wall_utc(&hub->clock, &wallS);
        (void)haus_journal_append(&hub->journal, now_ms, wallS > 0 ? static_cast<std::uint32_t>(wallS) : 0U, device_id,
                                  command_id == HAUS_CMD_SET_LEVEL ? HAUS_PROP_LEVEL : HAUS_PROP_ON_OFF,
                                  command_id == HAUS_CMD_SET_LEVEL ? 2U : 1U, 2U,
                                  command_id == HAUS_CMD_SET_LEVEL ? arg_i32 : nextOn, nullptr);
    }
    emitLive(*hub, HAUS_LIVE_STATE_DELTA, device_id, "optimistic");
    return HAUS_CMD_OK;
}

bool haus_hub_poll_device(haus_hub_t *hub, uint32_t device_id, uint64_t now_ms) {
    if (hub == nullptr || !hub->booted) return false;
    const auto *dev = findDevice(*hub, device_id);
    const auto *meta = findMeta(*hub, device_id);
    if (dev == nullptr || meta == nullptr) return false;

    bool on = false, hasLevel = false, hasPower = false, changed = false;
    std::int32_t level = 0, power = 0;
    const bool ok = pollProto(*hub, *dev, *meta, on, hasLevel, level, hasPower, power);
    if (ok) {
        ++hub->poll_ok_count;
        if (hasPower) changed = applyState(*hub, device_id, HAUS_PROP_POWER_W, power, 1U, now_ms);
        else {
            changed = applyState(*hub, device_id, HAUS_PROP_ON_OFF, on ? 1 : 0, 1U, now_ms);
            if (hasLevel) changed = applyState(*hub, device_id, HAUS_PROP_LEVEL, level, 1U, now_ms) || changed;
        }
    } else {
        ++hub->poll_err_count;
        if (auto *d = findDevice(*hub, device_id)) d->online = 0U;
    }
    (void)haus_poll_record_result(&hub->sched, device_id, now_ms, ok, changed);
    return ok;
}

bool haus_hub_room_upsert(haus_hub_t *hub, const char *room_id, const char *name) {
    return hub != nullptr && hub->booted && roomUpsertImpl(*hub, room_id, name);
}

bool haus_hub_room_delete(haus_hub_t *hub, const char *room_id) {
    return hub != nullptr && hub->booted && roomDeleteImpl(*hub, room_id);
}

bool haus_hub_group_upsert(haus_hub_t *hub, const haus_hub_group_t *group) {
    return hub != nullptr && hub->booted && group != nullptr && upsertGroupImpl(*hub, *group);
}

bool haus_hub_group_delete(haus_hub_t *hub, const char *group_id) {
    return hub != nullptr && hub->booted && groupDeleteImpl(*hub, group_id);
}

bool haus_hub_schedule_upsert(haus_hub_t *hub, const haus_hub_schedule_t *sched) {
    return hub != nullptr && hub->booted && sched != nullptr && upsertScheduleImpl(*hub, *sched);
}

bool haus_hub_schedule_delete(haus_hub_t *hub, uint32_t schedule_id) {
    return hub != nullptr && hub->booted && scheduleDeleteImpl(*hub, schedule_id);
}

bool haus_hub_device_update(haus_hub_t *hub, uint32_t device_id, const char *name, const char *room_id) {
    return hub != nullptr && hub->booted && deviceUpdateImpl(*hub, device_id, name, room_id);
}

void haus_hub_scene_set_name(haus_hub_t *hub, uint32_t scene_id, const char *name) {
    if (hub == nullptr || name == nullptr || scene_id == 0U) return;
    for (std::size_t i = 0U; i < HAUS_MAX_SCENES; ++i)
        if (hub->automations.scene_used[i] != 0U && hub->automations.scenes[i].scene_id == scene_id) {
            copyStr(hub->scene_names[i], sizeof hub->scene_names[i], name);
            return;
        }
}

bool haus_hub_scene_upsert(haus_hub_t *hub, const haus_scene_t *scene) {
    return hub != nullptr && hub->booted && scene != nullptr && sceneUpsertImpl(*hub, *scene);
}

bool haus_hub_scene_delete(haus_hub_t *hub, uint32_t scene_id) {
    return hub != nullptr && hub->booted && sceneDeleteImpl(*hub, scene_id);
}

bool haus_hub_journal_ack(haus_hub_t *hub, uint64_t acked_seq, const char *provider_id, uint32_t generation) {
    return hub != nullptr && hub->booted && persistHistoryAck(*hub, acked_seq, provider_id, generation);
}

bool haus_hub_scene_activate(haus_hub_t *hub, uint32_t scene_id, uint64_t now_ms) {
    if (hub == nullptr || !hub->booted) return false;
    for (std::size_t i = 0U; i < HAUS_MAX_SCENES; ++i) {
        if (hub->automations.scene_used[i] == 0U || hub->automations.scenes[i].scene_id != scene_id) continue;
        const auto &sc = hub->automations.scenes[i];
        bool allOk = true;
        for (std::uint8_t a = 0U; a < sc.action_count && a < HAUS_MAX_SCENE_ACTIONS; ++a) {
            if (haus_hub_device_command(hub, sc.actions[a].endpoint_id, sc.actions[a].command_id,
                                        sc.actions[a].arg_i32, now_ms) != HAUS_CMD_OK)
                allOk = false;
        }
        return allOk;
    }
    return false;
}

bool haus_hub_rule_upsert(haus_hub_t *hub, const haus_rule_t *rule) {
    if (hub == nullptr || !hub->booted || rule == nullptr) return false;
    std::array<std::uint8_t, haus::hub_codec::kMaxRuleEncoded> enc{};
    const std::size_t n = haus::hub_codec::encodeRule(*rule, enc);
    if (n == 0U || !haus_auto_register_rule(&hub->automations, rule)) return false;
    if (!hub->store.mounted) return true;
    char key[24];
    makeIdKey(key, "auto:", rule->rule_id);
    std::uint64_t seq = 0U;
    const bool ok = haus_domain_put(&hub->store, HAUS_REC_AUTOMATION, key, enc.data(), n, false, &seq) == HAUS_STORE_OK;
    if (ok) {
        for (std::size_t i = 0U; i < HAUS_MAX_RULES; ++i)
            if (hub->automations.rules[i].in_use != 0U && hub->automations.rules[i].rule_id == rule->rule_id) {
                hub->rule_seqs[i] = seq;
                break;
            }
    }
    return ok;
}

bool haus_hub_rule_delete(haus_hub_t *hub, uint32_t rule_id) {
    if (hub == nullptr || !hub->booted || !haus_auto_unregister_rule(&hub->automations, rule_id)) return false;
    if (!hub->store.mounted) return true;
    char key[24];
    makeIdKey(key, "auto:", rule_id);
    return haus_domain_delete(&hub->store, HAUS_REC_AUTOMATION, key, nullptr) == HAUS_STORE_OK;
}

bool haus_hub_mqtt_configure(haus_hub_t *hub, const haus_net_addr_t *broker, const char *username,
                             const char *password, const char *topic_prefix) {
    return hub != nullptr && hub->booted && broker != nullptr && broker->port != 0U &&
           persistMqttConfig(*hub, *broker, username, password, topic_prefix);
}

bool haus_hub_hap_store_peer(haus_hub_t *hub, uint32_t device_id, const haus_hap_peer_t *peer) {
    return hub != nullptr && hub->booted && peer != nullptr && device_id != 0U &&
           hapStorePeerImpl(*hub, device_id, *peer);
}

bool haus_hub_matter_fabric_get_or_create(haus_hub_t *hub, uint64_t *out_fabric_id, uint64_t *out_controller_node_id) {
    return hub != nullptr && hub->booted && out_fabric_id != nullptr && out_controller_node_id != nullptr &&
           matterFabricGetOrCreateImpl(*hub, *out_fabric_id, *out_controller_node_id);
}

bool haus_hub_report_matter_on_off(haus_hub_t *hub, uint64_t node_id, uint16_t endpoint_id, bool on, uint64_t now_ms) {
    if (hub == nullptr || !hub->booted || node_id == 0U) return false;
    for (const auto &m : hub->device_meta) {
        if (!m.in_use || m.matter_node_id != node_id) continue;
        const std::uint16_t ep = m.channel == 0U ? 1U : m.channel;
        if (endpoint_id != 0U && ep != endpoint_id) continue;
        return applyState(*hub, m.device_id, HAUS_PROP_ON_OFF, on ? 1 : 0, 2U, now_ms);
    }
    return false;
}

void haus_hub_on_wifi_got_ip(haus_hub_t *hub, uint64_t now_ms, bool wan_reachable) {
    if (hub == nullptr || !hub->booted) return;
    (void)haus_wifi_rec_on_got_ip(&hub->wifi_rec, now_ms, wan_reachable);
    haus_net_scheduler_set_wan(&hub->sched, wan_reachable);
    for (const auto &d : hub->devices.slots) {
        if (d.in_use != 0U) {
            (void)haus_wifi_rec_enqueue_post(&hub->wifi_rec, HAUS_POST_STAGE_LAN_DEVICES, 3U, true, d.device_id,
                                             now_ms, 60000U, onReconnectPoll, hub);
        }
    }
}

haus_wifi_rec_decision_t haus_hub_on_wifi_lost(haus_hub_t *hub, haus_rec_reason_t reason, uint64_t now_ms) {
    haus_wifi_rec_decision_t empty{};
    if (hub == nullptr || !hub->booted) return empty;
    if (hub->mqtt.connected) haus_mqtt_disconnect(&hub->mqtt);
    haus_net_scheduler_set_wan(&hub->sched, false);
    const haus_wifi_rec_decision_t dec = haus_wifi_rec_on_failure(&hub->wifi_rec, reason, now_ms);
    haus_diag_record(&hub->diag, now_ms, 1U, static_cast<std::uint16_t>(dec.escalation),
                     static_cast<std::int32_t>(hub->wifi_rec.consecutive_failures));
    return dec;
}

} // extern "C"
