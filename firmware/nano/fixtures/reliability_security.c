/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include <assert.h>
#include <netinet/in.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

#include "automation.h"
#include "clock.h"
#include "hbus.h"
#include "kitsune/driver.h"
#include "metrics.h"
#include "net/http.h"
#include "net/mdns.h"
#include "net/policy.h"
#include "pool.h"
#include "protocols.h"
#include "storage.h"

typedef struct {
    uint8_t mem[2][HAUS_SNAPSHOT_SLOT_SIZE];
    int fail_after_writes;
    int writes_seen;
} mem_flash_t;

static bool mf_read(void *ctx, uint8_t slot, uint32_t off, uint8_t *dst, size_t len) {
    mem_flash_t *f = (mem_flash_t *)ctx;
    if (slot > 1U || off + len > HAUS_SNAPSHOT_SLOT_SIZE) return false;
    memcpy(dst, f->mem[slot] + off, len);
    return true;
}

static bool mf_write(void *ctx, uint8_t slot, uint32_t off, const uint8_t *src, size_t len) {
    mem_flash_t *f = (mem_flash_t *)ctx;
    if (slot > 1U || off + len > HAUS_SNAPSHOT_SLOT_SIZE) return false;
    f->writes_seen++;
    if (f->fail_after_writes > 0 && f->writes_seen >= f->fail_after_writes) return false;
    memcpy(f->mem[slot] + off, src, len);
    return true;
}

static bool mf_erase(void *ctx, uint8_t slot) {
    mem_flash_t *f = (mem_flash_t *)ctx;
    if (slot > 1U) return false;
    memset(f->mem[slot], 0xff, HAUS_SNAPSHOT_SLOT_SIZE);
    return true;
}

static bool dummy_read_state(void *ctx, uint32_t ep, uint16_t prop, int32_t *out) {
    (void)ctx;
    (void)ep;
    (void)prop;
    *out = 1;
    return true;
}

static uint32_t g_cmds_dispatched = 0U;
static haus_cmd_result_t dummy_dispatch(void *ctx, uint64_t key, const haus_device_cmd_t *cmd) {
    (void)ctx;
    (void)key;
    (void)cmd;
    g_cmds_dispatched++;
    return HAUS_CMD_OK;
}

static int listen_v4(uint16_t *out_port) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    assert(fd >= 0);
    int yes = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
    struct sockaddr_in sin;
    memset(&sin, 0, sizeof(sin));
    sin.sin_family = AF_INET;
    sin.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    assert(bind(fd, (struct sockaddr *)&sin, sizeof(sin)) == 0);
    socklen_t slen = sizeof(sin);
    assert(getsockname(fd, (struct sockaddr *)&sin, &slen) == 0);
    assert(listen(fd, 4) == 0);
    *out_port = ntohs(sin.sin_port);
    return fd;
}

static void *driver_http_srv(void *arg) {
    int lfd = *(int *)arg;
    for (int i = 0; i < 2; ++i) {
        int cfd = accept(lfd, NULL, NULL);
        if (cfd < 0) break;
        char buf[512];
        ssize_t n = recv(cfd, buf, sizeof(buf) - 1U, 0);
        if (n > 0) {
            buf[n] = '\0';
            const char *body = strstr(buf, "GET /status") ? "{\"power\":\"on\"}" : "{\"ok\":true}";
            char resp[256];
            int rl = snprintf(resp, sizeof(resp),
                              "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                              "Content-Length: %zu\r\nConnection: close\r\n\r\n%s",
                              strlen(body), body);
            (void)send(cfd, resp, (size_t)rl, 0);
        }
        close(cfd);
    }
    close(lfd);
    return NULL;
}

