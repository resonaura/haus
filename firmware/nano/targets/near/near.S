/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Jumps in flash to functions in ROM and IRAM; near.h says why. */

#include "near.h"

#ifdef __XTENSA__
/* a9 of the caller becomes the stack pointer of the called function, whose `entry` sets it. */
.macro near name
  .section .literal.haus_near_\name, "ax"
  .align 4
.Lnear_\name:
  .word \name
  .section .text.haus_near_\name, "ax"
  .align 4
  .global haus_near_\name
  .type haus_near_\name, @function
haus_near_\name:
  l32r a9, .Lnear_\name
  jx a9
  .size haus_near_\name, . - haus_near_\name
.endm
#else
.macro near name
  .section .text.haus_near_\name, "ax"
  .global haus_near_\name
  .type haus_near_\name, @function
haus_near_\name:
  tail \name
  .size haus_near_\name, . - haus_near_\name
.endm
#endif

#define NEAR(name) near name;
HAUS_NEAR(NEAR)

#ifdef __riscv
/*
 * A second copy of libgcc's save-restore routines, which are in IRAM: the same frame layout and
 * registers (RV32, 16-byte stack alignment). They return through t0 and may change t1.
 * tools/near.ts compares code and entries with libgcc's in the finished image.
 */
.macro frames kind, from, to
  .altmacro
  .set i, \from
  .rept \to - \from + 1
    frame \kind, %i
    .set i, i + 1
  .endr
  .noaltmacro
.endm
.macro frame kind, count
  .global haus_near___riscv_\kind\()_\count
  .type haus_near___riscv_\kind\()_\count, @function
haus_near___riscv_\kind\()_\count:
.endm

  .section .text.haus_near_frames, "ax"
frames save, 12, 12
  addi sp, sp, -64
  li t1, 0
  sw s11, 12(sp)
  j 1f
frames save, 8, 11
  addi sp, sp, -64
  li t1, -16
1:
  sw s10, 16(sp)
  sw s9, 20(sp)
  sw s8, 24(sp)
  sw s7, 28(sp)
  j 2f
frames save, 4, 7
  addi sp, sp, -64
  li t1, -32
2:
  sw s6, 32(sp)
  sw s5, 36(sp)
  sw s4, 40(sp)
  sw s3, 44(sp)
  sw s2, 48(sp)
  sw s1, 52(sp)
  sw s0, 56(sp)
  sw ra, 60(sp)
  sub sp, sp, t1
  jr t0
frames save, 0, 3
  addi sp, sp, -16
  sw s2, 0(sp)
  sw s1, 4(sp)
  sw s0, 8(sp)
  sw ra, 12(sp)
  jr t0

frames restore, 12, 12
  lw s11, 12(sp)
  addi sp, sp, 16
frames restore, 8, 11
  lw s10, 0(sp)
  lw s9, 4(sp)
  lw s8, 8(sp)
  lw s7, 12(sp)
  addi sp, sp, 16
frames restore, 4, 7
  lw s6, 0(sp)
  lw s5, 4(sp)
  lw s4, 8(sp)
  lw s3, 12(sp)
  addi sp, sp, 16
frames restore, 0, 3
  lw s2, 0(sp)
  lw s1, 4(sp)
  lw s0, 8(sp)
  lw ra, 12(sp)
  addi sp, sp, 16
  ret
#endif
