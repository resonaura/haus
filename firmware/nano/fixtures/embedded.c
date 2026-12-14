/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include "capabilities.h"
#include "hbus.h"
#include "metrics.h"
#include "pool.h"
#include "protocols.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static void test_metrics_and_degradation(void) {
    assert(haus_calc_fragmentation_pct(100000U, 100000U) == 0U);
    assert(haus_calc_fragmentation_pct(100000U, 40000U) == 60U);
    assert(haus_calc_fragmentation_pct(0U, 0U) == 100U);

    haus_heap_thresholds_t thr = haus_default_heap_thresholds(false);
    haus_runtime_metrics_t m;
    memset(&m, 0, sizeof(m));
    m.free_internal_bytes = 90000U;
    m.largest_free_block_bytes = 70000U;
    m.fragmentation_pct = haus_calc_fragmentation_pct(m.free_internal_bytes, m.largest_free_block_bytes);
    assert(haus_eval_degradation(&m, &thr) == HAUS_DEGRADE_NORMAL);
    assert(haus_admit_subsystem(HAUS_DEGRADE_NORMAL, false));

    // High fragmentation sheds discovery while preserving critical automations/OTA.
    m.free_internal_bytes = 60000U;
    m.largest_free_block_bytes = 20000U;
    m.fragmentation_pct = haus_calc_fragmentation_pct(m.free_internal_bytes, m.largest_free_block_bytes);
    assert(haus_eval_degradation(&m, &thr) == HAUS_DEGRADE_SHED_DISCOVERY);
    assert(!haus_admit_subsystem(HAUS_DEGRADE_SHED_DISCOVERY, false));
    assert(haus_admit_subsystem(HAUS_DEGRADE_SHED_DISCOVERY, true));

    // Exhausted heap forces AUTO_ONLY degradation cleanly.
    m.free_internal_bytes = 12000U;
    m.largest_free_block_bytes = 8000U;
    m.fragmentation_pct = haus_calc_fragmentation_pct(m.free_internal_bytes, m.largest_free_block_bytes);
    assert(haus_eval_degradation(&m, &thr) == HAUS_DEGRADE_AUTO_ONLY);
    assert(!haus_admit_subsystem(HAUS_DEGRADE_AUTO_ONLY, false));
    assert(haus_admit_subsystem(HAUS_DEGRADE_AUTO_ONLY, true));
}

static void test_pool_backoff_and_stream_parser(void) {
    haus_comm_pool_t pool;
    haus_comm_pool_init(&pool);
    uint8_t *ptrs[HAUS_COMM_POOL_SLOTS];
    for (size_t i = 0; i < HAUS_COMM_POOL_SLOTS; ++i) {
        ptrs[i] = haus_comm_pool_acquire(&pool, 256U);
        assert(ptrs[i] != NULL);
        memset(ptrs[i], 0xA5, HAUS_COMM_BLOCK_BYTES);
    }
    // Pool exhaustion returns NULL cleanly without OOM/fragmentation.
    assert(haus_comm_pool_acquire(&pool, 64U) == NULL);
    assert(haus_comm_pool_acquire(&pool, HAUS_COMM_BLOCK_BYTES + 1U) == NULL);
    assert(pool.alloc_failures == 2U && pool.peak_used == HAUS_COMM_POOL_SLOTS);

    // Release wipes sensitive scratch bytes to zero.
    uint8_t *first = ptrs[0];
    assert(haus_comm_pool_release(&pool, first));
    for (size_t b = 0; b < HAUS_COMM_BLOCK_BYTES; ++b) assert(first[b] == 0U);
    assert(!haus_comm_pool_release(&pool, first)); // Double-release rejected.
    for (size_t i = 1; i < HAUS_COMM_POOL_SLOTS; ++i) assert(haus_comm_pool_release(&pool, ptrs[i]));

    // 1000 commissioning acquire/release cycles stay bounded with zero fragmentation.
    for (int i = 0; i < 1000; ++i) {
        uint8_t *p = haus_comm_pool_acquire(&pool, 512U);
        assert(p != NULL);
        assert(haus_comm_pool_release(&pool, p));
    }

    // Exponential backoff caps cleanly and resets on recovery.
    haus_backoff_t b;
    haus_backoff_init(&b, 1000U, 10000U);
    assert(haus_backoff_record_failure(&b, 100ULL) == 1000U);
    assert(!haus_backoff_ready(&b, 500ULL) && haus_backoff_ready(&b, 1100ULL));
    assert(haus_backoff_record_failure(&b, 1100ULL) == 2000U);
    assert(haus_backoff_record_failure(&b, 3100ULL) == 4000U);
    assert(haus_backoff_record_failure(&b, 7100ULL) == 8000U);
    assert(haus_backoff_record_failure(&b, 15100ULL) == 10000U);
    haus_backoff_reset(&b);
    assert(haus_backoff_record_failure(&b, 20000ULL) == 1000U);

    // Streaming JSON extractor works byte-by-byte and rejects oversized streams.
    const char *sample = "{\"info\":{\"mac\":\"60019423b441\",\"name\":\"Desk\"},\"state\":{\"on\":true,\"bri\":180}}";
    haus_json_stream_t s_mac, s_bri, s_bomb;
    haus_json_stream_init(&s_mac, "mac", 1024U);
    haus_json_stream_init(&s_bri, "bri", 1024U);
    haus_json_stream_init(&s_bomb, "bri", 16U);
    for (size_t i = 0; sample[i] != '\0'; ++i) {
        uint8_t byte = (uint8_t)sample[i];
        haus_json_stream_feed(&s_mac, &byte, 1U);
        haus_json_stream_feed(&s_bri, &byte, 1U);
        haus_json_stream_feed(&s_bomb, &byte, 1U);
    }
    assert(haus_json_stream_found(&s_mac) && strcmp(s_mac.value, "60019423b441") == 0);
    assert(haus_json_stream_found(&s_bri) && strcmp(s_bri.value, "180") == 0);
    assert(!haus_json_stream_found(&s_bomb) && s_bomb.state == 5U);
}

