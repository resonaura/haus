/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/*
 * Pure-IA32 (zero SSE/SSE2) CRT startup initializers and MSVC x86 compiler
 * helpers required to link MIT-licensed `YY_Thunks_for_Win2K.obj` against
 * stock Windows 2000 SP4 `MSVCRT.DLL` without pulling host-SDK `libucrt.lib`
 * or `libcmt.lib` (whose VS2022 / Windows 11 24H2 SDK objects contain SSE2).
 */

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif

#include <windows.h>
#include <stddef.h>
#include <stdint.h>

extern void __cdecl _chkstk(void);
extern void __cdecl _except_handler3(void);

typedef int (__cdecl *haus_init_fn_i)(void);
typedef void (__cdecl *haus_init_fn_v)(void);

#pragma section(".CRT$XIA", long, read)
#pragma section(".CRT$XIZ", long, read)
#pragma section(".CRT$XCA", long, read)
#pragma section(".CRT$XCZ", long, read)
#pragma section(".CRT$XTA", long, read)
#pragma section(".CRT$XTZ", long, read)

__declspec(allocate(".CRT$XIA")) haus_init_fn_i __xi_a[] = { 0 };
__declspec(allocate(".CRT$XIZ")) haus_init_fn_i __xi_z[] = { 0 };
__declspec(allocate(".CRT$XCA")) haus_init_fn_v __xc_a[] = { 0 };
__declspec(allocate(".CRT$XCZ")) haus_init_fn_v __xc_z[] = { 0 };
__declspec(allocate(".CRT$XTA")) haus_init_fn_v __xt_a[] = { 0 };
__declspec(allocate(".CRT$XTZ")) haus_init_fn_v __xt_z[] = { 0 };

void __cdecl haus_win2k_run_crt_inits(void) {
    haus_init_fn_i *pi;
    haus_init_fn_v *pv;
    for (pi = __xi_a; pi < __xi_z; ++pi) {
        if (*pi) {
            (void)(*pi)();
        }
    }
    for (pv = __xc_a; pv < __xc_z; ++pv) {
        if (*pv) {
            (*pv)();
        }
    }
}

void __cdecl haus_win2k_run_crt_terms(void) {
    haus_init_fn_v *pv;
    for (pv = __xt_a; pv < __xt_z; ++pv) {
        if (*pv) {
            (*pv)();
        }
    }
}

/* Satisfies YY_Thunks_for_Win2K.obj dead COMDAT TLS / RTTI / DLL-thunk refs. */
uint32_t _tls_index = 0;
const void *const haus_win2k_type_info_vftable[2] = { 0, 0 };

BOOL __stdcall _DllMainCRTStartup(void *hinst, DWORD reason, void *reserved) {
    (void)hinst;
    (void)reason;
    (void)reserved;
    return TRUE;
}

#if defined(__clang__) && (defined(__i386__) || defined(_M_IX86))
/* TEB.ThreadLocalStoragePointer offset on x86 Windows is 0x2C (FS:[0x2C]). */
__asm__(".globl __tls_array\n.set __tls_array, 0x2c\n");
#endif

static uint64_t __cdecl haus_allmul(uint64_t a, uint64_t b) {
    uint32_t a_lo = (uint32_t)a;
    uint32_t a_hi = (uint32_t)(a >> 32);
    uint32_t b_lo = (uint32_t)b;
    uint32_t b_hi = (uint32_t)(b >> 32);
    uint64_t lo = (uint64_t)a_lo * (uint64_t)b_lo;
    uint32_t hi = (uint32_t)(lo >> 32) + a_lo * b_hi + a_hi * b_lo;
    return ((uint64_t)hi << 32) | (uint32_t)lo;
}

#if defined(_M_IX86) || defined(__i386__)
__declspec(naked) void __cdecl _allmul(void) {
    __asm {
        push dword ptr [esp + 16]
        push dword ptr [esp + 16]
        push dword ptr [esp + 16]
        push dword ptr [esp + 16]
        call haus_allmul
        add esp, 16
        ret 16
    }
}

__declspec(naked) void __cdecl _allshl(void) {
    __asm {
        cmp cl, 64
        jae shl_zero
        cmp cl, 32
        jae shl_hi
        shld edx, eax, cl
        shl eax, cl
        ret
    shl_hi:
        mov edx, eax
        xor eax, eax
        and cl, 31
        shl edx, cl
        ret
    shl_zero:
        xor eax, eax
        xor edx, edx
        ret
    }
}

__declspec(naked) void __cdecl _alloca_probe_16(void) {
    __asm {
        push ecx
        lea ecx, [esp + 8]
        sub ecx, eax
        and ecx, 15
        add eax, ecx
        sbb ecx, ecx
        or eax, ecx
        pop ecx
        jmp _chkstk
    }
}

__declspec(naked) void __cdecl _ftol2(void) {
    __asm {
        push ebp
        mov ebp, esp
        sub esp, 16
        fnstcw word ptr [ebp - 2]
        mov ax, word ptr [ebp - 2]
        or ax, 0x0C00
        mov word ptr [ebp - 4], ax
        fldcw word ptr [ebp - 4]
        fistp qword ptr [ebp - 16]
        fldcw word ptr [ebp - 2]
        mov eax, dword ptr [ebp - 16]
        mov edx, dword ptr [ebp - 12]
        leave
        ret
    }
}

__declspec(naked) void __cdecl _ftoul2_legacy(void) {
    __asm { jmp _ftol2 }
}

static void (*const haus_eh3_ptr)(void) = &_except_handler3;

__declspec(naked) void __cdecl _SEH_prolog(void) {
    __asm {
        push dword ptr [haus_eh3_ptr]
        mov eax, dword ptr fs:[0]
        push eax
        mov eax, dword ptr [esp + 16]
        mov dword ptr [esp + 16], ebp
        lea ebp, [esp + 16]
        sub esp, eax
        push ebx
        push esi
        push edi
        mov eax, dword ptr [ebp - 8]
        push eax
        mov eax, dword ptr [ebp - 4]
        mov dword ptr [ebp - 8], eax
        mov dword ptr [ebp - 4], 0xFFFFFFFF
        lea eax, [esp + 4]
        mov dword ptr [ebp - 24], eax
        lea eax, [ebp - 16]
        mov dword ptr fs:[0], eax
        ret
    }
}

__declspec(naked) void __cdecl _SEH_epilog(void) {
    __asm {
        mov ecx, dword ptr [ebp - 16]
        mov dword ptr fs:[0], ecx
        pop ecx
        pop edi
        pop esi
        pop ebx
        leave
        push ecx
        ret
    }
}
#endif
