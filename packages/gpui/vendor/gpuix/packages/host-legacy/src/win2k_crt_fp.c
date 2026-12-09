/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/*
 * Pure-x87 / IA32 replacements for UCRT & vcstartup FP control/status helpers
 * (`x86_exception_filter.obj`, `_fenvutils.obj`, `fpctrl.obj`, `ieee87.obj`)
 * so zero `stmxcsr` / `ldmxcsr` (SSE1) instructions appear in the Win2K binary.
 */

#include <stddef.h>
#include <stdint.h>

/* UCRT `<float.h>` abstract masks for x87 CW/SW */
#define HAUS_EM_INEXACT    0x00000001u
#define HAUS_EM_UNDERFLOW  0x00000002u
#define HAUS_EM_OVERFLOW   0x00000004u
#define HAUS_EM_ZERODIVIDE 0x00000008u
#define HAUS_EM_INVALID    0x00000010u
#define HAUS_EM_DENORMAL   0x00080000u
#define HAUS_MCW_EM        0x0008001Fu
#define HAUS_MCW_RC        0x00000300u
#define HAUS_MCW_PC        0x00030000u
#define HAUS_MCW_IC        0x00040000u
#define HAUS_SW_UNEMULATED 0x00000040u
#define HAUS_SW_SQRTNEG    0x00000080u
#define HAUS_SW_STACKOVERFLOW  0x00000200u
#define HAUS_SW_STACKUNDERFLOW 0x00000400u

static uint16_t haus_fnstcw(void) {
    uint16_t cw = 0;
#if defined(_M_IX86) || defined(__i386__)
    __asm { fnstcw cw }
#endif
    return cw;
}

static void haus_fldcw(uint16_t cw) {
#if defined(_M_IX86) || defined(__i386__)
    __asm { fldcw cw }
#else
    (void)cw;
#endif
}

static uint16_t haus_fnstsw(void) {
    uint16_t sw = 0;
#if defined(_M_IX86) || defined(__i386__)
    __asm { fnstsw sw }
#endif
    return sw;
}

static uint16_t haus_fnstsw_clear(void) {
    uint16_t sw = 0;
#if defined(_M_IX86) || defined(__i386__)
    __asm {
        fnstsw sw
        fnclex
    }
#endif
    return sw;
}

static void haus_fninit(void) {
#if defined(_M_IX86) || defined(__i386__)
    __asm { fninit }
#endif
}

static uint32_t haus_x87_cw_to_abstract(uint16_t x87) {
    uint32_t cw = 0;
    if (x87 & 0x0001u) cw |= HAUS_EM_INVALID;
    if (x87 & 0x0002u) cw |= HAUS_EM_DENORMAL;
    if (x87 & 0x0004u) cw |= HAUS_EM_ZERODIVIDE;
    if (x87 & 0x0008u) cw |= HAUS_EM_OVERFLOW;
    if (x87 & 0x0010u) cw |= HAUS_EM_UNDERFLOW;
    if (x87 & 0x0020u) cw |= HAUS_EM_INEXACT;

    switch (x87 & 0x0C00u) {
        case 0x0400u: cw |= 0x0100u; break; /* _RC_DOWN */
        case 0x0800u: cw |= 0x0200u; break; /* _RC_UP */
        case 0x0C00u: cw |= 0x0300u; break; /* _RC_CHOP */
        default: break;                     /* _RC_NEAR */
    }
    switch (x87 & 0x0300u) {
        case 0x0000u: cw |= 0x00020000u; break; /* _PC_24 */
        case 0x0200u: cw |= 0x00010000u; break; /* _PC_53 */
        default: break;                         /* _PC_64 */
    }
    if (x87 & 0x1000u) cw |= HAUS_MCW_IC;
    return cw;
}

