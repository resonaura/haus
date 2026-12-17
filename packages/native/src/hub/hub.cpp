/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Autonomous embedded Hub runtime composition (haus/runtime/hub.h).
 * Zero libstdc++/exceptions/RTTI; stack-safe for ESP32 4 KB main task.
 */

#include "haus/runtime/exec.hpp"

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

void onAuthPairingNotify(void *ctx, const char *reqId, const char *, const char *, uint64_t) {
    auto *h = static_cast<haus_hub_t *>(ctx);
    if (h != nullptr) emitLive(*h, HAUS_LIVE_PAIRING_REQ, 0U, reqId);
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
    if (h->on_exec_wake != nullptr && h->exec != nullptr) {
        haus_hub_cmd_req_t req{};
        req.device_id = cmd->endpoint_id;
        req.command_id = cmd->command_id;
        req.arg_i32 = cmd->arg_i32;
        req.actor_id = HAUS_ACTOR_SYSTEM_AUTO;
        req.priority = HAUS_PRIO_AUTOMATION;
        req.deadline_ms = 8000U;
        req.max_retries = 2U;
        return haus_hub_action_submit(h, &req, h->clock.mono_ms, nullptr, nullptr) == HAUS_ACT_QUEUED
                   ? HAUS_CMD_OK
                   : HAUS_CMD_FAILED;
    }
    return haus_hub_device_command(h, cmd->endpoint_id, cmd->command_id, cmd->arg_i32, h->clock.mono_ms);
}

bool onReconnectPoll(void *ctx, uint32_t endpointId) {
    auto *h = static_cast<haus_hub_t *>(ctx);
    if (h == nullptr) return false;
    if (h->on_exec_wake != nullptr && h->exec != nullptr) {
        return enqueuePollOp(*h, endpointId, HAUS_PRIO_RECOVERY, HAUS_EXEC_OP_RECONCILE, HAUS_ACTOR_SYSTEM_RECOVERY,
                             h->clock.mono_ms);
    }
    return haus_hub_poll_device(h, endpointId, h->clock.mono_ms);
}

bool deviceExistsCb(void *ctx, uint32_t devId) {
    auto *h = static_cast<haus_hub_t *>(ctx);
    return h != nullptr && findDevice(*h, devId) != nullptr;
}

bool runInlineOnce(haus_hub_t &h, std::uint64_t nowMs) {
    haus_exec_dispatch_t job{};
    haus_hub_io_target_t target{};
    if (!haus_hub_exec_claim(&h, nowMs, &job, &target)) return false;
    haus_hub_io_result_t res{};
    haus_hub_exec_run_unlocked(&job, &target, &res);
    haus_hub_exec_zeroize_target(&target);
    return haus_hub_exec_commit(&h, &job, &res, nowMs);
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
    hub->on_exec_wake = cfg->on_exec_wake;
    hub->exec_wake_ctx = cfg->exec_wake_ctx;
    hub->caps = haus_target_capabilities(cfg->nvs_encrypted);

    haus_diag_init(&hub->diag);
    haus_clock_init(&hub->clock, now_ms, nullptr);
    haus_net_policy_default(&hub->policy);
    hub->policy.allow_loopback = cfg->allow_loopback;
    haus_local_registry_init(&hub->devices);
    haus_state_cache_init(&hub->state);
    haus_net_scheduler_init(&hub->sched);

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

    std::uint32_t seed = 0U;
    if (!haus_platform_entropy(reinterpret_cast<std::uint8_t *>(&seed), sizeof seed) || seed == 0U)
        seed = static_cast<std::uint32_t>(now_ms ^ 0x9e3779b9U);
    haus_wifi_rec_init(&hub->wifi_rec, now_ms, seed, hub->auth.wifi.configured);

    hub->exec = static_cast<haus_exec_t *>(std::calloc(1U, sizeof(haus_exec_t)));
    if (hub->exec == nullptr) return false;
    haus_exec_init(hub->exec, &hub->sched, hub->store.mounted ? &hub->store : nullptr, hub->boot_count,
                   cfg->exec_max_workers, seed ^ 0x51a7c3d1U);

    const haus_auto_ports_t ports = {hub, hubReadState, hubDispatchCmd};
    if (!haus_auto_init(&hub->automations, &hub->clock, &hub->diag, ports)) {
        releaseAllDynamic(*hub);
        return false;
    }

    loadPersistedDomain(*hub, now_ms);
    (void)haus_exec_recover(hub->exec, now_ms, deviceExistsCb, hub);
    hub->booted = true;
    return true;
}