int main(void) {
    // 1. Authenticated HMAC-SHA256 state partition, trust domain separation & power-cut recovery
    mem_flash_t flash;
    memset(&flash, 0xff, sizeof(flash));
    flash.fail_after_writes = 0;
    flash.writes_seen = 0;
    haus_flash_ops_t fops = {.ctx = &flash, .read = mf_read, .write = mf_write, .erase = mf_erase};

    uint8_t zero_key[32] = {0}, prod_key[32], dev_key[32];
    memset(prod_key, 0xaa, sizeof(prod_key));
    memset(dev_key, 0x55, sizeof(dev_key));
    haus_snapshot_store_t st_prod, st_dev;
    // Reject all-zero key!
    assert(haus_snapshot_init_keyed(&st_prod, fops, 1U, 2U, 1000ULL, 60U, HAUS_DOMAIN_PROD,
                                    zero_key) == HAUS_STORE_ERR_AUTH);
    assert(haus_snapshot_init_keyed(&st_prod, fops, 1U, 2U, 1000ULL, 60U, HAUS_DOMAIN_PROD,
                                    prod_key) == HAUS_STORE_OK);
    const uint8_t payload[] = "{\"rules\":12,\"fabric\":1}";
    assert(haus_snapshot_commit(&st_prod, 1000ULL, 1U, payload, (uint32_t)sizeof(payload)) ==
           HAUS_STORE_OK);

    // Dev domain or wrong key MUST NOT mount Prod snapshot!
    assert(haus_snapshot_init_keyed(&st_dev, fops, 1U, 2U, 1000ULL, 60U, HAUS_DOMAIN_DEV, dev_key) ==
           HAUS_STORE_OK);
    assert(!st_dev.mounted);

    // Export Prod backup -> tamper 1 bit -> rejected with AUTH error; import under Dev rejected!
    uint8_t bkp[256];
    size_t bkp_len = 0U;
    assert(haus_snapshot_export(&st_prod, bkp, sizeof(bkp), &bkp_len) == HAUS_STORE_OK);
    assert(haus_snapshot_import(&st_dev, 5000ULL, bkp, bkp_len) == HAUS_STORE_ERR_AUTH);
    bkp[bkp_len - 2U] ^= 0x01U;
    assert(haus_snapshot_import(&st_prod, 5000ULL, bkp, bkp_len) == HAUS_STORE_ERR_AUTH);

    // Simulate power cut mid-commit (fails before trailer written) -> previous slot stays intact!
    flash.writes_seen = 0;
    flash.fail_after_writes = 2; // Header + payload fail before commit trailer
    assert(haus_snapshot_commit(&st_prod, 3000ULL, 1U, payload, (uint32_t)sizeof(payload)) ==
           HAUS_STORE_ERR_IO);
    flash.fail_after_writes = 0;
    haus_snapshot_store_t recovered;
    assert(haus_snapshot_init_keyed(&recovered, fops, 1U, 2U, 1000ULL, 60U, HAUS_DOMAIN_PROD,
                                    prod_key) == HAUS_STORE_OK);
    assert(recovered.mounted && recovered.active_generation == 1ULL);

    // 2. Flash write amplification & 1-year endurance simulation (1 commit / 2 h = 4,380 commits/yr)
    mem_flash_t wear_flash;
    memset(&wear_flash, 0xff, sizeof(wear_flash));
    wear_flash.fail_after_writes = 0;
    haus_flash_ops_t wops = {
        .ctx = &wear_flash, .read = mf_read, .write = mf_write, .erase = mf_erase};
    haus_snapshot_store_t wear_st;
    assert(haus_snapshot_init_keyed(&wear_st, wops, 1U, 1U, 60000ULL, 12U, HAUS_DOMAIN_PROD,
                                    prod_key) == HAUS_STORE_OK);
    uint8_t state_buf[512];
    memset(state_buf, 0x33, sizeof(state_buf));
    for (uint64_t hr = 0; hr < 8760ULL; hr += 2ULL) {
        assert(haus_snapshot_commit(&wear_st, (hr + 1ULL) * 3600000ULL, 1U, state_buf,
                                    sizeof(state_buf)) == HAUS_STORE_OK);
    }
    // Each of the 2 A/B slots sees half the erases -> 2,190 erases/slot/year = 2.19% of 100k P/E!
    assert(wear_st.flash_erases == 4380ULL);
    double waf = (double)wear_st.raw_bytes_written / (double)wear_st.logical_bytes_written;
    assert(waf < 1.15);

    // 3. HBus v2 cryptographic auth, domain isolation, and cross-reboot replay defense
    uint8_t bus_key[32], hnonce[16], cnonce[16];
    memset(bus_key, 0x77, sizeof(bus_key));
    memset(hnonce, 0x11, sizeof(hnonce));
    memset(cnonce, 0x22, sizeof(cnonce));
    haus_cp_supervisor_t sup;
    haus_cp_sup_init(&sup, 10U, 15000U, 3U);
    assert(haus_cp_sup_establish_auth(&sup, HAUS_DOMAIN_PROD, bus_key, hnonce, cnonce, 1U, 1U, 1U,
                                      2U, 0x07U, 1000ULL));

    haus_hbus_frame_t tx, rx;
    memset(&tx, 0, sizeof(tx));
    tx.abi_version = 2U;
    tx.msg_type = HAUS_HBUS_MSG_HEARTBEAT;
    tx.session_id = sup.session_id;
    tx.seq = 1U;
    tx.payload_len = 4U;
    memcpy(tx.payload, "ping", 4U);
    uint8_t wire[HAUS_HBUS_MAX_ENCODED];
    size_t wlen = haus_hbus_pack_auth(&tx, sup.session_key, sup.domain, sup.host_boot_epoch,
                                      sup.cp_boot_epoch, wire, sizeof(wire));
    assert(wlen > 0U);
    assert(haus_hbus_unpack_auth(wire, wlen, sup.session_key, sup.domain, sup.host_boot_epoch,
                                 sup.cp_boot_epoch, &rx));
    assert(rx.authenticated && haus_cp_sup_accept_frame(&sup, &rx, 2000ULL));
    // Replay same seq -> rejected!
    assert(!haus_cp_sup_accept_frame(&sup, &rx, 2100ULL));
    // Wrong domain -> rejected!
    assert(!haus_hbus_unpack_auth(wire, wlen, sup.session_key, HAUS_DOMAIN_DEV, sup.host_boot_epoch,
                                  sup.cp_boot_epoch, &rx));
    // Tamper payload -> rejected!
    uint8_t tampered[HAUS_HBUS_MAX_ENCODED];
    memcpy(tampered, wire, wlen);
    tampered[6] ^= 0x01U;
    assert(!haus_hbus_unpack_auth(tampered, wlen, sup.session_key, sup.domain, sup.host_boot_epoch,
                                  sup.cp_boot_epoch, &rx));
    // Coprocessor reboots -> boot_epoch increments -> old pre-reboot frame strictly rejected!
    uint8_t old_wire[HAUS_HBUS_MAX_ENCODED];
    memcpy(old_wire, wire, wlen);
    haus_cp_sup_on_reboot(&sup, false, 11U);
    assert(!haus_cp_sup_accept_frame(&sup, &rx, 3000ULL));
    assert(haus_cp_sup_establish_auth(&sup, HAUS_DOMAIN_PROD, bus_key, hnonce, cnonce,
                                      sup.host_boot_epoch, sup.cp_boot_epoch, 1U, 2U, 0x07U,
                                      3100ULL));
    assert(!haus_hbus_unpack_auth(old_wire, wlen, sup.session_key, sup.domain, sup.host_boot_epoch,
                                  sup.cp_boot_epoch, &rx));
    // Hosted OTA blocked unless both armed and manifest verified
    assert(!haus_cp_sup_allow_ota_op(&sup, false));
    assert(!haus_cp_sup_allow_ota_op(&sup, true));
    sup.signed_ota_armed = true;
    assert(haus_cp_sup_allow_ota_op(&sup, true));

    // 4. Variable-complexity automation arena: fit MAX_RULES simple rules, compact on delete!
    haus_clock_t clk;
    haus_diag_ring_t diag;
    haus_clock_init(&clk, 1000ULL, NULL);
    haus_diag_init(&diag);
    haus_auto_ports_t ports = {.ctx = NULL, .read_state = dummy_read_state, .dispatch_cmd = dummy_dispatch};
    haus_auto_engine_t eng;
    assert(haus_auto_init(&eng, &clk, &diag, ports));

    haus_rule_t simple;
    memset(&simple, 0, sizeof(simple));
    simple.enabled = 1U;
    simple.trigger_count = 1U;
    simple.triggers[0].kind = HAUS_TRIG_EVENT;
    simple.triggers[0].u.event.event_type_id = 7U;
    simple.step_count = 1U;
    simple.steps[0].kind = HAUS_STEP_DEVICE_CMD;
    simple.steps[0].u.cmd.endpoint_id = 10U;
    simple.steps[0].u.cmd.command_id = 1U;
    for (uint32_t i = 1; i <= HAUS_MAX_RULES; ++i) {
        simple.rule_id = i;
        assert(haus_auto_register_rule(&eng, &simple));
    }
    haus_arena_usage_t u = haus_auto_arena_usage(&eng);
    assert(u.rules_used == HAUS_MAX_RULES && u.triggers_used == HAUS_MAX_RULES &&
           u.steps_used == HAUS_MAX_RULES);
    // Unregister half -> compaction reclaims every single trigger/step slot cleanly!
    for (uint32_t i = 1; i <= HAUS_MAX_RULES / 2U; ++i) {
        assert(haus_auto_unregister_rule(&eng, i * 2U));
    }
    u = haus_auto_arena_usage(&eng);
    assert(u.rules_used == HAUS_MAX_RULES / 2U && u.triggers_used == HAUS_MAX_RULES / 2U &&
           u.steps_used == HAUS_MAX_RULES / 2U);
    // Remaining odd rules still execute cleanly after compaction!
    g_cmds_dispatched = 0U;
    assert(haus_auto_dispatch_event(&eng, 7U, 1U, 999ULL) > 0U && g_cmds_dispatched > 0U);

    // 5. 7-stage memory profiler, AUTO_ONLY critical-transport guarantee, BLE release & conn pool LRU
    haus_degrade_policy_t ap = haus_degrade_policy(HAUS_DEGRADE_AUTO_ONLY);
    assert(!ap.allow_discovery && !ap.allow_commissioning && ap.allow_critical_transport &&
           ap.allow_local_automation && ap.allow_ota_recovery);

    haus_mem_profile_t prof;
    haus_mem_profile_init(&prof);
    const uint32_t stage_free[HAUS_MEM_STAGE_COUNT] = {
        240000U, 210000U, 155000U, 148000U, 128000U, 118000U, 209200U};
    for (int s = 0; s < HAUS_MEM_STAGE_COUNT; ++s) {
        haus_runtime_metrics_t m = {0};
        m.free_internal_bytes = stage_free[s];
        m.largest_free_block_bytes = stage_free[s] / 2U;
        m.fragmentation_pct = haus_calc_fragmentation_pct(m.free_internal_bytes,
                                                          m.largest_free_block_bytes);
        haus_mem_profile_record(&prof, (haus_mem_stage_t)s, &m, (uint64_t)(s + 1) * 1000ULL);
    }
    assert(haus_mem_profile_verify_release(&prof, HAUS_MEM_STAGE_WIFI_UP, 2048U));

    haus_comm_pool_t cpool;
    haus_comm_pool_init(&cpool);
    haus_lifetime_mgr_t lm;
    haus_lifetime_init(&lm, true, 180000U);
    for (int cycle = 0; cycle < 10; ++cycle) {
        assert(haus_lifetime_begin_commissioning(&lm, true, (uint64_t)cycle * 5000ULL));
        uint8_t *b = haus_comm_pool_acquire(&cpool, 512U);
        assert(b != NULL);
        memset(b, 0xee, 512U);
        assert(haus_lifetime_end_commissioning(&lm, &cpool, false));
        assert(b[0] == 0U && b[511] == 0U); // Wiped on release!
    }
    assert(lm.commissioning_cycles == 10U && lm.ble_releases == 10U);

    // Shared connection pool protects critical automation slots from LRU eviction
    haus_conn_pool_t connp;
    haus_conn_pool_init(&connp);
    int evicted = -1;
    for (uint32_t d = 1; d <= HAUS_CONN_POOL_CAP; ++d) {
        haus_conn_slot_t *cs =
            haus_conn_pool_acquire(&connp, d, 1U, d == 1U, d * 100ULL, &evicted);
        assert(cs != NULL);
        cs->fd = (int)(100 + d);
    }
    // Device 1 is oldest BUT critical -> eviction MUST pick device 2 (fd=102)!
    haus_conn_slot_t *cs_new =
        haus_conn_pool_acquire(&connp, 99U, 4U, false, 9999ULL, &evicted);
    assert(cs_new != NULL && evicted == 102 && connp.evictions == 1U);

    // 6. Kitsune Lite declarative haus.driver.v1 E2E + security checks
    haus_driver_spec_t drv;
    memset(&drv, 0, sizeof(drv));
    snprintf(drv.driver_id, sizeof(drv.driver_id), "shelly-plug-v1");
    drv.spec_version = 1U;
    drv.required_net_caps = HAUS_NET_CAP_HTTP;
    snprintf(drv.probe_path, sizeof(drv.probe_path), "/status");
    snprintf(drv.state_json_key, sizeof(drv.state_json_key), "power");
    drv.max_calls_per_min = 2U;
    drv.cmd_count = 1U;
    drv.cmds[0].cmd_id = HAUS_DRV_CMD_SET_LEVEL;
    snprintf(drv.cmds[0].method, sizeof(drv.cmds[0].method), "POST");
    snprintf(drv.cmds[0].path, sizeof(drv.cmds[0].path), "/set");
    snprintf(drv.cmds[0].body_tmpl, sizeof(drv.cmds[0].body_tmpl), "%s", "{\"bri\":%d}");
    assert(haus_driver_validate(&drv));

    // Reject path traversal and format-string injection!
    haus_driver_spec_t bad_drv = drv;
    snprintf(bad_drv.cmds[0].body_tmpl, sizeof(bad_drv.cmds[0].body_tmpl), "%s", "{\"x\":\"%s\"}");
    assert(!haus_driver_validate(&bad_drv));
    bad_drv = drv;
    snprintf(bad_drv.probe_path, sizeof(bad_drv.probe_path), "/../etc/passwd");
    assert(!haus_driver_validate(&bad_drv));

    uint16_t dport = 0U;
    int dlfd = listen_v4(&dport);
    pthread_t dthr;
    assert(pthread_create(&dthr, NULL, driver_http_srv, &dlfd) == 0);
    haus_net_policy_t lo;
    haus_net_policy_default(&lo);
    lo.allow_loopback = true;
    haus_net_addr_t daddr = haus_addr_ipv4(127, 0, 0, 1, dport);
    haus_driver_quota_t dq = {0};
    char pval[32] = {0};
    assert(haus_driver_poll_state(&drv, &lo, &daddr, &dq, 1000ULL, pval, sizeof(pval)) &&
           strcmp(pval, "on") == 0);
    assert(haus_driver_exec_cmd(&drv, &lo, &daddr, &dq, 2000ULL, HAUS_DRV_CMD_SET_LEVEL, 128));
    // 3rd call in same minute MUST hit rate limit!
    assert(!haus_driver_exec_cmd(&drv, &lo, &daddr, &dq, 3000ULL, HAUS_DRV_CMD_SET_LEVEL, 64));
    assert(dq.rate_limited == 1U);
    pthread_join(dthr, NULL);

    // 7. Nuanced Matter admission matrix check
    haus_matter_admission_t wroom_onnet =
        haus_matter_controller_evaluate(4U, 0U, 210U, 1536U, false, true);
    haus_matter_admission_t wroom_ble =
        haus_matter_controller_evaluate(4U, 0U, 210U, 1536U, true, true);
    haus_matter_admission_t wroom_sdk =
        haus_matter_controller_evaluate(4U, 0U, 210U, 1536U, false, false);
    haus_matter_admission_t s3_2m =
        haus_matter_controller_evaluate(8U, 2U, 190U, 3072U, true, true);
    assert(wroom_onnet.mode == HAUS_MATTER_MODE_ON_NETWORK_CLIENT);
    assert(wroom_ble.mode == HAUS_MATTER_MODE_UNAVAILABLE &&
           wroom_ble.limit_kind == HAUS_MATTER_LIMIT_PHYSICAL_FLASH_OTA);
    assert(wroom_sdk.mode == HAUS_MATTER_MODE_UNAVAILABLE &&
           wroom_sdk.limit_kind == HAUS_MATTER_LIMIT_SDK_OVERHEAD);
    assert(s3_2m.mode == HAUS_MATTER_MODE_FULL_BLE);

    printf("Reliability & negative security suite passed (WAF=%.3f, compact_rules=%u, engine=%zu B)\n",
           waf, (unsigned)HAUS_MAX_RULES, sizeof(haus_auto_engine_t));
    return 0;
}
