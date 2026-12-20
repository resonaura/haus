/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Production ESP-Matter (esp_matter@1.6.1) controller + on-network commissioner adapter for
 * Haus Nano/Mini firmware (NO Bluetooth on Nano). Calls the official CHIP/ESP-Matter
 * Interaction Model APIs directly (avoiding the 410 KB CLI DataModelLogger bloat):
 *   - Real async PASE/CASE commissioning with DeviceAttestationVerifier preserved
 *   - Discriminator filtering and real operational peer IPv4/IPv6 capture (no 127.0.0.1)
 *   - Descriptor cluster (0x001D) TLV inspection (DeviceTypeList & ServerList) for camera admission
 *   - Direct async On/Off Invoke, Read, Subscribe (auto_resubscribe=true), and CurrentFabricRemover
 */

#include "matter.h"
#include "prod_guards.h"

#include <cstring>

#if defined(HAUS_ENABLE_MATTER) && HAUS_ENABLE_MATTER

#include "matter-ops.hpp"
#include "matter-trust.hpp"

namespace {

using namespace haus::matter_adapter;

void onMatterEvent(const ChipDeviceEvent *event, intptr_t arg) {
    (void)event;
    (void)arg;
}

void onUnpairDone(chip::NodeId remoteNodeId, CHIP_ERROR status) {
    if (g_matter.removeInFlight && g_matter.removeNodeId == remoteNodeId) {
        g_matter.removeInFlight = false;
        g_matter.removeOk = (status == CHIP_NO_ERROR);
        if (g_matter.removeSem) xSemaphoreGive(g_matter.removeSem);
    }
}

bool matterRemoveNodeLocked(MatterState *s, uint64_t node_id) {
    if (!s || !s->ready || node_id == 0U) return false;
    (void)xSemaphoreTake(s->removeSem, 0);
    esp_err_t err = ESP_FAIL;
    {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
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

void probeDescriptorEvidence(uint64_t nodeId, haus_camera_evidence_t *outEv) {
    (void)xSemaphoreTake(g_matter.ioSem, 0);
    esp_err_t err = ESP_FAIL;
    {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        g_matter.evDeviceTypeCount = 0U;
        g_matter.evClusterIdCount = 0U;
        g_matter.evCameraDetected = false;
        g_matter.evTruncated = false;
        const uint32_t seq = ++g_matter.ioSeq;
        if (auto *op = chip::Platform::New<HausReadOp>(HausReadOp::Mode::Descriptor, 0U, seq)) err = op->start(nodeId);
    }
    if (err == ESP_OK && xSemaphoreTake(g_matter.ioSem, pdMS_TO_TICKS(8000)) != pdTRUE) {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        ++g_matter.ioSeq; // Fence any late callback before leaving probe scope.
    }
    if (outEv) {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        if (g_matter.evCameraDetected) {
            // Preserve camera refusal even when a multi-endpoint device exceeded fixed descriptor arrays.
            g_matter.evDeviceTypes[0] = haus::camera::kDeviceTypes[0];
            g_matter.evDeviceTypeCount = 1U;
            outEv->matter_device_types = g_matter.evDeviceTypes;
            outEv->matter_device_type_count = 1U;
            outEv->matter_clusters = nullptr;
            outEv->matter_cluster_count = 0U;
        } else if (g_matter.evTruncated) {
            // Fail closed on incomplete descriptor inspection so camera endpoints cannot hide past array bounds.
            outEv->matter_device_types = nullptr;
            outEv->matter_device_type_count = 0U;
            outEv->matter_clusters = nullptr;
            outEv->matter_cluster_count = 0U;
        } else {
            outEv->matter_device_types = g_matter.evDeviceTypes;
            outEv->matter_device_type_count = g_matter.evDeviceTypeCount;
            outEv->matter_clusters = g_matter.evClusterIds;
            outEv->matter_cluster_count = g_matter.evClusterIdCount;
        }
    }
}

bool matterIsReady(void *ctx) {
    auto *s = static_cast<MatterState *>(ctx);
    return s != nullptr && s->ready;
}

bool matterCommissionOnNetwork(void *ctx, uint64_t node_id, uint32_t setup_pin, uint16_t discriminator,
                               haus_camera_evidence_t *out_evidence, haus_net_addr_t *out_peer_addr) {
    auto *s = static_cast<MatterState *>(ctx);
    if (!s || !s->ready || node_id == 0U || setup_pin == 0U) return false;
    if (out_evidence) {
        std::memset(out_evidence, 0, sizeof *out_evidence);
        out_evidence->homekit_category = -1;
    }
    if (out_peer_addr) std::memset(out_peer_addr, 0, sizeof *out_peer_addr);
    if (xSemaphoreTake(s->opMutex, pdMS_TO_TICKS(35000)) != pdTRUE) return false;

    (void)xSemaphoreTake(s->commSem, 0);
    bool started = false;
    {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        ++s->commSeq;
        s->commNodeId = node_id;
        s->commPin = setup_pin;
        s->commDisc = discriminator;
        s->commInFlight = true;
        s->commSuccess = false;
        std::memset(&s->commPeerAddr, 0, sizeof s->commPeerAddr);
        auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
        if (comm && comm->GetPairingDelegate() == nullptr) {
            comm->RegisterDeviceDiscoveryDelegate(&g_commDelegate);
            comm->RegisterPairingDelegate(&g_commDelegate);
            chip::Dnssd::DiscoveryFilter filter(chip::Dnssd::DiscoveryFilterType::kLongDiscriminator, discriminator);
            if (comm->DiscoverCommissionableNodes(filter) == CHIP_NO_ERROR) {
                started = true;
            } else {
                comm->RegisterDeviceDiscoveryDelegate(nullptr);
                comm->RegisterPairingDelegate(nullptr);
                s->commInFlight = false;
            }
        } else {
            s->commInFlight = false;
        }
    }

    bool ok = false;
    if (started && xSemaphoreTake(s->commSem, pdMS_TO_TICKS(30000)) == pdTRUE) {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        ok = s->commSuccess;
        if (ok && out_peer_addr) *out_peer_addr = s->commPeerAddr;
    } else if (started) {
        {
            esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
            auto *comm = esp_matter::controller::matter_controller_client::get_instance().get_commissioner();
            if (comm) {
                comm->RegisterDeviceDiscoveryDelegate(nullptr);
                comm->RegisterPairingDelegate(nullptr);
                (void)comm->StopPairing(node_id);
            }
            s->commInFlight = false;
            ++s->commSeq;
        }
        (void)matterRemoveNodeLocked(s, node_id);
    }
    if (ok) probeDescriptorEvidence(node_id, out_evidence);
    xSemaphoreGive(s->opMutex);
    return ok;
}

bool matterWriteOnOff(void *ctx, uint64_t node_id, uint16_t endpoint_id, bool on) {
    auto *s = static_cast<MatterState *>(ctx);
    if (!s || !s->ready || node_id == 0U) return false;
    if (xSemaphoreTake(s->opMutex, pdMS_TO_TICKS(10000)) != pdTRUE) return false;
    (void)xSemaphoreTake(s->ioSem, 0);
    esp_err_t err = ESP_FAIL;
    {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        const uint32_t seq = ++s->ioSeq;
        s->ioOk = false;
        if (auto *op = chip::Platform::New<HausInvokeOp>(endpoint_id, on ? kCmdOn : kCmdOff, seq))
            err = op->start(node_id);
    }
    bool ok = false;
    if (err == ESP_OK && xSemaphoreTake(s->ioSem, pdMS_TO_TICKS(8000)) == pdTRUE) {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        ok = s->ioOk;
    } else {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        ++s->ioSeq; // Invalidate late callback before releasing opMutex.
    }
    xSemaphoreGive(s->opMutex);
    return ok;
}

bool matterReadOnOff(void *ctx, uint64_t node_id, uint16_t endpoint_id, bool *out_on) {
    auto *s = static_cast<MatterState *>(ctx);
    if (!s || !s->ready || node_id == 0U || !out_on) return false;
    if (xSemaphoreTake(s->opMutex, pdMS_TO_TICKS(10000)) != pdTRUE) return false;
    (void)xSemaphoreTake(s->ioSem, 0);
    esp_err_t err = ESP_FAIL;
    {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        const uint32_t seq = ++s->ioSeq;
        s->readGotBool = false;
        s->readBoolVal = false;
        if (auto *op = chip::Platform::New<HausReadOp>(HausReadOp::Mode::OnOff, endpoint_id, seq))
            err = op->start(node_id);
    }
    bool ok = false;
    if (err == ESP_OK && xSemaphoreTake(s->ioSem, pdMS_TO_TICKS(8000)) == pdTRUE) {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        ok = s->readGotBool;
        if (ok) *out_on = s->readBoolVal;
    } else {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        ++s->ioSeq; // Invalidate late callback before releasing opMutex.
    }
    xSemaphoreGive(s->opMutex);
    return ok;
}

bool matterSubscribeOnOff(void *ctx, uint64_t node_id, uint16_t endpoint_id) {
    auto *s = static_cast<MatterState *>(ctx);
    if (!s || !s->ready || node_id == 0U) return false;
    esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
    SubSlot *freeSlot = nullptr;
    for (auto &slot : s->subs) {
        if ((slot.client != nullptr || slot.pending) && slot.nodeId == node_id && slot.endpointId == endpoint_id)
            return true;
        if (slot.client == nullptr && !slot.pending && freeSlot == nullptr) freeSlot = &slot;
    }
    if (freeSlot == nullptr) return false;
    auto *op = chip::Platform::New<HausSubscribeOp>(node_id, endpoint_id);
    if (op == nullptr) return false;
    *freeSlot = {node_id, endpoint_id, true, nullptr, op};
    return op->start() == ESP_OK;
}

void matterSetReportCallback(void *ctx, haus_matter_report_fn cb, void *hub_ctx) {
    auto *s = static_cast<MatterState *>(ctx);
    if (!s) return;
    esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
    s->reportCb = cb;
    s->reportCtx = hub_ctx;
}

bool matterRemoveNode(void *ctx, uint64_t node_id) {
    auto *s = static_cast<MatterState *>(ctx);
    if (!s || !s->ready || node_id == 0U) return false;
    if (xSemaphoreTake(s->opMutex, pdMS_TO_TICKS(10000)) != pdTRUE) return false;
    const bool ok = matterRemoveNodeLocked(s, node_id);
    xSemaphoreGive(s->opMutex);
    return ok;
}

} // namespace

extern "C" bool haus_esp_matter_init(haus_matter_port_t *out_port, uint64_t fabric_id, uint64_t controller_node_id) {
    if (out_port == nullptr || fabric_id == 0U || controller_node_id == 0U) return false;
    std::memset(out_port, 0, sizeof *out_port);
    if (!g_matter.opMutex) g_matter.opMutex = xSemaphoreCreateMutex();
    if (!g_matter.commSem) g_matter.commSem = xSemaphoreCreateBinary();
    if (!g_matter.ioSem) g_matter.ioSem = xSemaphoreCreateBinary();
    if (!g_matter.removeSem) g_matter.removeSem = xSemaphoreCreateBinary();
    if (!g_matter.opMutex || !g_matter.commSem || !g_matter.ioSem || !g_matter.removeSem) return false;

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
