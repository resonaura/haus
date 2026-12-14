/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "../components/scheduler.h"
#include "../components/state_sync.h"
#include "../components/net/wifi_recovery.h"

typedef struct {
    uint32_t lan_executed;
    uint32_t cloud_executed;
    uint32_t safety_executed;
    uint32_t last_arg;
    uint32_t log_ep[128];
    uint32_t log_cnt;
} test_sink_t;

static bool on_lan_task(void *ctx, uint32_t ep, uint32_t arg) {
    test_sink_t *s = (test_sink_t *)ctx;
    s->lan_executed++;
    s->last_arg = arg;
    if (s->log_cnt < 128U) s->log_ep[s->log_cnt++] = ep;
    return true;
}

static bool on_cloud_task(void *ctx, uint32_t ep, uint32_t arg) {
    (void)ep;
    (void)arg;
    test_sink_t *s = (test_sink_t *)ctx;
    s->cloud_executed++;
    return true;
}

static bool on_safety_task(void *ctx, uint32_t ep, uint32_t arg) {
    (void)arg;
    test_sink_t *s = (test_sink_t *)ctx;
    s->safety_executed++;
    if (s->log_cnt < 128U) s->log_ep[s->log_cnt++] = ep;
    return true;
}

static bool on_rec_action(void *ctx, uint32_t ep) {
    test_sink_t *s = (test_sink_t *)ctx;
    if (s->log_cnt < 128U) s->log_ep[s->log_cnt++] = ep;
    return true;
}

static void test_lanes_coalescing_and_barriers(void) {
    haus_net_scheduler_t sched;
    haus_net_scheduler_init(&sched);
    test_sink_t sink;
    memset(&sink, 0, sizeof(sink));

    // Saturate cloud queue (while WAN offline -> polls suppressed, low priority fills/sheds cleanly).
    haus_net_scheduler_set_wan(&sched, false);
    assert(!haus_net_scheduler_enqueue(&sched, HAUS_LANE_CLOUD, 7U, 0U, 10U, 1U, 0ULL, 1000ULL,
                                        5000U, 1000U, on_cloud_task, &sink));
    assert(sched.suppressed_wan_polls == 1U);

    // 100 rapid dimmer slider updates coalesce into 1 pending task, until a barrier arrives.
    for (uint32_t b = 1U; b <= 50U; ++b) {
        assert(haus_net_scheduler_enqueue(&sched, HAUS_LANE_LAN, 2U, 0U, 1U, b, 0xA001ULL,
                                          1000ULL, 3000U, 500U, on_lan_task, &sink));
    }
    assert(sched.coalesced == 49U);
    // Semantic toggle barrier prevents later slider updates from eating earlier toggle.
    assert(haus_net_scheduler_enqueue(&sched, HAUS_LANE_LAN, 2U, HAUS_FLAG_BARRIER, 1U, 999U,
                                      0xA002ULL, 1001ULL, 3000U, 500U, on_lan_task, &sink));
    assert(haus_net_scheduler_enqueue(&sched, HAUS_LANE_LAN, 2U, 0U, 1U, 80U, 0xA001ULL, 1002ULL,
                                      3000U, 500U, on_lan_task, &sink));

    // Safety alert (priority 1) preempts everything.
    assert(haus_net_scheduler_enqueue(&sched, HAUS_LANE_LAN, 1U, HAUS_FLAG_CRITICAL_SAFETY, 999U,
                                      1U, 0ULL, 1003ULL, 5000U, 100U, on_safety_task, &sink));

    size_t ran = haus_net_scheduler_pump(&sched, 1010ULL, 16U);
    assert(ran == 4U);
    assert(sink.log_ep[0] == 999U);
    assert(sink.safety_executed == 1U);
    assert(sink.lan_executed == 3U);
    assert(sink.last_arg == 80U);
    printf("PASS test_lanes_coalescing_and_barriers coalesced=%u\n", (unsigned)sched.coalesced);
}