static void test_mini_hbus_and_ota_bypass_guard(void) {
    haus_hbus_frame_t tx, rx;
    memset(&tx, 0, sizeof(tx));
    tx.abi_version = 1U;
    tx.msg_type = HAUS_HBUS_MSG_HEARTBEAT;
    tx.session_id = 0x11223344U;
    tx.seq = 1U;
    tx.payload_len = 5U;
    tx.payload[0] = 0x00U; // Embedded zero exercises COBS stuffing.
    tx.payload[1] = 0xAAU;
    tx.payload[2] = 0x00U;
    tx.payload[3] = 0x55U;
    tx.payload[4] = 0xFFU;

    uint8_t wire[HAUS_HBUS_MAX_ENCODED];
    size_t n = haus_hbus_pack(&tx, wire, sizeof(wire));
    assert(n > 0U);
    for (size_t i = 0; i < n; ++i) assert(wire[i] != 0U); // COBS never contains 0x00 delimiter.
    assert(haus_hbus_unpack(wire, n, &rx));
    assert(rx.session_id == tx.session_id && rx.seq == 1U && rx.payload_len == 5U);
    assert(memcmp(rx.payload, tx.payload, 5U) == 0);

    // 1-bit wire tamper rejected by CRC-16.
    wire[n / 2U] ^= 0x01U;
    assert(!haus_hbus_unpack(wire, n, &rx));

    haus_cp_supervisor_t sup;
    haus_cp_sup_init(&sup, 0x11223344U, 10000U, 2U);
    assert(!haus_cp_sup_negotiate(&sup, 3U, 4U, 1U, 100ULL)); // Incompatible ABI rejected.
    uint8_t bkey[32], hn[16], cn[16];
    memset(bkey, 0x42, sizeof(bkey));
    memset(hn, 0x11, sizeof(hn));
    memset(cn, 0x22, sizeof(cn));
    assert(haus_cp_sup_establish_auth(&sup, HAUS_DOMAIN_DEV, bkey, hn, cn, 1U, 1U, 1U, 2U, 0x07U,
                                      100ULL));
    assert(sup.negotiated_abi == 2U && sup.state == HAUS_CP_STATE_ONLINE);
    tx.abi_version = 2U;
    n = haus_hbus_pack_auth(&tx, sup.session_key, sup.domain, sup.host_boot_epoch, sup.cp_boot_epoch,
                            wire, sizeof(wire));
    assert(n > 0U && haus_hbus_unpack_auth(wire, n, sup.session_key, sup.domain, sup.host_boot_epoch,
                                           sup.cp_boot_epoch, &rx));

    assert(haus_cp_sup_accept_frame(&sup, &rx, 1000ULL));
    assert(!haus_cp_sup_accept_frame(&sup, &rx, 1100ULL)); // Replay seq=1 rejected!
    rx.seq = 2U;
    rx.session_id = 0x99999999U;
    assert(!haus_cp_sup_accept_frame(&sup, &rx, 1200ULL)); // Foreign session rejected!

    // Unarmed or unverified Hosted System OTA bypass MUST be blocked.
    assert(!haus_cp_sup_allow_ota_op(&sup, false));
    assert(!haus_cp_sup_allow_ota_op(&sup, true));
    sup.signed_ota_armed = true;
    assert(!haus_cp_sup_allow_ota_op(&sup, false));
    assert(haus_cp_sup_allow_ota_op(&sup, true));
    assert(sup.blocked_ota_attempts == 3U);

    // Watchdog detects stuck coprocessor, clears OTA arming, rotates session, and faults past cap.
    assert(!haus_cp_sup_watchdog_tick(&sup, 5000ULL, 2U));
    assert(haus_cp_sup_watchdog_tick(&sup, 12000ULL, 0x22334455U));
    assert(sup.state == HAUS_CP_STATE_STUCK_RESETTING && !sup.signed_ota_armed &&
           sup.session_id == 0x22334455U);
}

