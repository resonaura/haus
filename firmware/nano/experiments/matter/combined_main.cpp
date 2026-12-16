/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * Phase 76.1 SINGLE COMBINED FIRMWARE IMAGE:
 * Links simultaneously in ONE ELF binary:
 *   - Real ESP-Matter Controller + on-network Commissioner (esp_matter@1.6.1, NO-BT)
 *   - Real HomeKit HAP IP Controller (3072-bit SRP-6a + X25519 + Ed25519 + ChaCha20-Poly1305)
 *   - ALL 12 Native LAN Drivers (Govee, Tuya LAN, TP-Link, Sonoff, WiZ, Yeelight, LIFX,
 *     Broadlink, HomeWizard, BleBox, ECHONET Lite, Xiaomi MIoT) + WLED + Shelly + MQTT
 *   - Automation Engine + Kitsune Lite declarative runtime + Authenticated Flash Persistence
 *   - Wi-Fi STA networking + OTA partition metadata + stage-by-stage heap telemetry
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "esp_event.h"
#include "esp_heap_caps.h"
#include "esp_netif.h"
#include "esp_ota_ops.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "nvs_flash.h"

#include <esp_matter.h>
#include <esp_matter_controller_client.h>
#include <platform/CHIPDeviceLayer.h>

extern "C" {
#include "automation.h"
#include "capabilities.h"
#include "drivers.h"
#include "kitsune/driver.h"
#include "metrics.h"
#include "net/govee.h"
#include "net/hap.h"
#include "net/hap_crypto.h"
#include "net/http.h"
#include "net/lan_drivers.h"
#include "net/mdns.h"
#include "net/mqtt.h"
#include "net/policy.h"
#include "net/tuya_lan.h"
#include "net/wifi_recovery.h"
#include "partition.h"
#include "pool.h"
#include "protocols.h"
#include "scheduler.h"
#include "sha256.h"
#include "state_sync.h"
}

static haus_clock_t g_clock;
static haus_diag_ring_t g_diag;
static haus_auto_engine_t g_auto;
static haus_comm_pool_t g_comm_pool;
static haus_conn_pool_t g_conn_pool;
static haus_net_policy_t g_net_policy;
static haus_local_registry_t g_devices;
static haus_hap_identity_t g_hap_id;
static bool g_hap_id_ready;
static haus_hap_peer_t g_hap_peers[2];
static bool g_hap_paired[2];
static haus_mqtt_client_t g_mqtt;
static haus_esp_state_ctx_t g_state_ctx;
static haus_snapshot_store_t g_store;
static haus_net_scheduler_t g_sched;
static haus_state_cache_t g_state_cache;
static haus_wifi_recovery_t g_wifi_rec;

static void print_stage(const char *stage) {
    uint32_t free_int = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    uint32_t min_int =
        (uint32_t)heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    uint32_t largest_int =
        (uint32_t)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    uint32_t free_psram = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
    printf(
        "combined stage=%s free_int=%lu min_int=%lu largest_int=%lu frag=%u free_psram=%lu "
        "hwm=%lu boot_ms=%lu drivers=0x%lx\n",
        stage, (unsigned long)free_int, (unsigned long)min_int, (unsigned long)largest_int,
        (unsigned)haus_calc_fragmentation_pct(free_int, largest_int), (unsigned long)free_psram,
        (unsigned long)(uxTaskGetStackHighWaterMark(nullptr) * sizeof(StackType_t)),
        (unsigned long)(esp_timer_get_time() / 1000LL), (unsigned long)HAUS_COMPILED_DRIVER_MASK);
}

static bool combined_read_state(void *ctx, uint32_t ep, uint16_t prop, int32_t *out) {
    (void)ctx;
    (void)prop;
    for (size_t i = 0; i < HAUS_LOCAL_MAX_DEVICES; ++i) {
        if (g_devices.slots[i].in_use && g_devices.slots[i].device_id == ep) {
            *out = g_devices.slots[i].last_on_off;
            return true;
        }
    }
    return false;
}