static uint16_t haus_abstract_to_x87_cw(uint32_t cw, uint32_t mask, uint16_t cur_x87) {
    uint16_t new_x87 = 0;
    uint16_t mask_x87 = 0;

    if (mask & HAUS_EM_INVALID) { mask_x87 |= 0x0001u; if (cw & HAUS_EM_INVALID) new_x87 |= 0x0001u; }
    if (mask & HAUS_EM_DENORMAL) { mask_x87 |= 0x0002u; if (cw & HAUS_EM_DENORMAL) new_x87 |= 0x0002u; }
    if (mask & HAUS_EM_ZERODIVIDE) { mask_x87 |= 0x0004u; if (cw & HAUS_EM_ZERODIVIDE) new_x87 |= 0x0004u; }
    if (mask & HAUS_EM_OVERFLOW) { mask_x87 |= 0x0008u; if (cw & HAUS_EM_OVERFLOW) new_x87 |= 0x0008u; }
    if (mask & HAUS_EM_UNDERFLOW) { mask_x87 |= 0x0010u; if (cw & HAUS_EM_UNDERFLOW) new_x87 |= 0x0010u; }
    if (mask & HAUS_EM_INEXACT) { mask_x87 |= 0x0020u; if (cw & HAUS_EM_INEXACT) new_x87 |= 0x0020u; }

    if (mask & HAUS_MCW_RC) {
        mask_x87 |= 0x0C00u;
        switch (cw & HAUS_MCW_RC) {
            case 0x0100u: new_x87 |= 0x0400u; break;
            case 0x0200u: new_x87 |= 0x0800u; break;
            case 0x0300u: new_x87 |= 0x0C00u; break;
            default: break;
        }
    }
    if (mask & HAUS_MCW_PC) {
        mask_x87 |= 0x0300u;
        switch (cw & HAUS_MCW_PC) {
            case 0x00020000u: break;             /* _PC_24 */
            case 0x00010000u: new_x87 |= 0x0200u; break; /* _PC_53 */
            default:          new_x87 |= 0x0300u; break; /* _PC_64 */
        }
    }
    if (mask & HAUS_MCW_IC) {
        mask_x87 |= 0x1000u;
        if (cw & HAUS_MCW_IC) new_x87 |= 0x1000u;
    }

    return (uint16_t)((cur_x87 & (uint16_t)(~mask_x87)) | (new_x87 & mask_x87));
}

static uint32_t haus_x87_sw_to_abstract(uint16_t x87) {
    uint32_t sw = 0;
    if (x87 & 0x0001u) sw |= HAUS_EM_INVALID;
    if (x87 & 0x0002u) sw |= HAUS_EM_DENORMAL;
    if (x87 & 0x0004u) sw |= HAUS_EM_ZERODIVIDE;
    if (x87 & 0x0008u) sw |= HAUS_EM_OVERFLOW;
    if (x87 & 0x0010u) sw |= HAUS_EM_UNDERFLOW;
    if (x87 & 0x0020u) sw |= HAUS_EM_INEXACT;
    if ((x87 & 0x0041u) == 0x0041u) {
        sw |= HAUS_SW_UNEMULATED;
        if (x87 & 0x0200u) sw |= HAUS_SW_STACKOVERFLOW;
        else sw |= HAUS_SW_STACKUNDERFLOW;
    }
    return sw;
}

int __cdecl _filter_x86_sse2_floating_point_exception_default(int exception_code) {
    return exception_code;
}

/* fpctrl.obj equivalents */
int __cdecl _clrfp(void) {
    return (int)(int16_t)haus_fnstsw_clear();
}

int __cdecl _ctrlfp(uint32_t newcw, uint32_t mask) {
    uint16_t oldcw = haus_fnstcw();
    uint16_t cw = (uint16_t)((oldcw & (uint16_t)(~mask)) | ((uint16_t)newcw & (uint16_t)mask));
    haus_fldcw(cw);
    return (int)(int16_t)oldcw;
}

int __cdecl _statfp(void) {
    return (int)(int16_t)haus_fnstsw();
}

void __cdecl _set_statfp(uint32_t bits) { (void)bits; }
int __cdecl __clrfp_sse2(void) { return 0; }
int __cdecl __ctrlfp_sse2(uint32_t newcw, uint32_t mask) { (void)newcw; (void)mask; return 0; }
void __cdecl __fclrf_sse2(void) {}
uint32_t __cdecl __get_fpsr_sse2(void) { return 0; }
void __cdecl __set_fpsr_sse2(uint32_t fpsr) { (void)fpsr; }
void __cdecl __set_statfp_sse2(uint32_t bits) { (void)bits; }
int __cdecl __statfp_sse2(void) { return 0; }

/* ieee87.obj equivalents */
int __cdecl __control87_2(uint32_t newcw, uint32_t mask, uint32_t *x86_cw, uint32_t *sse2_cw) {
    uint16_t cur_x87 = haus_fnstcw();
    uint16_t updated = haus_abstract_to_x87_cw(newcw, mask, cur_x87);
    if (mask != 0) {
        haus_fldcw(updated);
    }
    if (x86_cw) *x86_cw = haus_x87_cw_to_abstract(updated);
    if (sse2_cw) *sse2_cw = 0;
    return 1;
}

uint32_t __cdecl _control87(uint32_t newcw, uint32_t mask) {
    uint32_t out_cw = 0;
    __control87_2(newcw, mask, &out_cw, NULL);
    return out_cw;
}

