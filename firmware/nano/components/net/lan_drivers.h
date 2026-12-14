/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "policy.h"

/* Regional LAN embedded drivers compile-time gated by HAUS_DRV_* flags (no BLE, zero heap). */

#if defined(HAUS_DRV_TPLINK) || defined(HAUS_DRV_ALL)
void haus_kasa_xor_encode(const uint8_t *in, uint8_t *out, size_t len);
void haus_kasa_xor_decode(const uint8_t *in, uint8_t *out, size_t len);
bool haus_tplink_kasa_cmd(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                          const char *json_cmd, uint32_t timeout_ms, char *out_json,
                          size_t out_cap);
#endif

#if defined(HAUS_DRV_SONOFF) || defined(HAUS_DRV_ALL)
bool haus_sonoff_lan_switch(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                            const char *device_id, bool on, uint32_t timeout_ms);
#endif

#if defined(HAUS_DRV_WIZ) || defined(HAUS_DRV_ALL)
bool haus_wiz_set_pilot(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                        uint8_t dimming, uint32_t timeout_ms);
#endif

#if defined(HAUS_DRV_YEELIGHT) || defined(HAUS_DRV_ALL)
bool haus_yeelight_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                             uint32_t timeout_ms);
#endif

#if defined(HAUS_DRV_LIFX) || defined(HAUS_DRV_ALL)
size_t haus_lifx_build_set_power(uint8_t out[42], uint32_t source_id, bool on, uint32_t duration_ms);
bool haus_lifx_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on);
#endif

#if defined(HAUS_DRV_BROADLINK) || defined(HAUS_DRV_ALL)
size_t haus_broadlink_build_hello(uint8_t out[48], const uint8_t local_ip[4], uint16_t local_port);
bool haus_broadlink_send_hello(const haus_net_policy_t *policy, const haus_net_addr_t *addr);
#endif

#if defined(HAUS_DRV_HOMEWIZARD) || defined(HAUS_DRV_ALL)
bool haus_homewizard_read_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                                uint32_t timeout_ms, int32_t *out_watts);
#endif

#if defined(HAUS_DRV_BLEBOX) || defined(HAUS_DRV_ALL)
bool haus_blebox_set_state(const haus_net_policy_t *policy, const haus_net_addr_t *addr, bool on,
                           uint32_t timeout_ms);
#endif

#if defined(HAUS_DRV_ECHONET) || defined(HAUS_DRV_ALL)
size_t haus_echonet_build_frame(uint8_t *out, size_t cap, uint16_t tid, const uint8_t deoj[3],
                                uint8_t esv, uint8_t epc, const uint8_t *edt, uint8_t pdc);
bool haus_echonet_set_power(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                            const uint8_t deoj[3], bool on, uint32_t timeout_ms);
#endif

#if defined(HAUS_DRV_XIAOMI) || defined(HAUS_DRV_ALL)
size_t haus_xiaomi_build_hello(uint8_t out[32]);
bool haus_xiaomi_miot_ping(const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                           uint32_t timeout_ms, uint32_t *out_did);
#endif