haus_cluster_t *haus_hub_cluster_ensure(haus_hub_t *hub) {
    return hub != nullptr ? ensureClusterImpl(*hub) : nullptr;
}

void haus_hub_shutdown(haus_hub_t *hub) {
    if (hub == nullptr) return;
    haus_auth_checkpoint_sessions(&hub->auth, hub->clock.mono_ms);
    releaseAllDynamic(*hub);
    haus::crypto::zeroize(std::span<std::uint8_t>(hub->store.auth_key, sizeof hub->store.auth_key));
    haus::crypto::zeroize(std::span<std::uint8_t>(hub->store.enc_key, sizeof hub->store.enc_key));
    haus::crypto::zeroize(std::span<std::uint8_t>(hub->auth.identity.ed_seed, sizeof hub->auth.identity.ed_seed));
    haus::crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(hub->auth.wifi.password),
                                                  sizeof hub->auth.wifi.password));
    haus::crypto::zeroize(std::span<std::uint8_t>(hub->hap_id.seed, sizeof hub->hap_id.seed));
    hub->booted = false;
}

uint32_t haus_hub_tick_enqueue(haus_hub_t *hub, uint64_t now_ms, size_t max_polls) {
    if (hub == nullptr || !hub->booted) return 0U;
    (void)haus_clock_advance_mono(&hub->clock, now_ms);
    haus_auth_tick(&hub->auth, now_ms);
    if (hub->cluster != nullptr) (void)haus_cluster_tick(hub->cluster, now_ms);
    if (hub->exec != nullptr) (void)haus_exec_expire_sweep(hub->exec, now_ms);
    const std::uint32_t autoRuns = haus_auto_tick(&hub->automations);
    (void)haus_net_scheduler_pump(&hub->sched, now_ms, 8U);
    if (haus_wifi_rec_lan_ready(&hub->wifi_rec)) {
        std::size_t exec = 0U, exp = 0U;
        (void)haus_wifi_rec_drain_batch(&hub->wifi_rec, now_ms, 4U, &exec, &exp);
        if (max_polls > 0U) {
            std::array<std::uint32_t, 8> due{};
            const std::size_t lim = max_polls < due.size() ? max_polls : due.size();
            const std::size_t n = haus_poll_collect_due(&hub->sched, now_ms, due.data(), lim);
            for (std::size_t i = 0U; i < n; ++i)
                (void)enqueuePollOp(*hub, due[i], HAUS_PRIO_POLL, HAUS_EXEC_OP_POLL, HAUS_ACTOR_SYSTEM_POLL, now_ms);
        }
        pumpMqtt(*hub, now_ms, applyState);
    }
    return autoRuns;
}

uint32_t haus_hub_tick(haus_hub_t *hub, uint64_t now_ms, size_t max_polls) {
    const std::uint32_t autoRuns = haus_hub_tick_enqueue(hub, now_ms, max_polls);
    if (hub == nullptr || !hub->booted || hub->on_exec_wake != nullptr || hub->exec == nullptr) return autoRuns;
    const std::size_t budget = max_polls + 4U;
    for (std::size_t i = 0U; i < budget; ++i)
        if (!runInlineOnce(*hub, now_ms)) break;
    return autoRuns;
}

haus_action_state_t haus_hub_action_submit(haus_hub_t *hub, const haus_hub_cmd_req_t *req, uint64_t now_ms,
                                           uint64_t *out_action_id, haus_action_reason_t *out_reason) {
    if (hub == nullptr || !hub->booted || hub->exec == nullptr || req == nullptr) {
        if (out_reason != nullptr) *out_reason = HAUS_ACT_REASON_INVALID;
        return HAUS_ACT_REJECTED;
    }
    const auto *dev = findDevice(*hub, req->device_id);
    if (dev == nullptr || findMeta(*hub, req->device_id) == nullptr) {
        if (out_reason != nullptr) *out_reason = HAUS_ACT_REASON_DEVICE_NOT_FOUND;
        return HAUS_ACT_REJECTED;
    }
    haus_action_submit_t s{};
    s.op_kind = HAUS_EXEC_OP_COMMAND;
    s.lane = laneForProto(static_cast<haus_local_proto_t>(dev->proto));
    s.priority = req->priority != 0U ? req->priority : static_cast<std::uint8_t>(HAUS_PRIO_INTERACTIVE);
    s.idempotency = req->override_idempotency ? req->idempotency : haus_exec_classify_command(req->command_id);
    s.flags = req->flags;
    s.device_id = req->device_id;
    s.command_id = req->command_id;
    s.arg_i32 = req->arg_i32;
    s.actor_id = req->actor_id != 0U ? req->actor_id : 1U;
    s.scene_id = req->scene_id;
    s.deadline_ms = req->deadline_ms != 0U ? req->deadline_ms : 10000U;
    s.max_retries = req->max_retries;
    const haus_action_state_t st = haus_exec_submit(hub->exec, &s, now_ms, out_action_id, out_reason);
    if (st == HAUS_ACT_QUEUED && hub->on_exec_wake != nullptr) hub->on_exec_wake(hub->exec_wake_ctx);
    return st;
}