uint32_t __cdecl _controlfp(uint32_t newcw, uint32_t mask) {
    return _control87(newcw, mask & (uint32_t)(~HAUS_EM_DENORMAL));
}

void __cdecl _set_controlfp(uint32_t newcw, uint32_t mask) {
    (void)_controlfp(newcw, mask);
}

uint32_t __cdecl _clearfp(void) {
    return haus_x87_sw_to_abstract(haus_fnstsw_clear());
}

uint32_t __cdecl _statusfp(void) {
    return haus_x87_sw_to_abstract(haus_fnstsw());
}

void __cdecl _statusfp2(uint32_t *x86_sw, uint32_t *sse2_sw) {
    if (x86_sw) *x86_sw = haus_x87_sw_to_abstract(haus_fnstsw());
    if (sse2_sw) *sse2_sw = 0;
}

void __cdecl _fpreset(void) {
    haus_fninit();
}

void __cdecl __fpreset_sse2(void) {}

/* _fenvutils.obj equivalents */
uint32_t __cdecl __acrt_fenv_get_fp_status_word_from_exception_mask(uint32_t mask) {
    uint32_t sw = 0;
    if (mask & 0x10u) sw |= 0x10100010u;
    if (mask & 0x08u) sw |= 0x08080008u;
    if (mask & 0x04u) sw |= 0x04040004u;
    if (mask & 0x02u) sw |= 0x02020002u;
    if (mask & 0x01u) sw |= 0x01010001u;
    return sw;
}

uint32_t __cdecl _getfpcontrolword(void) {
    uint16_t x87 = haus_fnstcw();
    uint32_t abs_cw = 0;
    if (x87 & 0x0001u) abs_cw |= 0x10u;
    if (x87 & 0x0004u) abs_cw |= 0x08u;
    if (x87 & 0x0008u) abs_cw |= 0x04u;
    if (x87 & 0x0010u) abs_cw |= 0x02u;
    if (x87 & 0x0020u) abs_cw |= 0x01u;
    switch (x87 & 0x0C00u) {
        case 0x0C00u: abs_cw |= 0x0300u; break;
        case 0x0800u: abs_cw |= 0x0100u; break;
        case 0x0400u: abs_cw |= 0x0200u; break;
        default: break;
    }
    return abs_cw & 0x031Fu;
}

void __cdecl _setfpcontrolword(uint32_t abs_cw) {
    uint16_t x87 = haus_fnstcw();
    uint16_t mach = 0;
    if (abs_cw & 0x10u) mach |= 0x0001u;
    if (abs_cw & 0x08u) mach |= 0x0004u;
    if (abs_cw & 0x04u) mach |= 0x0008u;
    if (abs_cw & 0x02u) mach |= 0x0010u;
    if (abs_cw & 0x01u) mach |= 0x0020u;
    switch (abs_cw & 0x0300u) {
        case 0x0300u: mach |= 0x0C00u; break;
        case 0x0200u: mach |= 0x0400u; break;
        case 0x0100u: mach |= 0x0800u; break;
        default: break;
    }
    haus_fldcw((uint16_t)((x87 & (uint16_t)(~0x0C3Du)) | mach));
}

uint32_t __cdecl _getfpstatusword(void) {
    uint16_t x87 = haus_fnstsw();
    uint32_t sw = 0;
    if (x87 & 0x0001u) sw |= 0x00100010u;
    if (x87 & 0x0004u) sw |= 0x00080008u;
    if (x87 & 0x0008u) sw |= 0x00040004u;
    if (x87 & 0x0010u) sw |= 0x00020002u;
    if (x87 & 0x0020u) sw |= 0x00010001u;
    return sw & 0x1F1F001Fu;
}

void __cdecl _setfpstatusword(uint32_t abs_sw) {
#if defined(_M_IX86) || defined(__i386__)
    uint32_t env[7];
    uint16_t mach = 0;
    uint32_t i;
    for (i = 0; i < 7; ++i) env[i] = 0;
    if (abs_sw & 0x10u) mach |= 0x0001u;
    if (abs_sw & 0x08u) mach |= 0x0004u;
    if (abs_sw & 0x04u) mach |= 0x0008u;
    if (abs_sw & 0x02u) mach |= 0x0010u;
    if (abs_sw & 0x01u) mach |= 0x0020u;
    __asm { fnstenv env }
    env[1] = (env[1] & ~0x003Du) | mach;
    __asm { fldenv env }
#else
    (void)abs_sw;
#endif
}
