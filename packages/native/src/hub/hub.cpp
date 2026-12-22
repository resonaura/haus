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
    hub->tls_client_create = cfg->tls_client_create;
    hub->tls_client_destroy = cfg->tls_client_destroy;
    hub->tls_client_pending = cfg->tls_client_pending;
    hub->tls_client_ctx = cfg->tls_client_ctx;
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
    hub->boot_count = 1U;
    if (hub->store.mounted) {
        const auto read = haus_domain_get(&hub->store, HAUS_REC_OTA_STATE, "boot", bootBuf, sizeof bootBuf, &blen, nullptr);
        if (read == HAUS_STORE_OK && blen == sizeof bootBuf)
            hub->boot_count = haus::wire::get32(bootBuf, 0U) + 1U;
        else if (read != HAUS_STORE_ERR_NOT_FOUND) return false;
        if (!hub->boot_count) return false;
        haus::wire::put32(bootBuf, 0U, hub->boot_count);
        if (haus_domain_put(&hub->store, HAUS_REC_OTA_STATE, "boot", bootBuf, sizeof bootBuf, false, nullptr) !=
            HAUS_STORE_OK) return false;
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

    hub->automations.admit_step = admitStep;
    hub->exec->observer_ctx = hub;
    hub->exec->on_settle = observeAction;
    hub->exec->session_ready = sessionReady;
    if (!loadPersistedDomain(*hub, now_ms)) {
        releaseAllDynamic(*hub);
        return false;
    }
    hub->auto_index_dirty = true;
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
    haus::crypto::zeroize(std::span<std::uint8_t>(hub->auth.identity.mldsa_seed, sizeof hub->auth.identity.mldsa_seed));
    haus::crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(hub->auth.identity.setup_pop),
                                                  sizeof hub->auth.identity.setup_pop));
    haus::crypto::zeroize(std::span<std::uint8_t>(hub->auth.pq.x25519_priv, sizeof hub->auth.pq.x25519_priv));
    haus::crypto::zeroize(std::span<std::uint8_t>(hub->auth.pq.mlkem_coins, sizeof hub->auth.pq.mlkem_coins));
    haus::crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(hub->auth.wifi.password),
                                                  sizeof hub->auth.wifi.password));
    haus::crypto::zeroize(std::span<std::uint8_t>(hub->hap_id.seed, sizeof hub->hap_id.seed));
    hub->booted = false;
}

uint32_t haus_hub_tick_enqueue(haus_hub_t *hub, uint64_t now_ms, size_t max_polls) {
    if (hub == nullptr || !hub->booted) return 0U;
    (void)haus_clock_advance_mono(&hub->clock, now_ms);
    (void)drainEventsImpl(*hub, now_ms);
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
            const std::size_t n = collectDueFair(*hub, now_ms, due.data(), lim);
            for (std::size_t i = 0U; i < n; ++i)
                (void)enqueuePollOp(*hub, due[i], HAUS_PRIO_POLL, HAUS_EXEC_OP_POLL, HAUS_ACTOR_SYSTEM_POLL, now_ms);
        }
        pumpMqtt(*hub, now_ms, applyStateCb);
        (void)pumpEsphome(*hub, now_ms, applyStateCb);
    }
    return autoRuns;
}

uint32_t haus_hub_tick(haus_hub_t *hub, uint64_t now_ms, size_t max_polls) {
    const std::uint32_t autoRuns = haus_hub_tick_enqueue(hub, now_ms, max_polls);
    if (hub == nullptr || !hub->booted || hub->on_exec_wake != nullptr || hub->exec == nullptr) return autoRuns;
    const std::size_t budget = max_polls + 4U;
    for (std::size_t i = 0U; i < budget; ++i)
        if (!runInlineOnceImpl(*hub, now_ms)) break;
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
    std::uint64_t id = 0;
    const haus_action_state_t st = haus_exec_submit(hub->exec, &s, now_ms, &id, out_reason);
    if (out_action_id) *out_action_id = id;
    if (st == HAUS_ACT_QUEUED) setTrace(*hub, id, nullptr);
    if (st == HAUS_ACT_QUEUED && hub->on_exec_wake != nullptr) hub->on_exec_wake(hub->exec_wake_ctx);
    return st;
}