size_t haus_hub_scene_enqueue(haus_hub_t *hub, uint32_t scene_id, uint32_t actor_id, uint64_t now_ms,
                              uint64_t *out_action_ids, size_t max_ids) {
    if (hub == nullptr || !hub->booted || hub->exec == nullptr) return 0U;
    for (std::size_t i = 0U; i < HAUS_MAX_SCENES; ++i) {
        if (hub->automations.scene_used[i] == 0U || hub->automations.scenes[i].scene_id != scene_id) continue;
        const auto &sc = hub->automations.scenes[i];
        std::size_t queued = 0U;
        for (std::uint8_t a = 0U; a < sc.action_count && a < HAUS_MAX_SCENE_ACTIONS; ++a) {
            haus_hub_cmd_req_t req{};
            req.device_id = sc.actions[a].endpoint_id;
            req.command_id = sc.actions[a].command_id;
            req.arg_i32 = sc.actions[a].arg_i32;
            req.actor_id = actor_id != 0U ? actor_id : HAUS_ACTOR_SYSTEM_SCENE;
            req.scene_id = scene_id;
            req.priority = HAUS_PRIO_SCENE;
            req.deadline_ms = 10000U;
            req.max_retries = 1U;
            std::uint64_t aid = 0U;
            if (haus_hub_action_submit(hub, &req, now_ms, &aid, nullptr) == HAUS_ACT_QUEUED) {
                if (out_action_ids != nullptr && queued < max_ids) out_action_ids[queued] = aid;
                ++queued;
            }
        }
        return queued;
    }
    return 0U;
}

bool haus_hub_exec_claim(haus_hub_t *hub, uint64_t now_ms, haus_exec_dispatch_t *out_job,
                         haus_hub_io_target_t *out_target) {
    if (hub == nullptr || !hub->booted || hub->exec == nullptr || out_job == nullptr || out_target == nullptr)
        return false;
    if (!haus_exec_dispatch_next(hub->exec, now_ms, out_job)) return false;
    if (!snapshotIoTarget(*hub, out_job->device_id, *out_target)) {
        (void)haus_exec_complete(hub->exec, out_job->action_id, out_job->attempt_token, HAUS_IO_FAIL_PERMANENT, 0U,
                                 now_ms);
        return false;
    }
    return true;
}

void haus_hub_exec_run_unlocked(const haus_exec_dispatch_t *job, const haus_hub_io_target_t *target,
                                haus_hub_io_result_t *out_res) {
    if (out_res == nullptr) return;
    std::memset(out_res, 0, sizeof *out_res);
    if (job == nullptr || target == nullptr || !target->valid) {
        out_res->outcome = HAUS_IO_FAIL_PERMANENT;
        return;
    }
    if (job->op_kind == HAUS_EXEC_OP_COMMAND) {
        out_res->outcome = execTargetCommandUnlocked(*target, job->command_id, job->arg_i32, 1500U);
    } else {
        out_res->outcome = pollTargetUnlocked(*target, *out_res);
    }
}

void haus_hub_exec_zeroize_target(haus_hub_io_target_t *target) {
    if (target != nullptr) zeroizeIoTarget(*target);
}

bool haus_hub_exec_commit(haus_hub_t *hub, const haus_exec_dispatch_t *job, const haus_hub_io_result_t *res,
                          uint64_t now_ms) {
    return hub != nullptr && hub->booted && hub->exec != nullptr && job != nullptr && res != nullptr &&
           commitExecResultImpl(*hub, *job, *res, now_ms);
}

haus_admit_result_t haus_hub_device_add(haus_hub_t *hub, const haus_hub_device_spec_t *spec, uint64_t now_ms,
                                        uint32_t *out_device_id, uint32_t *out_camera_signals) {
    if (hub == nullptr || !hub->booted || spec == nullptr) return HAUS_ADMIT_INVALID;
    return deviceAddImpl(*hub, *spec, now_ms, out_device_id, out_camera_signals);
}

bool haus_hub_device_remove(haus_hub_t *hub, uint32_t device_id) {
    return hub != nullptr && hub->booted && deviceRemoveImpl(*hub, device_id);
}

