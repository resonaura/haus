/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * SPDX-License-Identifier: MIT
 */

/*
 * Dynamic synch-API probe bridge (`GetModuleHandleA` + `GetProcAddress`) for
 * stock Windows 95 RTM / 98 / ME (`target-win95`) and Windows 2000 SP4
 * (`target-win2k`).
 *
 * `parking_lot_core` probes `GetModuleHandleA("api-ms-win-core-synch-l1-2-0.dll")`
 * for `WaitOnAddress` / `WakeByAddressSingle` and otherwise requires Windows XP's
 * `ntdll!NtCreateKeyedEvent`, panicking immediately on Win95/98/ME/2000.
 *
 * This bridge forwards every call to the real `kernel32.dll` exports (resolved
 * once via `LoadLibraryA("kernel32.dll")` + PE export directory scan) and only
 * synthesizes a sentinel module handle when `api-ms-win-core-synch-l1-2-0.dll`
 * is absent on the host OS, routing `WaitOnAddress` / `WakeByAddressSingle` /
 * `WakeByAddressAll` to our linked Win95 or YY-Thunks Win2K implementations.
 */

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif

#define GetModuleHandleA __haus_sdk_GetModuleHandleA
#define GetProcAddress __haus_sdk_GetProcAddress
#define WaitOnAddress __haus_sdk_WaitOnAddress
#define WakeByAddressSingle __haus_sdk_WakeByAddressSingle
#define WakeByAddressAll __haus_sdk_WakeByAddressAll

#include <windows.h>
#include <stddef.h>
#include <stdint.h>

#undef GetModuleHandleA
#undef GetProcAddress
#undef WaitOnAddress
#undef WakeByAddressSingle
#undef WakeByAddressAll

extern BOOL WINAPI WaitOnAddress(
    volatile void *Address,
    void *CompareAddress,
    size_t AddressSize,
    DWORD dwMilliseconds
);
extern void WINAPI WakeByAddressSingle(void *Address);
extern void WINAPI WakeByAddressAll(void *Address);
#ifndef HAUS_USE_MSVCRT
extern BOOL WINAPI ProcessPrng(PBYTE pbData, SIZE_T cbData);
static BOOLEAN WINAPI haus_win95_rtl_gen_random(PVOID buf, ULONG len) {
    return ProcessPrng((PBYTE)buf, (SIZE_T)len) ? 1 : 0;
}
#endif

typedef HMODULE (WINAPI *haus_gmha_fn)(LPCSTR);
typedef FARPROC (WINAPI *haus_gpa_fn)(HMODULE, LPCSTR);

/* Unaligned sentinel pointer value never returned by any real PE HMODULE (64 KB aligned). */
#define HAUS_SYNCH_SENTINEL ((HMODULE)(uintptr_t)0x48415553u)

static volatile haus_gmha_fn haus_real_gmha = NULL;
static volatile haus_gpa_fn haus_real_gpa = NULL;

static HMODULE haus_get_loaded_module(const char *ascii_name) {
#ifdef HAUS_USE_MSVCRT
    /* Win2K: YY-Thunks hooks LoadLibraryA/W (calling GetProcAddress), whereas
       GetModuleHandleW is imported directly from kernel32.dll with zero recursion. */
    wchar_t wbuf[128];
    size_t i = 0;
    if (!ascii_name) return NULL;
    while (ascii_name[i] && i + 1 < 128) {
        wbuf[i] = (wchar_t)(unsigned char)ascii_name[i];
        i++;
    }
    wbuf[i] = 0;
    return GetModuleHandleW(wbuf);
#else
    return LoadLibraryA(ascii_name);
#endif
}

static int haus_ascii_streq(const char *a, const char *b) {
    if (!a || !b) return 0;
    while (*a && *b) {
        if (*a != *b) return 0;
        a++;
        b++;
    }
    return *a == '\0' && *b == '\0';
}

static int haus_ascii_strieq(const char *a, const char *b) {
    if (!a || !b) return 0;
    while (*a && *b) {
        unsigned char ca = (unsigned char)*a++;
        unsigned char cb = (unsigned char)*b++;
        if (ca >= 'A' && ca <= 'Z') ca = (unsigned char)(ca + ('a' - 'A'));
        if (cb >= 'A' && cb <= 'Z') cb = (unsigned char)(cb + ('a' - 'A'));
        if (ca != cb) return 0;
    }
    return *a == '\0' && *b == '\0';
}

