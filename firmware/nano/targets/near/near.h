/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * The functions of ROM and IRAM that code in flash calls most. A call instruction does not reach
 * that far, so every call loaded a full address first. near.S holds a jump to each of them in
 * flash, and near.cmake compiles the code that only runs from flash with this header, which turns
 * its calls to `name` into short calls to `haus_near_name`.
 *
 * Code in IRAM runs while the flash cache is off and must keep the direct calls;
 * tools/near.ts refuses an image where it does not.
 */

#pragma once

#define HAUS_NEAR(X)                                                                                                   \
    X(memset)                                                                                                          \
    X(memcpy)                                                                                                          \
    X(memcmp)                                                                                                          \
    X(memmove)                                                                                                         \
    X(memchr)                                                                                                          \
    X(strlen)                                                                                                          \
    X(strnlen)                                                                                                         \
    X(strcmp)                                                                                                          \
    X(strncmp)                                                                                                         \
    X(strncpy)                                                                                                         \
    X(malloc)                                                                                                          \
    X(calloc)                                                                                                          \
    X(free)                                                                                                            \
    X(abort)                                                                                                           \
    X(__assert_func)                                                                                                   \
    X(esp_log)                                                                                                         \
    X(esp_timer_get_time)                                                                                              \
    X(xQueueSemaphoreTake)                                                                                             \
    X(xQueueGenericSend)                                                                                               \
    X(__lshrdi3)                                                                                                       \
    X(__ashldi3)                                                                                                       \
    X(__udivdi3)                                                                                                       \
    X(__divdi3)                                                                                                        \
    X(__bswapsi2)

/* The shared entry and exit of functions, CONFIG_COMPILER_SAVE_RESTORE_LIBCALLS. */
#define HAUS_NEAR_FRAMES(X)                                                                                            \
    X(__riscv_save_0)                                                                                                  \
    X(__riscv_save_1)                                                                                                  \
    X(__riscv_save_2)                                                                                                  \
    X(__riscv_save_3)                                                                                                  \
    X(__riscv_save_4)                                                                                                  \
    X(__riscv_save_5)                                                                                                  \
    X(__riscv_save_6)                                                                                                  \
    X(__riscv_save_7)                                                                                                  \
    X(__riscv_save_8)                                                                                                  \
    X(__riscv_save_9)                                                                                                  \
    X(__riscv_save_10)                                                                                                 \
    X(__riscv_save_11)                                                                                                 \
    X(__riscv_save_12)                                                                                                 \
    X(__riscv_restore_0)                                                                                               \
    X(__riscv_restore_1)                                                                                               \
    X(__riscv_restore_2)                                                                                               \
    X(__riscv_restore_3)                                                                                               \
    X(__riscv_restore_4)                                                                                               \
    X(__riscv_restore_5)                                                                                               \
    X(__riscv_restore_6)                                                                                               \
    X(__riscv_restore_7)                                                                                               \
    X(__riscv_restore_8)                                                                                               \
    X(__riscv_restore_9)                                                                                               \
    X(__riscv_restore_10)                                                                                              \
    X(__riscv_restore_11)                                                                                              \
    X(__riscv_restore_12)

#ifndef __ASSEMBLER__
#define HAUS_NEAR_SET(name) __asm__(".set " #name ", haus_near_" #name);
HAUS_NEAR(HAUS_NEAR_SET)
#ifdef __riscv
HAUS_NEAR_FRAMES(HAUS_NEAR_SET)
#endif
#undef HAUS_NEAR_SET
#endif
