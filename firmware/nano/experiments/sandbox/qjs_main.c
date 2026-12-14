/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "esp_heap_caps.h"
#include "esp_timer.h"
#include "quickjs.h"

static int64_t g_deadline_us = 0;

static int qjs_interrupt_cb(JSRuntime *rt, void *opaque) {
    (void)rt;
    (void)opaque;
    return esp_timer_get_time() >= g_deadline_us ? 1 : 0;
}

static void log_heap(const char *tag) {
    printf("qjs-exp stage=%s free_int=%u largest_int=%u free_psram=%u\n", tag,
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
           (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
}

void app_main(void) {
    log_heap("pre_init");
    JSRuntime *rt = JS_NewRuntime();
    if (!rt) return;
    JS_SetMemoryLimit(rt, 65536U);
    JS_SetMaxStackSize(rt, 8192U);
    JS_SetInterruptHandler(rt, qjs_interrupt_cb, NULL);
    JSContext *ctx = JS_NewContext(rt);
    log_heap("post_init");

    const char *src = "(function(a,b){ return a + b; })(19, 23);";
    g_deadline_us = esp_timer_get_time() + 100000LL;
    JSValue val = JS_Eval(ctx, src, strlen(src), "plugin.js", JS_EVAL_TYPE_GLOBAL);
    int32_t out = 0;
    JS_ToInt32(ctx, &out, val);
    JS_FreeValue(ctx, val);
    printf("qjs-exp add_result=%ld\n", (long)out);

    // Infinite-loop termination check
    const char *hang = "while(true){}";
    g_deadline_us = esp_timer_get_time() + 50000LL;
    JSValue hval = JS_Eval(ctx, hang, strlen(hang), "hang.js", JS_EVAL_TYPE_GLOBAL);
    printf("qjs-exp hang_terminated=%d\n", JS_IsException(hval) ? 1 : 0);
    JS_FreeValue(ctx, hval);

    JS_FreeContext(ctx);
    JS_FreeRuntime(rt);
    log_heap("post_destroy");
}
