/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Production ESP-Matter (esp_matter@1.6.1) controller + on-network commissioner adapter for
 * Haus Nano/Mini firmware (NO Bluetooth on Nano). Uses official CHIP/ESP-Matter IM APIs
 * directly with split commMutex/ioMutex, long+short discriminators, direct IPv4/IPv6,
 * per-endpoint streaming Descriptor inspection, multi-cluster invoke/read, and per-node
 * multi-path auto-resubscribing ReadClient lifecycle.
 */

#include "matter.h"
#include "prod_guards.h"

#include <cstring>

#if defined(HAUS_ENABLE_MATTER) && HAUS_ENABLE_MATTER

#include "matter-ops.hpp"
#include "matter-sub.hpp"
#include "matter-trust.hpp"

namespace {

using namespace haus::matter_adapter;

void onMatterEvent(const ChipDeviceEvent *event, intptr_t arg) {
    (void)arg;
    if (!event) return;
    if (event->Type == chip::DeviceLayer::DeviceEventType::kInterfaceIpAddressChanged) {
        // Trigger operational address refresh on next subscription tick if IP changed.
        for (auto &slot : g_matter.subs) {
            if (slot.nodeId != 0U && g_matter.eventCb != nullptr) {
                haus_matter_event_t ev{};
                ev.kind = HAUS_MATTER_EV_SUB_HEALTH;
                ev.node_id = slot.nodeId;
                ev.value = 0;
                ev.ts_ms = monoMsNow();
                g_matter.eventCb(g_matter.eventCtx, &ev);
            }
        }
    }
}

void onUnpairDone(chip::NodeId remoteNodeId, CHIP_ERROR status) {
    if (g_matter.removeInFlight && g_matter.removeNodeId == remoteNodeId) {
        g_matter.removeInFlight = false;
        g_matter.removeOk = (status == CHIP_NO_ERROR);
        if (g_matter.removeSem) xSemaphoreGive(g_matter.removeSem);
    }
}

void teardownSubLocked(MatterState *s, uint64_t node_id) {
    for (auto &slot : s->subs) {
        if ((slot.client != nullptr || slot.pending) && slot.nodeId == node_id) {
            auto *c = slot.client;
            auto *op = slot.op;
            slot = SubSlot{};
            if (op != nullptr) op->cancel();
            if (c != nullptr) chip::Platform::Delete(c);
            if (op != nullptr) chip::Platform::Delete(op);
        }
    }
}

bool matterRemoveNodeLocked(MatterState *s, uint64_t node_id) {
    if (!s || !s->ready || node_id == 0U) return false;
    (void)xSemaphoreTake(s->removeSem, 0);
    esp_err_t err = ESP_FAIL;
    {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        teardownSubLocked(s, node_id);
        s->removeInFlight = true;
        s->removeOk = false;
        s->removeNodeId = node_id;
        err = esp_matter::controller::matter_controller_client::get_instance().unpair(node_id, onUnpairDone);
        if (err != ESP_OK) s->removeInFlight = false;
    }
    if (err != ESP_OK) return false;
    if (xSemaphoreTake(s->removeSem, pdMS_TO_TICKS(8000)) != pdTRUE) {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        s->removeInFlight = false;
        return false;
    }
    esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
    return s->removeOk;
}

void probeDescriptors(uint64_t nodeId, haus_matter_comm_res_t &res) {
    if (xSemaphoreTake(g_matter.ioMutex, pdMS_TO_TICKS(10000)) != pdTRUE) return;
    (void)xSemaphoreTake(g_matter.ioSem, 0);
    esp_err_t err = ESP_FAIL;
    {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        g_matter.evEndpointCount = 0U;
        g_matter.evCameraDetected = false;
        g_matter.evTruncated = false;
        const uint32_t seq = ++g_matter.ioSeq;
        if (auto *op = chip::Platform::New<HausReadOp>(HausReadOp::Mode::Descriptor, 0U, 0U, seq))
            err = op->start(nodeId);
    }
    if (err == ESP_OK && xSemaphoreTake(g_matter.ioSem, pdMS_TO_TICKS(8000)) != pdTRUE) {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        ++g_matter.ioSeq;
    }
    {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        res.camera_detected = g_matter.evCameraDetected;
        res.truncated = g_matter.evTruncated;
        res.ep_count = g_matter.evEndpointCount;
        for (size_t i = 0U; i < res.ep_count && i < HAUS_MATTER_MAX_NODE_EPS; ++i)
            res.endpoints[i] = g_matter.evEndpoints[i];
    }
    xSemaphoreGive(g_matter.ioMutex);
}

bool matterIsReady(void *ctx) {
    auto *s = static_cast<MatterState *>(ctx);
    return s != nullptr && s->ready;
}

bool matterCommissionEx(void *ctx, const haus_matter_comm_req_t *req, haus_matter_comm_res_t *res) {
    auto *s = static_cast<MatterState *>(ctx);
    if (!s || !s->ready || !req || !res || req->node_id == 0U || req->setup_pin == 0U) return false;
    std::memset(res, 0, sizeof *res);
    res->err = HAUS_MATTER_COMM_INTERNAL;
    if (xSemaphoreTake(s->commMutex, pdMS_TO_TICKS(500)) != pdTRUE) {
        res->err = HAUS_MATTER_COMM_BUSY;
        return false;
    }

    (void)xSemaphoreTake(s->commSem, 0);
    bool started = false;
    {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        ++s->commSeq;
        g_commDelegate.expectedSeq = s->commSeq;
        s->commNodeId = req->node_id;
        s->commPin = req->setup_pin;
        s->commDisc = req->discriminator;
        s->commShortDisc = req->is_short_discriminator;
        s->commInFlight = true;
        s->commSuccess = false;
        s->commCancelled = false;
        s->commErr = HAUS_MATTER_COMM_TIMEOUT;
        std::memset(&s->commPeerAddr, 0, sizeof s->commPeerAddr);
        auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
        if (comm && comm->GetPairingDelegate() == nullptr) {
            comm->RegisterPairingDelegate(&g_commDelegate);
            if (req->direct_addr.family != HAUS_ADDR_NONE) {
                chip::Inet::IPAddress ip{};
                if (hausAddrToChipIp(req->direct_addr, ip)) {
                    s->commPeerAddr = req->direct_addr;
                    chip::Transport::PeerAddress peer = chip::Transport::PeerAddress::UDP(ip, req->direct_addr.port);
                    chip::RendezvousParameters rparams =
                        chip::RendezvousParameters().SetSetupPINCode(req->setup_pin).SetPeerAddress(peer);
                    chip::Controller::CommissioningParameters cparams;
                    if (comm->PairDevice(req->node_id, rparams, cparams) == CHIP_NO_ERROR) started = true;
                }
            } else {
                comm->RegisterDeviceDiscoveryDelegate(&g_commDelegate);
                const auto ftype = req->is_short_discriminator ? chip::Dnssd::DiscoveryFilterType::kShortDiscriminator
                                                               : chip::Dnssd::DiscoveryFilterType::kLongDiscriminator;
                chip::Dnssd::DiscoveryFilter filter(ftype, req->discriminator);
                if (comm->DiscoverCommissionableNodes(filter) == CHIP_NO_ERROR) started = true;
            }
            if (!started) {
                comm->RegisterDeviceDiscoveryDelegate(nullptr);
                comm->RegisterPairingDelegate(nullptr);
                s->commInFlight = false;
            }
        } else {
            s->commInFlight = false;
            res->err = HAUS_MATTER_COMM_BUSY;
        }
    }

    const uint32_t waitMs = req->timeout_ms != 0U ? req->timeout_ms : 45000U;
    bool ok = false;
    if (started && xSemaphoreTake(s->commSem, pdMS_TO_TICKS(waitMs)) == pdTRUE) {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        ok = s->commSuccess;
        res->err = s->commErr;
        if (ok) res->peer_addr = s->commPeerAddr;
    } else if (started) {
        {
            esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
            auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
            if (comm) {
                comm->RegisterDeviceDiscoveryDelegate(nullptr);
                comm->RegisterPairingDelegate(nullptr);
                (void)comm->StopPairing(req->node_id);
            }
            res->err = s->commCancelled ? HAUS_MATTER_COMM_CANCELLED : HAUS_MATTER_COMM_TIMEOUT;
            s->commInFlight = false;
            ++s->commSeq;
        g_commDelegate.expectedSeq = s->commSeq;
        }
    }
    if (started && !ok && (res->err == HAUS_MATTER_COMM_CANCELLED || res->err == HAUS_MATTER_COMM_TIMEOUT)) {
        if (xSemaphoreTake(s->ioMutex, pdMS_TO_TICKS(5000)) == pdTRUE) {
            (void)matterRemoveNodeLocked(s, req->node_id);
            xSemaphoreGive(s->ioMutex);
        }
    }
    if (ok) probeDescriptors(req->node_id, *res);
    xSemaphoreGive(s->commMutex);
    return ok;
}

bool matterCancelCommission(void *ctx) {
    auto *s = static_cast<MatterState *>(ctx);
    if (!s || !s->ready) return false;
    esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
    if (!s->commInFlight) return false;
    s->commCancelled = true;
    s->commInFlight = false;
    s->commSuccess = false;
    s->commErr = HAUS_MATTER_COMM_CANCELLED;
    ++s->commSeq;
    auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
    if (comm) {
        comm->RegisterDeviceDiscoveryDelegate(nullptr);
        comm->RegisterPairingDelegate(nullptr);
        (void)comm->StopPairing(s->commNodeId);
    }
    if (s->commSem) xSemaphoreGive(s->commSem);
    return true;
}

bool matterCommissionOnNetwork(void *ctx, uint64_t node_id, uint32_t setup_pin, uint16_t discriminator,
                               haus_camera_evidence_t *out_evidence, haus_net_addr_t *out_peer_addr) {
    haus_matter_comm_req_t req{};
    req.node_id = node_id;
    req.setup_pin = setup_pin;
    req.discriminator = discriminator;
    req.timeout_ms = 30000U;
    haus_matter_comm_res_t res{};
    const bool ok = matterCommissionEx(ctx, &req, &res);
    if (out_peer_addr) *out_peer_addr = res.peer_addr;
    if (out_evidence) {
        std::memset(out_evidence, 0, sizeof *out_evidence);
        out_evidence->homekit_category = -1;
        static uint32_t legacyDts[HAUS_MATTER_MAX_NODE_EPS]{};
        if (res.camera_detected) {
            legacyDts[0] = haus::camera::kDeviceTypes[0];
            out_evidence->matter_device_types = legacyDts;
            out_evidence->matter_device_type_count = 1U;
        } else if (!res.truncated && res.ep_count > 0U) {
            for (size_t i = 0U; i < res.ep_count; ++i) legacyDts[i] = res.endpoints[i].device_type;
            out_evidence->matter_device_types = legacyDts;
            out_evidence->matter_device_type_count = res.ep_count;
        }
    }
    return ok;
}

bool matterWriteCmd(void *ctx, uint64_t node_id, uint16_t endpoint_id, uint16_t cmd_id, int32_t arg) {
    auto *s = static_cast<MatterState *>(ctx);
    if (!s || !s->ready || node_id == 0U) return false;
    if (xSemaphoreTake(s->ioMutex, pdMS_TO_TICKS(10000)) != pdTRUE) return false;
    (void)xSemaphoreTake(s->ioSem, 0);
    esp_err_t err = ESP_FAIL;
    {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        const uint32_t seq = ++s->ioSeq;
        s->ioOk = false;
        if (auto *op = chip::Platform::New<HausCmdOp>(endpoint_id, cmd_id, arg, seq)) err = op->start(node_id);
    }
    bool ok = false;
    if (err == ESP_OK && xSemaphoreTake(s->ioSem, pdMS_TO_TICKS(8000)) == pdTRUE) {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        ok = s->ioOk;
    } else {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        ++s->ioSeq;
    }
    xSemaphoreGive(s->ioMutex);
    return ok;
}

bool matterWriteOnOff(void *ctx, uint64_t node_id, uint16_t endpoint_id, bool on) {
    return matterWriteCmd(ctx, node_id, endpoint_id, HAUS_CMD_SET_ON_OFF, on ? 1 : 0);
}

bool matterReadState(void *ctx, uint64_t node_id, uint16_t endpoint_id, uint32_t cap_mask,
                     haus_matter_read_result_t *out) {
    auto *s = static_cast<MatterState *>(ctx);
    if (!s || !s->ready || node_id == 0U || !out) return false;
    std::memset(out, 0, sizeof *out);
    if (xSemaphoreTake(s->ioMutex, pdMS_TO_TICKS(10000)) != pdTRUE) return false;
    (void)xSemaphoreTake(s->ioSem, 0);
    esp_err_t err = ESP_FAIL;
    {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        const uint32_t seq = ++s->ioSeq;
        s->readCapMask = cap_mask != 0U ? cap_mask : haus::matter::kCapOnOff;
        s->readRes = haus_matter_read_result_t{};
        if (auto *op = chip::Platform::New<HausReadOp>(HausReadOp::Mode::State, endpoint_id, s->readCapMask, seq))
            err = op->start(node_id);
    }
    bool ok = false;
    if (err == ESP_OK && xSemaphoreTake(s->ioSem, pdMS_TO_TICKS(8000)) == pdTRUE) {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        *out = s->readRes;
        ok = out->count > 0U;
    } else {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        ++s->ioSeq;
    }
    xSemaphoreGive(s->ioMutex);
    return ok;
}

bool matterReadOnOff(void *ctx, uint64_t node_id, uint16_t endpoint_id, bool *out_on) {
    if (!out_on) return false;
    haus_matter_read_result_t r{};
    if (!matterReadState(ctx, node_id, endpoint_id, haus::matter::kCapOnOff, &r)) return false;
    for (uint8_t i = 0U; i < r.count; ++i) {
        if (r.props[i] == HAUS_PROP_ON_OFF) {
            *out_on = r.vals[i] != 0;
            return true;
        }
    }
    return false;
}

bool matterSubscribeNode(void *ctx, uint64_t node_id, const haus_matter_ep_desc_t *eps, size_t ep_count,
                         bool force_reset) {
    auto *s = static_cast<MatterState *>(ctx);
    if (!s || !s->ready || node_id == 0U || !eps || ep_count == 0U) return false;
    esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
    if (force_reset) teardownSubLocked(s, node_id);
    SubSlot *freeSlot = nullptr;
    for (auto &slot : s->subs) {
        if ((slot.client != nullptr || slot.pending) && slot.nodeId == node_id) return true;
        if (slot.client == nullptr && !slot.pending && freeSlot == nullptr) freeSlot = &slot;
    }
    if (freeSlot == nullptr) return false;
    auto *op = chip::Platform::New<HausSubscribeOp>(node_id, eps, ep_count);
    if (op == nullptr) return false;
    *freeSlot = {node_id, true, false, nullptr, op};
    return op->start() == ESP_OK;
}

bool matterSubscribeOnOff(void *ctx, uint64_t node_id, uint16_t endpoint_id) {
    haus_matter_ep_desc_t ep{static_cast<uint16_t>(endpoint_id == 0U ? 1U : endpoint_id), 0U, 0U,
                             haus::matter::kCapOnOff};
    return matterSubscribeNode(ctx, node_id, &ep, 1U, false);
}

void matterSetReportCallback(void *ctx, haus_matter_report_fn cb, void *hub_ctx) {
    auto *s = static_cast<MatterState *>(ctx);
    if (!s) return;
    esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
    s->reportCb = cb;
    s->reportCtx = hub_ctx;
}

void matterSetEventCallback(void *ctx, haus_matter_event_fn cb, void *hub_ctx) {
    auto *s = static_cast<MatterState *>(ctx);
    if (!s) return;
    esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
    s->eventCb = cb;
    s->eventCtx = hub_ctx;
}

bool matterRemoveNode(void *ctx, uint64_t node_id) {
    auto *s = static_cast<MatterState *>(ctx);
    if (!s || !s->ready || node_id == 0U) return false;
    if (xSemaphoreTake(s->ioMutex, pdMS_TO_TICKS(10000)) != pdTRUE) return false;
    const bool ok = matterRemoveNodeLocked(s, node_id);
    xSemaphoreGive(s->ioMutex);
    return ok;
}

} // namespace