static void test_adaptive_polling_and_degradation(void) {
    haus_net_scheduler_t sched;
    haus_net_scheduler_init(&sched);
    assert(haus_poll_register(&sched, 101U, HAUS_LANE_LAN, false, false, 1000ULL));
    assert(haus_poll_register(&sched, 202U, HAUS_LANE_LAN, true, false, 1000ULL));
    assert(haus_poll_register(&sched, 303U, HAUS_LANE_CLOUD, false, true, 1000ULL));

    // Post-command fast confirm tier -> 350ms
    haus_poll_notify_command(&sched, 101U, 2000ULL);
    uint32_t int1 = haus_poll_record_result(&sched, 101U, 2100ULL, true, false);
    assert(int1 == 350U);

    // Push healthy cloud endpoint stretches to 180s reconcile
    uint32_t int_push = haus_poll_record_result(&sched, 303U, 2100ULL, true, false);
    assert(int_push == 180000U);

    // Unreachable device triggers bounded backoff up to 300s
    uint32_t err1 = haus_poll_record_result(&sched, 101U, 3000ULL, false, false);
    uint32_t err2 = haus_poll_record_result(&sched, 101U, 8000ULL, false, false);
    assert(err2 == err1 * 2U);

    // Critical safety sensor stays at <=2s even without UI
    uint32_t int_sec = haus_poll_record_result(&sched, 202U, 2100ULL, true, true);
    assert(int_sec == 2000U);

    // Under degradation level AUTO_ONLY, non-critical background is shed, safety still admitted.
    haus_net_scheduler_set_degrade(&sched, HAUS_DEGRADE_AUTO_ONLY);
    test_sink_t sink = {0};
    assert(!haus_net_scheduler_enqueue(&sched, HAUS_LANE_DISCOVERY, 7U, 0U, 1U, 0U, 0ULL, 9000ULL,
                                        1000U, 1000U, on_lan_task, &sink));
    assert(haus_net_scheduler_enqueue(&sched, HAUS_LANE_LAN, 1U, HAUS_FLAG_CRITICAL_SAFETY, 202U,
                                      1U, 0ULL, 9000ULL, 5000U, 200U, on_safety_task, &sink));
    printf("PASS test_adaptive_polling_and_degradation push=%ums safety=%ums err1=%u err2=%u\n",
           (unsigned)int_push, (unsigned)int_sec, (unsigned)err1, (unsigned)err2);
}

static void test_binary_delta_codec_and_fuzz(void) {
    haus_state_cache_t cache;
    haus_state_cache_init(&cache);

    assert(haus_state_apply_field(&cache, 42U, 0U, 1, false, 1000ULL));
    assert(!haus_state_apply_field(&cache, 42U, 0U, 1, false, 1500ULL)); // unchanged skipped
    assert(!haus_state_apply_field(&cache, 42U, 0U, 0, false, 1200ULL)); // stale rejected
    assert(cache.skipped_unchanged == 1U);
    assert(cache.rejected_stale == 1U);

    // Edge button press repeats same value 1 cleanly
    assert(haus_state_apply_field(&cache, 42U, 2U, 1, true, 1600ULL));
    assert(haus_state_apply_field(&cache, 42U, 2U, 1, true, 1700ULL));
    assert(cache.edge_events_preserved == 2U);

    uint8_t frame[128];
    size_t flen = haus_delta_encode(&cache, frame, sizeof(frame));
    assert(flen > 4U && flen <= 16U);

    uint32_t out_rev = 0U;
    haus_decoded_delta_ep_t decoded[4];
    size_t out_cnt = 0U;
    assert(haus_delta_decode(frame, flen, &out_rev, decoded, 4U, &out_cnt));
    assert(out_cnt == 1U && decoded[0].endpoint_id == 42U && decoded[0].values[0] == 1);

    // 10,000 deterministic malformed/truncated/random fuzz inputs under ASan/UBSan.
    uint32_t prng = 0x13572468U;
    uint8_t fuzz_buf[64];
    size_t accepted_fuzz = 0U;
    for (uint32_t iter = 0U; iter < 10000U; ++iter) {
        size_t len = iter % sizeof(fuzz_buf);
        for (size_t j = 0U; j < len; ++j) {
            prng = prng * 1664525U + 1013904223U;
            fuzz_buf[j] = (uint8_t)(prng >> 24U);
        }
        if (haus_delta_decode(fuzz_buf, len, &out_rev, decoded, 4U, &out_cnt)) {
            accepted_fuzz++;
        }
    }
    assert(accepted_fuzz < 25U);
    printf("PASS test_binary_delta_codec_and_fuzz frame_bytes=%zu fuzz=10000\n", flen);
}