size_t haus_hub_scene_enqueue(haus_hub_t *hub, uint32_t scene_id, uint32_t actor_id, uint64_t now_ms,
                              uint64_t *out_action_ids, size_t max_ids) {
    return hub != nullptr && hub->booted ? sceneEnqueueImpl(*hub, scene_id, actor_id, now_ms, out_action_ids, max_ids)
                                         : 0U;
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
    if (out_job->lane == HAUS_LANE_MQTT) {
        hub->mqtt_busy = true;
        out_target->mqtt_session = hub->mqtt;
    }
    if (out_job->lane == HAUS_LANE_HAP && out_target->has_hap && hub->hap_peers != nullptr &&
        out_target->hap_peer_idx < HAUS_HUB_MAX_HAP_PEERS) {
        auto &slot = hub->hap_peers[out_target->hap_peer_idx];
        if (slot.io_busy) {
            (void)haus_exec_complete(hub->exec, out_job->action_id, out_job->attempt_token, HAUS_IO_FAIL_BEFORE_SEND, 0U, now_ms);
            return false; // Never hand a busy shared HAP session to a second worker.
        }
        if (slot.session == nullptr) slot.session = static_cast<haus_hap_session_t *>(std::calloc(1U, sizeof(haus_hap_session_t)));
        slot.io_busy = true; out_target->hap_session = slot.session;
    }
    if (!claimEsphomeExecIo(*hub, *out_job, *out_target)) {
        (void)haus_exec_complete(hub->exec, out_job->action_id, out_job->attempt_token, HAUS_IO_FAIL_BEFORE_SEND, 0U, now_ms);
        return false;
    }
    if (out_job->command_id == HAUS_CMD_TOGGLE) {
        out_job->arg_i32 = out_target->last_on_off ? 0 : 1;
        for (auto &a : hub->exec->actions)
            if (a.action_id == out_job->action_id) a.arg_i32 = out_job->arg_i32;
    }
    return true;
}

void haus_hub_exec_run_unlocked(const haus_exec_dispatch_t *job, const haus_hub_io_target_t *target,
                                haus_hub_io_result_t *out_res) {
    if (out_res == nullptr) return;
    const std::uint64_t savedStart = out_res->started_ms;
    std::memset(out_res, 0, sizeof *out_res);
    out_res->started_ms = savedStart;
    if (job == nullptr || target == nullptr || !target->valid) {
        out_res->outcome = HAUS_IO_FAIL_PERMANENT;
        return;
    }
    if (job->op_kind == HAUS_EXEC_OP_COMMAND) {
        std::uint32_t ioMs = 1500U;
        if (savedStart > 0U && job->deadline_ms > 0U) {
            const std::uint64_t rem = job->deadline_ms > savedStart ? (job->deadline_ms - savedStart) : 250U;
            ioMs = rem < 250U ? 250U : (rem > 1500U ? 1500U : static_cast<std::uint32_t>(rem));
        }
        out_res->outcome = execTargetCommandUnlocked(*target, job->command_id, job->arg_i32, ioMs, out_res);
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
        if (!runInlineOnceImpl(*hub, now_ms)) break;
    }
    haus_action_t snap{};
    return (haus_exec_find(hub->exec, aid, &snap) &&
            (snap.state == HAUS_ACT_ACKNOWLEDGED || snap.state == HAUS_ACT_CONFIRMED))
               ? HAUS_CMD_OK
               : HAUS_CMD_FAILED;
}

bool haus_hub_poll_device(haus_hub_t *hub, uint32_t device_id, uint64_t now_ms) {
    if (!hub || !hub->booted) return false;
    const bool ok = pollDeviceInlineImpl(*hub, device_id, now_ms);
    drainInline(*hub, now_ms);
    return ok;
}

