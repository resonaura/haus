/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/*
 * Pure-IA32 (zero SSE/SSE2) CRT startup & string/memory routines for Win2K.
 * Shadows VS2022 `libvcruntime.lib` / `libcmt.lib(gs_support.obj)` objects
 * whose prebuilt x86 machine code uses SSE/SSE2 (`___get_entropy` xorps/movlpd,
 * `memcpy`/`memset` SSSE3/SSE2 fast paths, etc.).
 */

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <stddef.h>
#include <stdint.h>

#if defined(_MSC_VER) && !defined(__clang__)
#pragma function(memcpy, memmove, memset, strchr, strrchr, strstr, wcslen)
#endif

extern uintptr_t __security_cookie;
extern uintptr_t __security_cookie_complement;

#define HAUS_DEFAULT_SECURITY_COOKIE ((uintptr_t)0xBB40E64Eu)

void __cdecl __security_init_cookie(void) {
    FILETIME ft;
    LARGE_INTEGER perf;
    uintptr_t cookie;

    if (__security_cookie != HAUS_DEFAULT_SECURITY_COOKIE &&
        (__security_cookie & 0xFFFF0000u) != 0) {
        __security_cookie_complement = ~__security_cookie;
        return;
    }

    ft.dwLowDateTime = 0;
    ft.dwHighDateTime = 0;
    GetSystemTimeAsFileTime(&ft);

    cookie = (uintptr_t)ft.dwLowDateTime ^ (uintptr_t)ft.dwHighDateTime;
    cookie ^= (uintptr_t)GetCurrentProcessId();
    cookie ^= (uintptr_t)GetCurrentThreadId();
    cookie ^= (uintptr_t)&cookie;

    perf.QuadPart = 0;
    QueryPerformanceCounter(&perf);
    cookie ^= (uintptr_t)perf.LowPart ^ (uintptr_t)perf.HighPart;

    if (cookie == HAUS_DEFAULT_SECURITY_COOKIE) {
        cookie = HAUS_DEFAULT_SECURITY_COOKIE + 1u;
    } else if ((cookie & 0xFFFF0000u) == 0) {
        cookie |= (cookie | 0x4711u) << 16;
    }

    __security_cookie = cookie;
    __security_cookie_complement = ~cookie;
}

void * __cdecl memcpy(void *dst, const void *src, size_t n) {
    volatile unsigned char *d = (volatile unsigned char *)dst;
    const volatile unsigned char *s = (const volatile unsigned char *)src;
    size_t i;
    for (i = 0; i < n; ++i) {
        d[i] = s[i];
    }
    return dst;
}

void * __cdecl memmove(void *dst, const void *src, size_t n) {
    volatile unsigned char *d = (volatile unsigned char *)dst;
    const volatile unsigned char *s = (const volatile unsigned char *)src;
    size_t i;
    if (d == s || n == 0) {
        return dst;
    }
    if ((uintptr_t)d < (uintptr_t)s) {
        for (i = 0; i < n; ++i) {
            d[i] = s[i];
        }
    } else {
        for (i = n; i > 0; --i) {
            d[i - 1] = s[i - 1];
        }
    }
    return dst;
}

void * __cdecl memset(void *dst, int c, size_t n) {
    volatile unsigned char *d = (volatile unsigned char *)dst;
    unsigned char val = (unsigned char)c;
    size_t i;
    for (i = 0; i < n; ++i) {
        d[i] = val;
    }
    return dst;
}

char * __cdecl strchr(const char *s, int c) {
    char target = (char)c;
    while (*s) {
        if (*s == target) {
            return (char *)(uintptr_t)s;
        }
        ++s;
    }
    return target == '\0' ? (char *)(uintptr_t)s : NULL;
}

char * __cdecl strrchr(const char *s, int c) {
    char target = (char)c;
    const char *last = NULL;
    for (;;) {
        if (*s == target) {
            last = s;
        }
        if (*s == '\0') {
            break;
        }
        ++s;
    }
    return (char *)(uintptr_t)last;
}

char * __cdecl strstr(const char *haystack, const char *needle) {
    size_t i;
    if (*needle == '\0') {
        return (char *)(uintptr_t)haystack;
    }
    for (; *haystack; ++haystack) {
        for (i = 0; needle[i] != '\0' && haystack[i] == needle[i]; ++i) {
        }
        if (needle[i] == '\0') {
            return (char *)(uintptr_t)haystack;
        }
    }
    return NULL;
}