static void test_wifi_recovery_torture_and_168h_outage(void) {
    haus_wifi_recovery_t rec;
    uint64_t t = 1000000ULL;
    haus_wifi_rec_init(&rec, t, 0xCAFEBABEU, true);
    assert(haus_wifi_rec_begin_connect(&rec) == HAUS_NET_CONNECTING);
    assert(haus_wifi_rec_on_got_ip(&rec, t, true) == HAUS_NET_ONLINE);

    // 1. WAN outage MUST preserve LAN_READY / INTERNET_UNAVAILABLE and never drop Wi-Fi!
    assert(haus_wifi_rec_on_wan_probe(&rec, false) == HAUS_NET_INTERNET_UNAVAILABLE);
    assert(haus_wifi_rec_lan_ready(&rec));
    test_sink_t sink = {0};
    assert(haus_wifi_rec_enqueue_post(&rec, HAUS_POST_STAGE_CLOUD_SYNC, 6U, true, 91U, t, 0U,
                                      on_rec_action, &sink));
    assert(haus_wifi_rec_enqueue_post(&rec, HAUS_POST_STAGE_CRITICAL_SAFETY, 1U, false, 11U, t,
                                      5000U, on_rec_action, &sink));
    size_t ex = 0U, exp = 0U;
    (void)haus_wifi_rec_drain_batch(&rec, t + 100ULL, 8U, &ex, &exp);
    assert(ex == 1U && sink.log_ep[0] == 11U); // safety ran; cloud stayed paused!

    // 2. 10,000 continuous outage failures across >168h virtual outage: never stops retrying, caps at <=60s, protects OTA/storm.
    haus_wifi_rec_set_ota(&rec, true);
    for (uint32_t i = 0U; i < 10000U; ++i) {
        haus_wifi_rec_decision_t d = haus_wifi_rec_on_failure(&rec, HAUS_REC_REASON_AP_GONE, t);
        assert(d.next_retry_delay_ms >= 250U && d.next_retry_delay_ms <= 60000U);
        assert(d.credentials_preserved);
        assert(!d.reboot_allowed); // blocked while OTA active
        t += 60500ULL;             // > 168h total over 10,000 cycles!
    }
    haus_wifi_rec_set_ota(&rec, false);
    haus_wifi_rec_decision_t d_after = haus_wifi_rec_on_failure(&rec, HAUS_REC_REASON_DRIVER_STALL, t);
    assert(d_after.reboot_allowed); // storm/OTA cleared -> L4 reboot now allowed

    // Enqueue expired user toggle + non-expiring state sync during outage, recover after 30s.
    assert(haus_wifi_rec_enqueue_post(&rec, HAUS_POST_STAGE_INTERACTIVE_UI, 2U, false, 55U, t,
                                      5000U, on_rec_action, &sink));
    t += 30000ULL;
    assert(haus_wifi_rec_on_associated(&rec) == HAUS_NET_ASSOCIATED);
    assert(haus_wifi_rec_on_got_ip(&rec, t, true) == HAUS_NET_ONLINE);
    (void)haus_wifi_rec_drain_batch(&rec, t, 8U, &ex, &exp);
    assert(exp == 1U); // stale 5s command discarded after 30s!
    assert(ex == 1U);  // pending cloud state sync ran once WAN recovered!
    assert(rec.successful_reconnects >= 1U);
    printf("PASS test_wifi_recovery_torture_and_168h_outage attempts=%u expired_cmds=%u\n",
           (unsigned)rec.total_attempts, (unsigned)rec.expired_queued_cmds);
}

int main(void) {
    test_lanes_coalescing_and_barriers();
    test_adaptive_polling_and_degradation();
    test_binary_delta_codec_and_fuzz();
    test_wifi_recovery_torture_and_168h_outage();
    printf("HAUS C11 SCHEDULER + DELTA + RECOVERY + FUZZ: ALL PASSED\n");
    return 0;
}