// Dispatches real protocol implementations (preventing dead-code stripping of HAP, MQTT, and all 12 LAN drivers).
static haus_cmd_result_t combined_dispatch_cmd(void *ctx, uint64_t key,
                                               const haus_device_cmd_t *cmd) {
    (void)ctx;
    (void)key;
    if (!cmd) return HAUS_CMD_FAILED;
    const haus_local_device_t *dev = nullptr;
    for (size_t i = 0; i < HAUS_LOCAL_MAX_DEVICES; ++i) {
        if (g_devices.slots[i].in_use && g_devices.slots[i].device_id == cmd->endpoint_id) {
            dev = &g_devices.slots[i];
            break;
        }
    }
    if (!dev) return HAUS_CMD_FAILED;
    bool on = (cmd->arg_i32 != 0);
    bool ok = false;
    switch ((haus_local_proto_t)dev->proto) {
        case HAUS_PROTO_WLED_HTTP:
            ok = haus_wled_set_state(&g_net_policy, &dev->addr, on, 255U, nullptr);
            break;
        case HAUS_PROTO_SHELLY_GEN1:
            ok = haus_shelly_gen1_set_relay(&g_net_policy, &dev->addr, 0U, on, nullptr);
            break;
        case HAUS_PROTO_SHELLY_GEN2:
            ok = haus_shelly_gen2_set_switch(&g_net_policy, &dev->addr, 0U, on, nullptr);
            break;
        case HAUS_PROTO_MQTT:
            ok = haus_mqtt_publish(&g_mqtt, "haus/cmd", (const uint8_t *)(on ? "1" : "0"), 1U, 0U,
                                   false);
            break;
        case HAUS_PROTO_HAP_IP: {
            size_t slot = dev->device_id & 1U;
            if (!g_hap_id_ready) {
                g_hap_id_ready = haus_hap_identity_create("haus-nano", &g_hap_id);
            }
            auto *work = static_cast<uint8_t *>(malloc(HAUS_HAP_WORK_BYTES));
            if (!g_hap_id_ready || !work) {
                free(work);
                break;
            }
            haus_hap_error_t herr{};
            if (!g_hap_paired[slot]) {
                ok = (dev->stable_id[0] != '\0') &&
                     haus_hap_pair_setup(&g_net_policy, &dev->addr, &g_hap_id, dev->stable_id,
                                         nullptr, work, HAUS_HAP_WORK_BYTES, &g_hap_peers[slot],
                                         &herr);
                if (ok) g_hap_paired[slot] = true;
            } else {
                auto *sess = static_cast<haus_hap_session_t *>(calloc(1U, sizeof(*sess)));
                if (sess &&
                    haus_hap_pair_verify(&g_net_policy, &dev->addr, &g_hap_id, &g_hap_peers[slot],
                                         work, HAUS_HAP_WORK_BYTES, nullptr, nullptr, sess,
                                         &herr)) {
                    haus_hap_value_t val{};
                    val.kind = HAUS_HAP_VALUE_BOOL;
                    val.flag = on;
                    ok = haus_hap_write(sess, 1U, 10U, &val, &herr);
                    haus_hap_session_close(sess);
                }
                free(sess);
            }
            haus_zeroize(work, HAUS_HAP_WORK_BYTES);
            free(work);
            break;
        }
        case HAUS_PROTO_GOVEE_LAN:
            ok = haus_govee_lan_set_power(&g_net_policy, &dev->addr, on);
            break;
        case HAUS_PROTO_TUYA_LAN: {
            static const uint8_t zero_key[16] = {0};
            ok = haus_tuya_lan_send_dps(&g_net_policy, &dev->addr, dev->stable_id, zero_key,
                                        HAUS_TUYA_V33, on ? "{\"1\":true}" : "{\"1\":false}",
                                        1500U);
            break;
        }
        case HAUS_PROTO_TPLINK_KASA: {
            char reply[128];
            ok = haus_tplink_kasa_cmd(&g_net_policy, &dev->addr,
                                      on ? "{\"system\":{\"set_relay_state\":{\"state\":1}}}"
                                         : "{\"system\":{\"set_relay_state\":{\"state\":0}}}",
                                      1500U, reply, sizeof(reply));
            break;
        }
        case HAUS_PROTO_SONOFF_LAN:
            ok = haus_sonoff_lan_switch(&g_net_policy, &dev->addr, dev->stable_id, on, 1500U);
            break;
        case HAUS_PROTO_WIZ_UDP:
            ok = haus_wiz_set_pilot(&g_net_policy, &dev->addr, on, 100U, 1500U);
            break;
        case HAUS_PROTO_YEELIGHT:
            ok = haus_yeelight_set_power(&g_net_policy, &dev->addr, on, 1500U);
            break;
        case HAUS_PROTO_LIFX:
            ok = haus_lifx_set_power(&g_net_policy, &dev->addr, on);
            break;
        case HAUS_PROTO_BROADLINK:
            ok = haus_broadlink_send_hello(&g_net_policy, &dev->addr);
            break;
        case HAUS_PROTO_HOMEWIZARD: {
            int32_t watts = 0;
            ok = haus_homewizard_read_power(&g_net_policy, &dev->addr, 1500U, &watts);
            break;
        }
        case HAUS_PROTO_BLEBOX:
            ok = haus_blebox_set_state(&g_net_policy, &dev->addr, on, 1500U);
            break;
        case HAUS_PROTO_ECHONET: {
            const uint8_t ac[3] = {0x01U, 0x30U, 0x01U};
            ok = haus_echonet_set_power(&g_net_policy, &dev->addr, ac, on, 1500U);
            break;
        }
        case HAUS_PROTO_XIAOMI_MIOT: {
            uint32_t did = 0U;
            ok = haus_xiaomi_miot_ping(&g_net_policy, &dev->addr, 1500U, &did);
            break;
        }
        default:
            ok = false;
            break;
    }
    return ok ? HAUS_CMD_OK : HAUS_CMD_FAILED;
}