static void test_protocols_and_capabilities(void) {
    haus_capabilities_t wroom_caps = haus_target_capabilities(false);
    char json[320];
    assert(haus_capabilities_format_json(&wroom_caps, json, sizeof(json)) > 0);
    assert(strstr(json, "\"schema\":\"haus.caps.v1\"") != NULL);
    // Design mask from the generated registry: hub.core (code 1) set, camera.live (55) absent.
    assert(strstr(json, "\"capSchema\":1,\"design\":\"ee") != NULL);
    assert((wroom_caps.design_mask[HAUS_CAP_CAMERA_LIVE >> 3] &
            (1U << (HAUS_CAP_CAMERA_LIVE & 7U))) == 0U);
    char tiny[64];
    assert(haus_capabilities_format_json(&wroom_caps, tiny, sizeof(tiny)) == -1);
    assert(strstr(json, "\"product\":\"nano\"") != NULL);
    assert(strstr(json, "\"chip\":\"esp32\"") != NULL);
    assert(strstr(json, "\"ble\":false") != NULL);
    assert((wroom_caps.radio_flags & HAUS_CAP_RADIO_BLE) == 0U);
    assert((wroom_caps.radio_flags & HAUS_CAP_PROV_SOFTAP) != 0U);

    // Nuanced Matter admission: WROOM admits minimal on-network client, rejects BLE on 1536 KiB slot.
    haus_matter_admission_t w_onnet =
        haus_matter_controller_evaluate(4U, 0U, 200U, 1536U, false, true);
    haus_matter_admission_t w_ble =
        haus_matter_controller_evaluate(4U, 0U, 200U, 1536U, true, true);
    haus_matter_admission_t s3_full =
        haus_matter_controller_evaluate(16U, 8U, 180U, 4096U, true, true);
    assert(w_onnet.mode == HAUS_MATTER_MODE_ON_NETWORK_CLIENT);
    assert(w_ble.mode == HAUS_MATTER_MODE_UNAVAILABLE &&
           w_ble.limit_kind == HAUS_MATTER_LIMIT_PHYSICAL_FLASH_OTA);
    assert(s3_full.mode == HAUS_MATTER_MODE_FULL_BLE);

    // Local device registry enforces IPv4 + IPv6 local policy (rejects public IPs & unscoped fe80::).
    haus_net_policy_t pol;
    haus_net_policy_default(&pol);
    haus_local_registry_t reg;
    haus_local_registry_init(&reg);
    haus_net_addr_t pub4 = haus_addr_ipv4(8U, 8U, 8U, 8U, 80U);
    haus_net_addr_t lan4 = haus_addr_ipv4(192U, 168U, 1U, 50U, 80U);
    uint8_t fe80[16] = {0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1};
    haus_net_addr_t ll_bad = haus_addr_ipv6(fe80, 0U, 5540U);
    haus_net_addr_t ll_ok = haus_addr_ipv6(fe80, 2U, 5540U);
    assert(!haus_local_registry_upsert(&reg, &pol, 1U, HAUS_PROTO_WLED_HTTP, &pub4, "aa:bb"));
    assert(haus_local_registry_upsert(&reg, &pol, 1U, HAUS_PROTO_WLED_HTTP, &lan4, "aa:bb") &&
           reg.count == 1U);
    assert(!haus_local_registry_upsert(&reg, &pol, 2U, HAUS_PROTO_MATTER_WIFI, &ll_bad, "m-2"));
    assert(haus_local_registry_upsert(&reg, &pol, 2U, HAUS_PROTO_MATTER_WIFI, &ll_ok, "m-2") &&
           reg.count == 2U);

    // HAP IP TLV8 decoder & malformed length rejection.
    const uint8_t valid_tlv[] = {0x06U, 0x01U, 0x01U, 0x03U, 0x04U, 0xDE, 0xAD, 0xBE, 0xEF};
    const uint8_t *val_ptr = NULL;
    size_t val_len = 0U;
    assert(haus_tlv8_validate(valid_tlv, sizeof(valid_tlv)));
    assert(haus_tlv8_find(valid_tlv, sizeof(valid_tlv), 0x03U, &val_ptr, &val_len));
    assert(val_len == 4U && val_ptr[0] == 0xDE && val_ptr[3] == 0xEF);
    const uint8_t trunc_tlv[] = {0x03U, 0x08U, 0x01U, 0x02U};
    assert(!haus_tlv8_validate(trunc_tlv, sizeof(trunc_tlv)));
    assert(!haus_tlv8_find(trunc_tlv, sizeof(trunc_tlv), 0x03U, &val_ptr, &val_len));
}

int main(void) {
    test_metrics_and_degradation();
    test_pool_backoff_and_stream_parser();
    test_mini_hbus_and_ota_bypass_guard();
    test_protocols_and_capabilities();
    puts("Nano/Mini metrics, pool, HBus, HAP TLV8 and protocol fixture passed");
    return 0;
}