const haus_hub_device_meta_t *haus_hub_device_meta(const haus_hub_t *hub, uint32_t device_id) {
    return hub != nullptr ? findMetaConst(*hub, device_id) : nullptr;
}

haus_cmd_result_t haus_hub_device_command(haus_hub_t *hub, uint32_t device_id, uint16_t command_id, int32_t arg_i32,
                                          uint64_t now_ms) {
    if (hub == nullptr || !hub->booted || hub->exec == nullptr) return HAUS_CMD_FAILED;
    haus_hub_cmd_req_t req{};
    req.device_id = device_id;
    req.command_id = command_id;
    req.arg_i32 = arg_i32;
    req.actor_id = 1U;
    req.priority = HAUS_PRIO_INTERACTIVE;
    req.deadline_ms = 10000U;
    req.max_retries = 0U;
    std::uint64_t aid = 0U;
    if (haus_hub_action_submit(hub, &req, now_ms, &aid, nullptr) != HAUS_ACT_QUEUED) return HAUS_CMD_FAILED;
    for (std::size_t guard = 0U; guard < HAUS_EXEC_QUEUE_CAP + 4U; ++guard) {
        haus_action_t snap{};
        if (haus_exec_find(hub->exec, aid, &snap) && snap.state != HAUS_ACT_QUEUED && snap.state != HAUS_ACT_EXECUTING)
            return (snap.state == HAUS_ACT_ACKNOWLEDGED || snap.state == HAUS_ACT_CONFIRMED) ? HAUS_CMD_OK
                                                                                              : HAUS_CMD_FAILED;
        if (!runInlineOnce(*hub, now_ms)) break;
    }
    haus_action_t snap{};
    return (haus_exec_find(hub->exec, aid, &snap) &&
            (snap.state == HAUS_ACT_ACKNOWLEDGED || snap.state == HAUS_ACT_CONFIRMED))
               ? HAUS_CMD_OK
               : HAUS_CMD_FAILED;
}

bool haus_hub_poll_device(haus_hub_t *hub, uint32_t device_id, uint64_t now_ms) {
    return hub != nullptr && hub->booted && pollDeviceInlineImpl(*hub, device_id, now_ms);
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
    auto *smeta = ensureSceneMeta(*hub);
    if (smeta == nullptr) return;
    for (std::size_t i = 0U; i < HAUS_MAX_SCENES; ++i)
        if (hub->automations.scene_used[i] != 0U && hub->automations.scenes[i].scene_id == scene_id) {
            copyStr(smeta[i].name, sizeof smeta[i].name, name);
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
    return haus_domain_put(&hub->store, HAUS_REC_AUTOMATION, key, enc.data(), n, false, nullptr) == HAUS_STORE_OK;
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
    for (const auto *m : hub->device_meta) {
        if (m == nullptr || !m->in_use || m->matter_node_id != node_id) continue;
        const auto *dev = findDevice(*hub, m->device_id);
        if (dev == nullptr || !isMatterProto(dev->proto)) continue;
        const std::uint16_t ep = m->channel == 0U ? 1U : m->channel;
        if (endpoint_id != 0U && ep != endpoint_id) continue;
        return applyState(*hub, m->device_id, HAUS_PROP_ON_OFF, on ? 1 : 0, 2U, now_ms);
    }
    return false;
}

void haus_hub_on_wifi_got_ip(haus_hub_t *hub, uint64_t now_ms, bool wan_reachable) {
    if (hub == nullptr || !hub->booted) return;
    (void)haus_wifi_rec_on_got_ip(&hub->wifi_rec, now_ms, wan_reachable);
    haus_net_scheduler_set_wan(&hub->sched, wan_reachable);
    if (hub->exec != nullptr) {
        haus_sched_resources_t r = hub->exec->resources;
        r.network_healthy = true;
        haus_exec_update_resources(hub->exec, &r, now_ms);
    }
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
    releaseMqtt(*hub);
    haus_net_scheduler_set_wan(&hub->sched, false);
    if (hub->exec != nullptr) {
        haus_sched_resources_t r = hub->exec->resources;
        r.network_healthy = false;
        haus_exec_update_resources(hub->exec, &r, now_ms);
    }
    const haus_wifi_rec_decision_t dec = haus_wifi_rec_on_failure(&hub->wifi_rec, reason, now_ms);
    haus_diag_record(&hub->diag, now_ms, 1U, static_cast<std::uint16_t>(dec.escalation),
                     static_cast<std::int32_t>(hub->wifi_rec.consecutive_failures));
    return dec;
}

} // extern "C"