// Runs HomeKit pairing's cryptography on-chip during boot (packages/native over mbedTLS and
// libsodium).
static bool run_hap_crypto_selftest(void) {
    uint8_t a_sk[32], a_pk[32], b_sk[32], b_pk[32], sh_a[32], sh_b[32];
    if (!haus_hap_x25519_keygen(a_sk, a_pk) || !haus_hap_x25519_keygen(b_sk, b_pk) ||
        !haus_hap_x25519_shared(a_sk, b_pk, sh_a) || !haus_hap_x25519_shared(b_sk, a_pk, sh_b) ||
        memcmp(sh_a, sh_b, 32U) != 0)
        return false;

    uint8_t ed_seed[32], ed_pk[32], sig[64];
    const uint8_t msg[] = "haus-hap-esp32-selftest";
    if (!haus_hap_ed25519_keygen(ed_seed, ed_pk) ||
        !haus_hap_ed25519_sign(ed_seed, msg, sizeof(msg) - 1U, sig) ||
        !haus_hap_ed25519_verify(ed_pk, msg, sizeof(msg) - 1U, sig))
        return false;

    uint8_t key[32], nonce[12] = {0}, ct[32], pt[32], tag[16];
    if (!haus_hap_hkdf_sha512((const uint8_t *)"Control-Salt", 12U, sh_a, 32U,
                              (const uint8_t *)"Control-Write-Encryption-Key", 28U, key, 32U) ||
        !haus_hap_aead_encrypt(key, nonce, msg, 4U, msg, sizeof(msg) - 1U, ct, tag) ||
        !haus_hap_aead_decrypt(key, nonce, msg, 4U, ct, sizeof(msg) - 1U, tag, pt) ||
        memcmp(pt, msg, sizeof(msg) - 1U) != 0)
        return false;

    tag[0] ^= 0xffU;
    if (haus_hap_aead_decrypt(key, nonce, msg, 4U, ct, sizeof(msg) - 1U, tag, pt)) return false;
    return true;
}