static void *haus_find_pe_export(HMODULE mod, const char *target, int depth) {
    const unsigned char *base = (const unsigned char *)mod;
    const IMAGE_DOS_HEADER *dos;
    const IMAGE_NT_HEADERS32 *nt;
    DWORD exp_rva, exp_size, i;
    const IMAGE_EXPORT_DIRECTORY *exp;
    const DWORD *names;
    const WORD *ordinals;
    const DWORD *funcs;

    if (!base || !target || depth > 4) return NULL;
    dos = (const IMAGE_DOS_HEADER *)base;
    if (dos->e_magic != IMAGE_DOS_SIGNATURE) return NULL;
    nt = (const IMAGE_NT_HEADERS32 *)(base + dos->e_lfanew);
    if (nt->Signature != IMAGE_NT_SIGNATURE) return NULL;

    exp_rva = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_EXPORT].VirtualAddress;
    exp_size = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_EXPORT].Size;
    if (!exp_rva || !exp_size) return NULL;

    exp = (const IMAGE_EXPORT_DIRECTORY *)(base + exp_rva);
    names = (const DWORD *)(base + exp->AddressOfNames);
    ordinals = (const WORD *)(base + exp->AddressOfNameOrdinals);
    funcs = (const DWORD *)(base + exp->AddressOfFunctions);

    for (i = 0; i < exp->NumberOfNames; ++i) {
        const char *name = (const char *)(base + names[i]);
        if (haus_ascii_streq(name, target)) {
            DWORD func_rva = funcs[ordinals[i]];
            if (func_rva >= exp_rva && func_rva < exp_rva + exp_size) {
                /* Forwarded export (e.g. "KERNELBASE.GetModuleHandleA" on Win10/11). */
                const char *fwd = (const char *)(base + func_rva);
                char dll_buf[128];
                size_t pos = 0;
                const char *dot = NULL;
                HMODULE fwd_mod;
                while (fwd[pos] && fwd[pos] != '.' && pos + 5 < sizeof(dll_buf)) {
                    dll_buf[pos] = fwd[pos];
                    pos++;
                }
                if (fwd[pos] != '.') return NULL;
                dot = fwd + pos + 1;
                dll_buf[pos++] = '.';
                dll_buf[pos++] = 'd';
                dll_buf[pos++] = 'l';
                dll_buf[pos++] = 'l';
                dll_buf[pos] = '\0';
                fwd_mod = haus_get_loaded_module(dll_buf);
                return haus_find_pe_export(fwd_mod, dot, depth + 1);
            }
            return (void *)(base + func_rva);
        }
    }
    return NULL;
}

static void haus_init_real_loader_fns(void) {
    if (haus_real_gmha && haus_real_gpa) return;
    HMODULE k32 = haus_get_loaded_module("kernel32.dll");
    if (!k32) return;
    if (!haus_real_gmha) {
        haus_real_gmha = (haus_gmha_fn)haus_find_pe_export(k32, "GetModuleHandleA", 0);
    }
    if (!haus_real_gpa) {
        haus_real_gpa = (haus_gpa_fn)haus_find_pe_export(k32, "GetProcAddress", 0);
    }
}

HMODULE WINAPI GetModuleHandleA(LPCSTR lpModuleName) {
    haus_gmha_fn gmha;
    HMODULE real;
    haus_init_real_loader_fns();
    gmha = haus_real_gmha;
    real = gmha ? gmha(lpModuleName) : NULL;
    if (!real && lpModuleName &&
        haus_ascii_strieq(lpModuleName, "api-ms-win-core-synch-l1-2-0.dll")) {
        return HAUS_SYNCH_SENTINEL;
    }
    return real;
}

FARPROC WINAPI GetProcAddress(HMODULE hModule, LPCSTR lpProcName) {
    haus_gpa_fn gpa;
    if (hModule == HAUS_SYNCH_SENTINEL) {
        if ((uintptr_t)lpProcName <= 0xFFFFu) return NULL;
        if (haus_ascii_streq(lpProcName, "WaitOnAddress")) {
            return (FARPROC)(void *)WaitOnAddress;
        }
        if (haus_ascii_streq(lpProcName, "WakeByAddressSingle")) {
            return (FARPROC)(void *)WakeByAddressSingle;
        }
        if (haus_ascii_streq(lpProcName, "WakeByAddressAll")) {
            return (FARPROC)(void *)WakeByAddressAll;
        }
        return NULL;
    }
    haus_init_real_loader_fns();
    gpa = haus_real_gpa;
    {
        FARPROC res = gpa ? gpa(hModule, lpProcName) : NULL;
#ifndef HAUS_USE_MSVCRT
        if (!res && (uintptr_t)lpProcName > 0xFFFFu) {
            if (haus_ascii_streq(lpProcName, "SystemFunction036")) {
                return (FARPROC)(void *)haus_win95_rtl_gen_random;
            }
            if (haus_ascii_streq(lpProcName, "ProcessPrng")) {
                return (FARPROC)(void *)ProcessPrng;
            }
        }
#endif
        return res;
    }
}