extern "C" bool haus_esp_matter_init(haus_matter_port_t *out_port, uint64_t fabric_id, uint64_t controller_node_id) {
    if (out_port == nullptr || fabric_id == 0U || controller_node_id == 0U) return false;
    std::memset(out_port, 0, sizeof *out_port);
    if (!g_matter.commMutex) g_matter.commMutex = xSemaphoreCreateMutex();
    if (!g_matter.ioMutex) g_matter.ioMutex = xSemaphoreCreateMutex();
    if (!g_matter.commSem) g_matter.commSem = xSemaphoreCreateBinary();
    if (!g_matter.ioSem) g_matter.ioSem = xSemaphoreCreateBinary();
    if (!g_matter.removeSem) g_matter.removeSem = xSemaphoreCreateBinary();
    if (!g_matter.commMutex || !g_matter.ioMutex || !g_matter.commSem || !g_matter.ioSem || !g_matter.removeSem)
        return false;

    if (esp_matter::start(onMatterEvent) != ESP_OK) return false;
    esp_err_t ctrl_err = ESP_FAIL;
    esp_err_t comm_err = ESP_FAIL;
    {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
#if defined(CONFIG_CUSTOM_ATTESTATION_TRUST_STORE) || defined(CONFIG_CUSTOM_OPERATIONAL_CREDS_ISSUER)
        haus::matter_trust::installCustomTrust();
#endif
        auto &client = esp_matter::controller::matter_controller_client::get_instance();
        ctrl_err = client.init(controller_node_id, fabric_id, 5580U);
        if (ctrl_err == ESP_OK) comm_err = client.setup_commissioner();
#if defined(CONFIG_CUSTOM_OPERATIONAL_CREDS_ISSUER) && CONFIG_CUSTOM_OPERATIONAL_CREDS_ISSUER
        if (ctrl_err == ESP_OK && comm_err == ESP_OK) {
            auto *comm = client.get_commissioner();
            comm_err = comm != nullptr ? haus::matter_trust::installFabricIpk(*comm) : ESP_FAIL;
        }
#endif
    }
    if (ctrl_err != ESP_OK || comm_err != ESP_OK) return false;
    g_matter.ready = true;
    g_matter.fabricId = fabric_id;
    g_matter.controllerNodeId = controller_node_id;
    out_port->ctx = &g_matter;
    out_port->is_ready = matterIsReady;
    out_port->commission_on_network = matterCommissionOnNetwork;
    out_port->write_on_off = matterWriteOnOff;
    out_port->read_on_off = matterReadOnOff;
    out_port->subscribe_on_off = matterSubscribeOnOff;
    out_port->set_report_callback = matterSetReportCallback;
    out_port->remove_node = matterRemoveNode;
    out_port->commission_ex = matterCommissionEx;
    out_port->cancel_commission = matterCancelCommission;
    out_port->write_cmd = matterWriteCmd;
    out_port->read_state = matterReadState;
    out_port->subscribe_node = matterSubscribeNode;
    out_port->set_event_callback = matterSetEventCallback;
    return true;
}

#else

extern "C" bool haus_esp_matter_init(haus_matter_port_t *out_port, uint64_t fabric_id, uint64_t controller_node_id) {
    (void)fabric_id;
    (void)controller_node_id;
    if (out_port != nullptr) std::memset(out_port, 0, sizeof *out_port);
    return false;
}

#endif