wchar_t * __cdecl wcschr(const wchar_t *s, wchar_t c) {
    while (*s) {
        if (*s == c) {
            return (wchar_t *)(uintptr_t)s;
        }
        ++s;
    }
    return c == L'\0' ? (wchar_t *)(uintptr_t)s : NULL;
}

wchar_t * __cdecl wcsrchr(const wchar_t *s, wchar_t c) {
    const wchar_t *last = NULL;
    for (;;) {
        if (*s == c) {
            last = s;
        }
        if (*s == L'\0') {
            break;
        }
        ++s;
    }
    return (wchar_t *)(uintptr_t)last;
}

wchar_t * __cdecl wcsstr(const wchar_t *haystack, const wchar_t *needle) {
    size_t i;
    if (*needle == L'\0') {
        return (wchar_t *)(uintptr_t)haystack;
    }
    for (; *haystack; ++haystack) {
        for (i = 0; needle[i] != L'\0' && haystack[i] == needle[i]; ++i) {
        }
        if (needle[i] == L'\0') {
            return (wchar_t *)(uintptr_t)haystack;
        }
    }
    return NULL;
}

size_t __cdecl strnlen(const char *s, size_t maxlen) {
    size_t len = 0;
    while (len < maxlen && s[len] != '\0') {
        ++len;
    }
    return len;
}

size_t __cdecl wcsnlen(const wchar_t *s, size_t maxlen) {
    size_t len = 0;
    while (len < maxlen && s[len] != L'\0') {
        ++len;
    }
    return len;
}

#if defined(_M_IX86) || defined(__i386__)
#define HAUS_WIN2K_UNARY_MATH(name) \
    extern double __cdecl haus_win2k_##name(double x); \
    __declspec(naked) void __cdecl name(void) { __asm { jmp haus_win2k_##name } } \
    __declspec(naked) void __cdecl _##name##_pentium4(void) { __asm { jmp haus_win2k_##name } } \
    __declspec(naked) void __cdecl _CI##name(void) { \
        __asm { sub esp, 8 } \
        __asm { fstp qword ptr [esp] } \
        __asm { call haus_win2k_##name } \
        __asm { add esp, 8 } \
        __asm { ret } \
    } \
    __declspec(naked) void __cdecl _CI##name##_pentium4(void) { __asm { jmp _CI##name } }

HAUS_WIN2K_UNARY_MATH(acos)
HAUS_WIN2K_UNARY_MATH(asin)
HAUS_WIN2K_UNARY_MATH(atan)
HAUS_WIN2K_UNARY_MATH(cos)
HAUS_WIN2K_UNARY_MATH(exp)
HAUS_WIN2K_UNARY_MATH(log)
HAUS_WIN2K_UNARY_MATH(log10)
HAUS_WIN2K_UNARY_MATH(sin)
HAUS_WIN2K_UNARY_MATH(tan)

extern double __cdecl haus_win2k_pow(double x, double y);
__declspec(naked) void __cdecl pow(void) { __asm { jmp haus_win2k_pow } }
__declspec(naked) void __cdecl _pow_pentium4(void) { __asm { jmp haus_win2k_pow } }
__declspec(naked) void __cdecl _CIpow(void) {
    __asm { sub esp, 16 }
    __asm { fxch st(1) }
    __asm { fstp qword ptr [esp] }
    __asm { fstp qword ptr [esp + 8] }
    __asm { call haus_win2k_pow }
    __asm { add esp, 16 }
    __asm { ret }
}
__declspec(naked) void __cdecl _CIpow_pentium4(void) { __asm { jmp _CIpow } }

extern double __cdecl haus_win2k_ceil(double x);
extern double __cdecl haus_win2k_floor(double x);
extern double __cdecl haus_win2k_modf(double x, double *iptr);

__declspec(naked) void __cdecl ceil(void) { __asm { jmp haus_win2k_ceil } }
__declspec(naked) void __cdecl _ceil_pentium4(void) { __asm { jmp haus_win2k_ceil } }
__declspec(naked) void __cdecl floor(void) { __asm { jmp haus_win2k_floor } }
__declspec(naked) void __cdecl _floor_pentium4(void) { __asm { jmp haus_win2k_floor } }
__declspec(naked) void __cdecl modf(void) { __asm { jmp haus_win2k_modf } }
__declspec(naked) void __cdecl _modf_pentium4(void) { __asm { jmp haus_win2k_modf } }
#endif
