/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "esp_heap_caps.h"
#include "esp_pthread.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "wasm_export.h"

// Minimal valid WASM module: exports "add"(i32, i32) -> i32 calling bounded host "haus.emit"(i32)->i32.
static const uint8_t WASM_ADD_MOD[] = {
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic + v1
    0x01, 0x0c, 0x02,                               // Type section (2 types, 12 bytes)
    0x60, 0x01, 0x7f, 0x01, 0x7f,                   // type 0: (i32) -> i32
    0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f,             // type 1: (i32, i32) -> i32
    0x02, 0x0d, 0x01,                               // Import: "haus"."emit" (func type 0)
    0x04, 'h',  'a',  'u',  's',  0x04, 'e',  'm',  'i', 't', 0x00, 0x00,
    0x03, 0x02, 0x01, 0x01,                         // Function section: func 1 = type 1
    0x05, 0x04, 0x01, 0x01, 0x01, 0x01,             // Memory: min=1 max=1 page (64 KiB cap)
    0x07, 0x07, 0x01, 0x03, 'a',  'd',  'd',  0x00, 0x01, // Export "add" -> func 1
    0x0a, 0x0b, 0x01, 0x09, 0x00,                   // Code: return emit(a + b)
    0x20, 0x00, 0x20, 0x01, 0x6a, 0x10, 0x00, 0x0b,
};

// Infinite-loop WASM module: exports "hang"() -> () for metering + wall-clock kill tests.
static const uint8_t WASM_HANG_MOD[] = {
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
    0x03, 0x02, 0x01, 0x00,
    0x07, 0x08, 0x01, 0x04, 'h',  'a',  'n',  'g',  0x00, 0x00,
    0x0a, 0x09, 0x01, 0x07, 0x00, 0x03, 0x40, 0x0c, 0x00, 0x0b, 0x0b,
};

static uint32_t g_host_calls = 0U;
static const uint32_t MAX_HOST_CALLS = 16U;

static int32_t haus_host_emit(wasm_exec_env_t exec_env, int32_t val) {
    if (++g_host_calls > MAX_HOST_CALLS) {
        wasm_runtime_set_exception(wasm_runtime_get_module_inst(exec_env), "host call quota exceeded");
        return -1;
    }
    return val;
}

static NativeSymbol g_haus_natives[] = {
    {"emit", (void *)haus_host_emit, "(i)i", NULL},
};

static void log_heap(const char *tag) {
    printf("wamr-exp stage=%s free_int=%u min_int=%u largest_int=%u free_psram=%u\n", tag,
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
           (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
           (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
}

static void *watchdog_thread(void *arg) {
    wasm_module_inst_t inst = (wasm_module_inst_t)arg;
    vTaskDelay(pdMS_TO_TICKS(60));
    wasm_runtime_terminate(inst);
    return NULL;
}

static void *wamr_worker(void *arg) {
    (void)arg;
    log_heap("pre_init");
    RuntimeInitArgs init_args;
    memset(&init_args, 0, sizeof(init_args));
    init_args.mem_alloc_type = Alloc_With_System_Allocator;
    init_args.native_module_name = "haus";
    init_args.native_symbols = g_haus_natives;
    init_args.n_native_symbols = 1U;
    if (!wasm_runtime_full_init(&init_args)) {
        printf("wamr-exp init failed\n");
        return NULL;
    }
    log_heap("post_init");

    char err[128] = {0};
    uint8_t add_buf[sizeof(WASM_ADD_MOD)];
    memcpy(add_buf, WASM_ADD_MOD, sizeof(WASM_ADD_MOD));
    wasm_module_t mod = wasm_runtime_load(add_buf, sizeof(add_buf), err, sizeof(err));
    if (!mod) printf("wamr-exp add_load_err=%s\n", err);
    log_heap("post_module_load");
    wasm_module_inst_t inst = mod ? wasm_runtime_instantiate(mod, 4096, 4096, err, sizeof(err)) : NULL;
    if (mod && !inst) printf("wamr-exp add_inst_err=%s\n", err);
    log_heap("post_instantiate_64k");
    wasm_exec_env_t env = inst ? wasm_runtime_create_exec_env(inst, 4096) : NULL;
    wasm_function_inst_t fn = inst ? wasm_runtime_lookup_function(inst, "add") : NULL;
    uint32_t argv[2] = {19U, 23U};
    bool ok = env && fn && wasm_runtime_call_wasm(env, fn, 2U, argv);
    printf("wamr-exp add_ok=%d result=%lu host_calls=%lu\n", ok ? 1 : 0, (unsigned long)argv[0],
           (unsigned long)g_host_calls);
    log_heap("post_exec_peak");
    if (env) wasm_runtime_destroy_exec_env(env);
    if (inst) wasm_runtime_deinstantiate(inst);
    if (mod) wasm_runtime_unload(mod);
    log_heap("post_unload");

    // 1) Deterministic instruction metering on infinite-loop plugin
    uint8_t hang_buf[sizeof(WASM_HANG_MOD)];
    memcpy(hang_buf, WASM_HANG_MOD, sizeof(WASM_HANG_MOD));
    wasm_module_t hmod = wasm_runtime_load(hang_buf, sizeof(hang_buf), err, sizeof(err));
    wasm_module_inst_t hinst = hmod ? wasm_runtime_instantiate(hmod, 4096, 0, err, sizeof(err)) : NULL;
    wasm_exec_env_t henv = hinst ? wasm_runtime_create_exec_env(hinst, 4096) : NULL;
    wasm_function_inst_t hfn = hinst ? wasm_runtime_lookup_function(hinst, "hang") : NULL;
    if (henv && hfn) {
        wasm_runtime_set_instruction_count_limit(henv, 5000);
        bool metered_ok = wasm_runtime_call_wasm(henv, hfn, 0U, NULL);
        const char *mexc = wasm_runtime_get_exception(hinst);
        printf("wamr-exp metered_stopped=%d exc=%s\n", metered_ok ? 0 : 1, mexc ? mexc : "none");
        wasm_runtime_clear_exception(hinst);
        wasm_runtime_set_instruction_count_limit(henv, -1);

        // 2) Wall-clock deadline termination from POSIX watchdog thread
        pthread_t wd;
        esp_pthread_cfg_t wcfg = esp_pthread_get_default_config();
        wcfg.stack_size = 4096;
        esp_pthread_set_cfg(&wcfg);
        if (pthread_create(&wd, NULL, watchdog_thread, hinst) == 0) {
            bool hang_ok = wasm_runtime_call_wasm(henv, hfn, 0U, NULL);
            pthread_join(wd, NULL);
            const char *wexc = wasm_runtime_get_exception(hinst);
            printf("wamr-exp wallclock_stopped=%d exc=%s\n", hang_ok ? 0 : 1, wexc ? wexc : "none");
        }
    }
    if (henv) wasm_runtime_destroy_exec_env(henv);
    if (hinst) wasm_runtime_deinstantiate(hinst);
    if (hmod) wasm_runtime_unload(hmod);

    wasm_runtime_destroy();
    log_heap("post_destroy");
    return NULL;
}

void app_main(void) {
    esp_pthread_cfg_t cfg = esp_pthread_get_default_config();
    cfg.stack_size = 16384;
    cfg.prio = 5;
    esp_pthread_set_cfg(&cfg);
    pthread_t t;
    if (pthread_create(&t, NULL, wamr_worker, NULL) == 0) {
        pthread_join(t, NULL);
    }
}