bool haus_hub_room_upsert(haus_hub_t *h, const char *id, const char *n) { return h && h->booted && roomUpsertImpl(*h, id, n); }
bool haus_hub_room_delete(haus_hub_t *h, const char *id) { return h && h->booted && roomDeleteImpl(*h, id); }
bool haus_hub_group_upsert(haus_hub_t *h, const haus_hub_group_t *g) { return h && h->booted && g && upsertGroupImpl(*h, *g); }
bool haus_hub_group_delete(haus_hub_t *h, const char *id) { return h && h->booted && groupDeleteImpl(*h, id); }
bool haus_hub_schedule_upsert(haus_hub_t *h, const haus_hub_schedule_t *s) { return h && h->booted && s && upsertScheduleImpl(*h, *s); }
bool haus_hub_schedule_delete(haus_hub_t *h, uint32_t id) { return h && h->booted && scheduleDeleteImpl(*h, id); }
bool haus_hub_device_update(haus_hub_t *h, uint32_t id, const char *n, const char *r) { return h && h->booted && deviceUpdateImpl(*h, id, n, r); }
bool haus_hub_device_update_net(haus_hub_t *h, uint32_t id, const haus_net_addr_t *a, const uint8_t *c, size_t cl) { return h && h->booted && deviceUpdateNetImpl(*h, id, a, c, cl); }
void haus_hub_lan_on_advert(haus_hub_t *h, haus_local_proto_t p, const char *s, const haus_net_addr_t *a) { if (h && h->booted && a) onLanAdvertImpl(*h, p, s, *a); }
void haus_hub_scene_set_name(haus_hub_t *h, uint32_t id, const char *n) { if (h && n && id) (void)nameScene(*h, id, n); }
bool haus_hub_scene_upsert(haus_hub_t *h, const haus_scene_t *s) { return h && h->booted && s && sceneUpsertImpl(*h, *s); }
bool haus_hub_scene_delete(haus_hub_t *h, uint32_t id) { return h && h->booted && sceneDeleteImpl(*h, id); }
bool haus_hub_journal_ack(haus_hub_t *h, uint64_t seq, const char *p, uint32_t g) { return h && h->booted && persistHistoryAck(*h, seq, p, g); }
bool haus_hub_scene_activate(haus_hub_t *h, uint32_t id, uint64_t t) { return h && h->booted && sceneActivateImpl(*h, id, t); }
bool haus_hub_rule_upsert(haus_hub_t *h, const haus_rule_t *r) { RuleKey k; return h && h->booted && r && k.resolve(*h, r->rule_id) && saveRule(*h, *r, k); }
bool haus_hub_rule_delete(haus_hub_t *h, uint32_t id) { RuleKey k; return h && h->booted && k.resolve(*h, id) && removeRule(*h, k); }
bool haus_hub_mqtt_configure(haus_hub_t *h, const haus_net_addr_t *b, const char *u, const char *p, const char *pre) { return h && h->booted && b && b->port != 0U && persistMqttConfig(*h, *b, u, p, pre); }
bool haus_hub_mqtt_configure_ex(haus_hub_t *h, const haus_hub_mqtt_ext_t *c) { return h && h->booted && c && c->broker.port != 0U && persistMqttConfigEx(*h, *c); }
bool haus_hub_mqtt_clear(haus_hub_t *h) { return h && h->booted && clearMqttConfig(*h); }
bool haus_hub_hap_store_peer(haus_hub_t *h, uint32_t id, const haus_hap_peer_t *p) { return h && h->booted && p && id && hapStorePeerImpl(*h, id, *p); }
int haus_hub_hap_store_peer_ex(haus_hub_t *h, uint32_t id, const haus_hap_peer_t *p, const haus_net_addr_t *a, uint32_t cn, uint32_t sn) { return h && h->booted && p ? storeHapPeerExImpl(*h, id, *p, a, cn, sn) : -1; }
bool haus_hub_hap_store_bindings(haus_hub_t *h, uint32_t id, const haus_hap_dev_bindings_t *b) { return h && h->booted && b && storeHapBindingsImpl(*h, id, *b); }
uint32_t haus_hub_hap_poll_events(haus_hub_t *h, uint64_t t) { return h && h->booted ? hapPollEventsImpl(*h, t) : 0U; }
void haus_hub_hap_on_advert(haus_hub_t *h, const haus_hap_advert_t *av, const haus_net_addr_t *a, const char *n, uint64_t t) { if (h && h->booted && av && a) onHapAdvertImpl(*h, *av, *a, n, t); }
uint32_t haus_hub_esphome_poll_events(haus_hub_t *h, uint64_t t) { return h && h->booted ? pumpEsphome(*h, t, applyStateCb) : 0U; }
void haus_hub_esphome_on_advert(haus_hub_t *h, const char *mac, const char *n, const haus_net_addr_t *a, uint64_t t) { if (h && h->booted && a) onEsphomeAdvertImpl(*h, mac, n, *a, t); }
bool haus_hub_ir_button_upsert(haus_hub_t *h, uint32_t bid, uint32_t did, const char *n, const char *c, uint32_t *o) { return h && h->booted && irButtonUpsertImpl(*h, bid, did, n, c, o); }
bool haus_hub_ir_button_delete(haus_hub_t *h, uint32_t bid) { return h && h->booted && irButtonDeleteImpl(*h, bid); }
bool haus_hub_matter_fabric_get_or_create(haus_hub_t *h, uint64_t *f, uint64_t *n) { return h && h->booted && f && n && matterFabricGetOrCreateImpl(*h, *f, *n); }