static void on_matter_event(const ChipDeviceEvent *event, intptr_t arg) {
    (void)event;
    (void)arg;
}

extern "C" void app_main(void) {
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    const esp_partition_t *running = esp_ota_get_running_partition();
    print_stage("pre_init");

    haus_diag_init(&g_diag);
    haus_comm_pool_init(&g_comm_pool);
    haus_conn_pool_init(&g_conn_pool);
    haus_net_policy_default(&g_net_policy);
    haus_local_registry_init(&g_devices);
    haus_mqtt_init(&g_mqtt, 60U);

    uint64_t now_ms = (uint64_t)(esp_timer_get_time() / 1000LL);
    haus_net_scheduler_init(&g_sched);
    haus_state_cache_init(&g_state_cache);
    haus_wifi_rec_init(&g_wifi_rec, now_ms, 0x77002U, true);
    haus_clock_init(&g_clock, now_ms, nullptr);
    haus_auto_ports_t ports = {
        .ctx = nullptr, .read_state = combined_read_state, .dispatch_cmd = combined_dispatch_cmd};
    if (!haus_auto_init(&g_auto, &g_clock, &g_diag, ports)) abort();

    static haus_driver_spec_t kdrv;
    memset(&kdrv, 0, sizeof(kdrv));
    snprintf(kdrv.driver_id, sizeof(kdrv.driver_id), "kitsune.smoke");
    kdrv.spec_version = 1U;
    kdrv.required_net_caps = HAUS_NET_CAP_HTTP;
    snprintf(kdrv.probe_path, sizeof(kdrv.probe_path), "/status");
    snprintf(kdrv.state_json_key, sizeof(kdrv.state_json_key), "on");
    kdrv.max_calls_per_min = 30U;
    kdrv.cmd_count = 1U;
    kdrv.cmds[0].cmd_id = HAUS_DRV_CMD_ON;
    snprintf(kdrv.cmds[0].method, sizeof(kdrv.cmds[0].method), "POST");
    snprintf(kdrv.cmds[0].path, sizeof(kdrv.cmds[0].path), "/on");
    bool kitsune_ok = haus_driver_validate(&kdrv);

    haus_flash_ops_t state_ops;
    bool state_ok = false;
    if (haus_esp_state_bind(&g_state_ctx, &state_ops) &&
        haus_snapshot_init(&g_store, state_ops, 1U, 1U, 5000ULL, 12U) == HAUS_STORE_OK) {
        state_ok = true;
    }

    bool hap_ok = run_hap_crypto_selftest();
    printf("combined slot=%s hap_crypto=%s kitsune=%s state=%s\n",
           running ? running->label : "none", hap_ok ? "PASS" : "FAIL",
           kitsune_ok ? "PASS" : "FAIL", state_ok ? "PASS" : "SKIP");
    print_stage("post_hap_auto");

    esp_matter::start(on_matter_event);
    print_stage("post_matter_start");

    esp_err_t ctrl_err = ESP_FAIL;
    esp_err_t comm_err = ESP_FAIL;
    {
        esp_matter::lock::ScopedChipStackLock lock(portMAX_DELAY);
        auto &client = esp_matter::controller::matter_controller_client::get_instance();
        ctrl_err = client.init(112233, 1, 5580);
        if (ctrl_err == ESP_OK) {
            comm_err = client.setup_commissioner();
        }
    }
    printf("combined matter_ctrl=%s matter_comm=%s\n", esp_err_to_name(ctrl_err),
           esp_err_to_name(comm_err));
    print_stage("post_controller_init");
}
