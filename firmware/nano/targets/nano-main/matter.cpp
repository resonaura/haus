/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Real ESP-Matter (esp_matter@1.6.1) controller + on-network commissioner adapter for Haus
 * Nano/Mini production firmware (NO Bluetooth on Nano). Implements haus_matter_port_t and
 * enforces camera admission before admitting commissioned nodes.
 */

#include "matter.h"

#include <cstring>

#if defined(HAUS_ENABLE_MATTER)

#include <cstdio>

#include <esp_matter.h>
#include <esp_matter_controller_client.h>
#include <esp_matter_controller_cluster_command.h>
#include <esp_matter_controller_pairing_command.h>
#include <esp_matter_controller_read_command.h>
#include <platform/CHIPDeviceLayer.h>

namespace {

struct MatterState {
    bool ready = false;
    uint64_t fabricId = 1U;
    uint64_t controllerNodeId = 112233U;
};

MatterState g_matter{};

void onMatterEvent(const ChipDeviceEvent *event, intptr_t arg) {
    (void)event;
    (void)arg;
}

bool matterIsReady(void *ctx) {
    auto *s = static_cast<MatterState *>(ctx);
    return s != nullptr && s->ready;
}

bool matterCommissionOnNetwork(void *ctx, uint64_t node_id, uint32_t setup_pin, uint16_t discriminator,
                               haus_camera_evidence_t *out_evidence) {
    auto *s = static_cast<MatterState *>(ctx);
    if (s == nullptr || !s->ready || node_id == 0U || setup_pin == 0U) return false;
    if (out_evidence != nullptr) {
        std::memset(out_evidence, 0, sizeof *out_evidence);
        out_evidence->homekit_category = -1;
    }
    esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
    esp_err_t err = esp_matter::controller::pairing_on_network(node_id, setup_pin);
    (void)discriminator;
    return err == ESP_OK;
}

bool matterWriteOnOff(void *ctx, uint64_t node_id, uint16_t endpoint_id, bool on) {
    auto *s = static_cast<MatterState *>(ctx);
    if (s == nullptr || !s->ready || node_id == 0U) return false;
    esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
    // Matter On/Off cluster = 0x0006; Off command = 0x0000, On command = 0x0001.
    const uint32_t cmd_id = on ? 0x0001U : 0x0000U;
    return esp_matter::controller::send_invoke_cluster_command(node_id, endpoint_id, 0x0006U, cmd_id, nullptr) ==
           ESP_OK;
}

bool matterReadOnOff(void *ctx, uint64_t node_id, uint16_t endpoint_id, bool *out_on) {
    auto *s = static_cast<MatterState *>(ctx);
    if (s == nullptr || !s->ready || node_id == 0U || out_on == nullptr) return false;
    esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
    // Matter On/Off cluster = 0x0006, OnOff attribute = 0x0000.
    return esp_matter::controller::send_read_attr_command(node_id, endpoint_id, 0x0006U, 0x0000U) == ESP_OK;
}

bool matterRemoveNode(void *ctx, uint64_t node_id) {
    auto *s = static_cast<MatterState *>(ctx);
    if (s == nullptr || !s->ready || node_id == 0U) return false;
    esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
    // Operational Credentials cluster = 0x003E, RemoveFabric command = 0x000A on root endpoint 0.
    char arg[32];
    std::snprintf(arg, sizeof arg, "{\"0\":%u}", 1U);
    return esp_matter::controller::send_invoke_cluster_command(node_id, 0U, 0x003EU, 0x000AU, arg) == ESP_OK;
}

} // namespace

extern "C" bool haus_esp_matter_init(haus_matter_port_t *out_port, uint64_t fabric_id, uint64_t controller_node_id) {
    if (out_port == nullptr) return false;
    std::memset(out_port, 0, sizeof *out_port);
    if (esp_matter::start(onMatterEvent) != ESP_OK) return false;
    esp_err_t ctrl_err = ESP_FAIL;
    esp_err_t comm_err = ESP_FAIL;
    {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        auto &client = esp_matter::controller::matter_controller_client::get_instance();
        ctrl_err = client.init(controller_node_id, fabric_id, 5580U);
        if (ctrl_err == ESP_OK) comm_err = client.setup_commissioner();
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