bool haus_hub_report_matter_on_off(haus_hub_t *hub, uint64_t node_id, uint16_t endpoint_id, bool on, uint64_t now_ms) {
    if (hub == nullptr || !hub->booted || node_id == 0U) return false;
    if (hub->draining_events) {
        ++hub->event_stats.recursion_deferred;
        haus_state_event_t ev{HAUS_STATE_EV_MATTER_ON_OFF, 2U, endpoint_id, 0U, node_id, on ? 1 : 0, now_ms};
        return enqueueStateEventImpl(*hub, ev);
    }
    const bool ok = reportMatterOnOffDirect(*hub, node_id, endpoint_id, on, now_ms, now_ms);
    if (hub->event_ring != nullptr && hub->event_ring->count > 0U) (void)drainEventsImpl(*hub, now_ms);
    return ok;
}
bool haus_hub_matter_alloc_node_id(haus_hub_t *hub, uint64_t *out_node_id) {
    return hub != nullptr && hub->booted && out_node_id != nullptr && matterAllocNodeIdImpl(*hub, *out_node_id);
}
bool haus_hub_report_matter_attr(haus_hub_t *hub, uint64_t node_id, uint16_t endpoint_id, uint8_t prop_id,
                                 int32_t value, uint64_t event_ts_ms, uint64_t now_ms) {
    if (hub == nullptr || !hub->booted || node_id == 0U) return false;
    const uint64_t ts = event_ts_ms != 0U ? event_ts_ms : now_ms;
    if (hub->draining_events) {
        ++hub->event_stats.recursion_deferred;
        haus_state_event_t ev{HAUS_STATE_EV_MATTER_ATTR, 2U, endpoint_id, prop_id, node_id, value, ts};
        return enqueueStateEventImpl(*hub, ev);
    }
    const bool ok = reportMatterAttrDirect(*hub, node_id, endpoint_id, prop_id, value, ts, now_ms);
    if (hub->event_ring != nullptr && hub->event_ring->count > 0U) (void)drainEventsImpl(*hub, now_ms);
    return ok;
}
void haus_hub_set_matter_sub_health(haus_hub_t *hub, uint64_t node_id, bool healthy, uint64_t now_ms) {
    if (hub != nullptr && hub->booted) setMatterSubHealthImpl(*hub, node_id, healthy, now_ms);
}
bool haus_hub_update_matter_peer_addr(haus_hub_t *hub, uint64_t node_id, const haus_net_addr_t *addr) {
    return hub != nullptr && hub->booted && addr != nullptr && updateMatterPeerAddrImpl(*hub, node_id, *addr);
}
bool haus_hub_report_state(haus_hub_t *hub, uint32_t device_id, uint16_t property_id, int32_t value,
                           uint8_t origin_kind, uint64_t event_ts_ms, uint64_t now_ms) {
    return hub != nullptr && hub->booted &&
           applyState(*hub, device_id, property_id, value, origin_kind, now_ms,
                      event_ts_ms != 0U ? event_ts_ms : now_ms);
}
bool haus_hub_enqueue_state_event(haus_hub_t *hub, const haus_state_event_t *ev) {
    return hub != nullptr && hub->booted && ev != nullptr && enqueueStateEventImpl(*hub, *ev);
}
uint32_t haus_hub_drain_events(haus_hub_t *hub, uint64_t now_ms) {
    return hub != nullptr && hub->booted ? drainEventsImpl(*hub, now_ms) : 0U;
}
void haus_hub_note_event_overflow(haus_hub_t *hub, uint32_t dropped_count, uint32_t device_id, bool reconcile_matter,
                                  uint64_t now_ms) {
    if (hub != nullptr && hub->booted) noteEventOverflowImpl(*hub, dropped_count, device_id, reconcile_matter, now_ms);
}
bool haus_hub_event_stats(const haus_hub_t *hub, haus_event_stats_t *out) {
    if (hub == nullptr || out == nullptr) return false;
    *out = hub->event_stats;
    return true;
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
    for (const auto &d : hub->devices.slots)
        if (d.in_use != 0U)
            (void)haus_wifi_rec_enqueue_post(&hub->wifi_rec, HAUS_POST_STAGE_LAN_DEVICES, 3U, true, d.device_id,
                                             now_ms, 60000U, onReconnectPoll, hub);
    if (hub->mqtt_cfg.configured) { hub->mqtt_cfg.backoff_failures = 0U; hub->mqtt_cfg.next_reconnect_ms = now_ms; }
    wifiEsphomeReset(*hub, now_ms, false);
    if (hub->hap_peers != nullptr) {
        for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i) {
            if (!hub->hap_peers[i].in_use) continue;
            hub->hap_peers[i].backoff_ms = 2000U;
            hub->hap_peers[i].next_retry_ms = now_ms + static_cast<std::uint64_t>(i) * 500U;
        }
    }
}

haus_wifi_rec_decision_t haus_hub_on_wifi_lost(haus_hub_t *hub, haus_rec_reason_t reason, uint64_t now_ms) {
    haus_wifi_rec_decision_t empty{};
    if (hub == nullptr || !hub->booted) return empty;
    releaseMqtt(*hub);
    setMqttPushHealthAll(*hub, false);
    wifiEsphomeReset(*hub, now_ms, true);
    closeAllHapSessions(*hub);
    if (hub->hap_peers != nullptr)
        for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i)
            if (hub->hap_peers[i].in_use) setHapPeerPushHealth(*hub, i, false);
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
