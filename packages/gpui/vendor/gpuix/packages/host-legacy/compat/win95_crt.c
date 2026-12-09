/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/*
 * Pure-IA32/Pentium CRT startup & C99 runtime bridge for `target-win95`
 * (`/NODEFAULTLIB` + `crtdll.lib`) avoiding `libcmt`, `libucrt`, `msvcrt.dll`,
 * SSE/SSE2, and `cmov*` instructions completely.
 */

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif

#include <windows.h>
#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>

#if defined(_MSC_VER) && !defined(__clang__)
#pragma function(memcpy, memmove, memset, memcmp, strlen, strcmp, strchr, strrchr, strstr)
#endif

#ifdef HAUS_USE_MSVCRT
__declspec(dllimport) extern unsigned char _iob[];
#define HAUS_IOB_ARRAY _iob
extern void __cdecl haus_win2k_run_crt_inits(void);
extern void __cdecl haus_win2k_run_crt_terms(void);
#else
__declspec(dllimport) extern unsigned char _iob_dll[];
#define HAUS_IOB_ARRAY _iob_dll
#endif
extern int __cdecl vfprintf(void *stream, const char *fmt, va_list ap);
extern int __cdecl sprintf(char *buf, const char *fmt, ...);
extern long __cdecl time(long *t);
extern void __cdecl abort(void);
extern void *__cdecl malloc(size_t size);
extern void __cdecl free(void *ptr);
extern int __cdecl main(int argc, char **argv);

int _fltused = 1;
uintptr_t __security_cookie = 0xBB40E64Eu;

__declspec(noreturn) void __cdecl __report_gsfailure(void) {
    TerminateProcess(GetCurrentProcess(), 0xC0000409u);
    for (;;) {}
}

void __fastcall __security_check_cookie(uintptr_t cookie) {
    if (cookie != __security_cookie) {
        __report_gsfailure();
    }
}

#if defined(_M_IX86) || defined(__i386__)
__declspec(naked) void __cdecl _chkstk(void) {
    __asm {
        push ecx
        lea ecx, [esp + 4]
        sub ecx, eax
        sbb eax, eax
        not eax
        and ecx, eax
        mov eax, esp
        and eax, 0xFFFFF000
    cs10:
        cmp ecx, eax
        jae cs20
        sub eax, 0x1000
        test dword ptr [eax], eax
        jmp cs10
    cs20:
        mov eax, ecx
        pop ecx
        xchg eax, esp
        mov eax, dword ptr [eax]
        mov dword ptr [esp], eax
        ret
    }
}
__declspec(naked) void __cdecl _alloca_probe(void) {
    __asm { jmp _chkstk }
}
#endif

/* Minimal valid IMAGE_TLS_DIRECTORY32 satisfying rustc's /INCLUDE:__tls_used (has-thread-local=false). */
static unsigned long haus_tls_index_slot = 0;
const unsigned long _tls_used[6] = { 0, 0, (unsigned long)&haus_tls_index_slot, 0, 0, 0 };

static uint64_t __cdecl haus_aulldiv(uint64_t a, uint64_t b) {
    uint64_t q = 0, r = 0;
    int i;
    if (b == 0) return 0;
    for (i = 63; i >= 0; --i) {
        r = (r << 1) | ((a >> i) & 1u);
        if (r >= b) {
            r -= b;
            q |= (1ull << i);
        }
    }
    return q;
}

static uint64_t __cdecl haus_aullrem(uint64_t a, uint64_t b) {
    uint64_t r = 0;
    int i;
    if (b == 0) return 0;
    for (i = 63; i >= 0; --i) {
        r = (r << 1) | ((a >> i) & 1u);
        if (r >= b) r -= b;
    }
    return r;
}

static int64_t __cdecl haus_alldiv(int64_t a, int64_t b) {
    int neg = ((a < 0) ^ (b < 0));
    uint64_t ua = a < 0 ? (uint64_t)(-(a + 1)) + 1ull : (uint64_t)a;
    uint64_t ub = b < 0 ? (uint64_t)(-(b + 1)) + 1ull : (uint64_t)b;
    uint64_t uq = haus_aulldiv(ua, ub);
    return neg ? -(int64_t)uq : (int64_t)uq;
}

static int64_t __cdecl haus_allrem(int64_t a, int64_t b) {
    int neg = (a < 0);
    uint64_t ua = a < 0 ? (uint64_t)(-(a + 1)) + 1ull : (uint64_t)a;
    uint64_t ub = b < 0 ? (uint64_t)(-(b + 1)) + 1ull : (uint64_t)b;
    uint64_t ur = haus_aullrem(ua, ub);
    return neg ? -(int64_t)ur : (int64_t)ur;
}

/* MSVC/LLVM x86 64-bit div/rem ABI: undecorated __alldiv/__aulldiv/__allrem/__aullrem with ret 16. */
#define HAUS_I64_DIVREM_STUB(sym, helper)            \
    __declspec(naked) void __cdecl sym(void) {       \
        __asm { push dword ptr [esp + 16] }          \
        __asm { push dword ptr [esp + 16] }          \
        __asm { push dword ptr [esp + 16] }          \
        __asm { push dword ptr [esp + 16] }          \
        __asm { call helper }                        \
        __asm { add esp, 16 }                        \
        __asm { ret 16 }                             \
    }

HAUS_I64_DIVREM_STUB(_aulldiv, haus_aulldiv)
HAUS_I64_DIVREM_STUB(_aullrem, haus_aullrem)
HAUS_I64_DIVREM_STUB(_alldiv, haus_alldiv)
HAUS_I64_DIVREM_STUB(_allrem, haus_allrem)

void *__cdecl __acrt_iob_func(unsigned idx) {
    return (void *)(HAUS_IOB_ARRAY + (size_t)idx * 32u);
}

int __cdecl __stdio_common_vfprintf(
    uint64_t options, void *stream, const char *fmt, void *locale, va_list ap
) {
    (void)options;
    (void)locale;
    return vfprintf(stream, fmt, ap);
}

static void haus_putc_buf(char *buf, size_t cap, size_t *pos, char ch) {
    if (buf && *pos + 1u < cap) {
        buf[*pos] = ch;
    }
    *pos += 1u;
}

static int haus_vsnprintf_core(char *buf, size_t cap, const char *fmt, va_list ap) {
    size_t pos = 0;
    const char *p = fmt ? fmt : "";
    while (*p) {
        if (*p != '%') {
            haus_putc_buf(buf, cap, &pos, *p++);
            continue;
        }
        p++;
        if (*p == '%') {
            haus_putc_buf(buf, cap, &pos, *p++);
            continue;
        }
        int left = 0, plus = 0, space = 0, alt = 0, zero = 0;
        for (;;) {
            if (*p == '-') left = 1;
            else if (*p == '+') plus = 1;
            else if (*p == ' ') space = 1;
            else if (*p == '#') alt = 1;
            else if (*p == '0') zero = 1;
            else break;
            p++;
        }
        int width = 0;
        if (*p == '*') { width = va_arg(ap, int); if (width < 0) { left = 1; width = -width; } p++; }
        else while (*p >= '0' && *p <= '9') { width = width * 10 + (*p++ - '0'); }
        int prec = -1;
        if (*p == '.') {
            p++;
            prec = 0;
            if (*p == '*') { prec = va_arg(ap, int); p++; }
            else while (*p >= '0' && *p <= '9') { prec = prec * 10 + (*p++ - '0'); }
        }
        int len_mod = 0; /* 1=l, 2=ll/I64/j, 3=z/t */
        if (p[0] == 'l' && p[1] == 'l') { len_mod = 2; p += 2; }
        else if (p[0] == 'I' && p[1] == '6' && p[2] == '4') { len_mod = 2; p += 3; }
        else if (*p == 'l') { len_mod = 1; p++; }
        else if (*p == 'z' || *p == 't') { len_mod = 3; p++; }
        else if (*p == 'h') { p++; if (*p == 'h') p++; }

        char spec = *p ? *p++ : '\0';
        if (spec == 'c') {
            char c = (char)va_arg(ap, int);
            int pad = width > 1 ? width - 1 : 0;
            if (!left) while (pad-- > 0) haus_putc_buf(buf, cap, &pos, ' ');
            haus_putc_buf(buf, cap, &pos, c);
            if (left) while (pad-- > 0) haus_putc_buf(buf, cap, &pos, ' ');
        } else if (spec == 's') {
            const char *s = va_arg(ap, const char *);
            size_t slen = 0;
            if (!s) s = "(null)";
            while (s[slen] && (prec < 0 || slen < (size_t)prec)) slen++;
            int pad = (int)slen < width ? width - (int)slen : 0;
            if (!left) while (pad-- > 0) haus_putc_buf(buf, cap, &pos, ' ');
            for (size_t i = 0; i < slen; ++i) haus_putc_buf(buf, cap, &pos, s[i]);
            if (left) while (pad-- > 0) haus_putc_buf(buf, cap, &pos, ' ');
        } else if (spec == 'f' || spec == 'F' || spec == 'e' || spec == 'E' || spec == 'g' || spec == 'G') {
            double val = va_arg(ap, double);
            char fbuf[128];
            char ffmt[16];
            int fi = 0;
            ffmt[fi++] = '%';
            if (plus) ffmt[fi++] = '+';
            if (prec >= 0) {
                ffmt[fi++] = '.';
                if (prec > 99) prec = 99;
                if (prec >= 10) ffmt[fi++] = (char)('0' + prec / 10);
                ffmt[fi++] = (char)('0' + prec % 10);
            }
            ffmt[fi++] = spec;
            ffmt[fi] = '\0';
            sprintf(fbuf, ffmt, val);
            size_t flen = 0;
            while (fbuf[flen]) flen++;
            int pad = (int)flen < width ? width - (int)flen : 0;
            if (!left) while (pad-- > 0) haus_putc_buf(buf, cap, &pos, zero ? '0' : ' ');
            for (size_t i = 0; i < flen; ++i) haus_putc_buf(buf, cap, &pos, fbuf[i]);
            if (left) while (pad-- > 0) haus_putc_buf(buf, cap, &pos, ' ');
        } else if (spec == 'd' || spec == 'i' || spec == 'u' || spec == 'x' || spec == 'X' || spec == 'o' || spec == 'p') {
            int is_signed = (spec == 'd' || spec == 'i');
            int base = (spec == 'x' || spec == 'X' || spec == 'p') ? 16 : (spec == 'o' ? 8 : 10);
            int upper = (spec == 'X' || spec == 'p');
            uint64_t uval;
            char sign = 0;
            if (spec == 'p') {
                uval = (uint64_t)(uintptr_t)va_arg(ap, void *);
                alt = 1;
            } else if (is_signed) {
                int64_t sval = (len_mod == 2) ? va_arg(ap, int64_t) : (int64_t)va_arg(ap, int);
                if (sval < 0) { sign = '-'; uval = (uint64_t)(-(sval + 1)) + 1ull; }
                else { uval = (uint64_t)sval; if (plus) sign = '+'; else if (space) sign = ' '; }
            } else {
                uval = (len_mod == 2) ? va_arg(ap, uint64_t) : (uint64_t)va_arg(ap, unsigned int);
            }
            char digits[32];
            int dlen = 0;
            const char *hex = upper ? "0123456789ABCDEF" : "0123456789abcdef";
            if (uval == 0 && prec != 0) digits[dlen++] = '0';
            while (uval > 0) {
                uint64_t rem = haus_aullrem(uval, (uint64_t)base);
                uval = haus_aulldiv(uval, (uint64_t)base);
                digits[dlen++] = hex[(size_t)rem];
            }
            int zeros = (prec > dlen) ? (prec - dlen) : 0;
            int prefix_len = (sign ? 1 : 0) + ((alt && base == 16 && (digits[0] != '0' || dlen > 1 || spec == 'p')) ? 2 : 0);
            int total = prefix_len + zeros + dlen;
            int pad = width > total ? width - total : 0;
            if (!left && !(zero && prec < 0)) while (pad-- > 0) haus_putc_buf(buf, cap, &pos, ' ');
            if (sign) haus_putc_buf(buf, cap, &pos, sign);
            if (prefix_len >= 2) { haus_putc_buf(buf, cap, &pos, '0'); haus_putc_buf(buf, cap, &pos, upper ? 'X' : 'x'); }
            if (!left && zero && prec < 0) while (pad-- > 0) haus_putc_buf(buf, cap, &pos, '0');
            while (zeros-- > 0) haus_putc_buf(buf, cap, &pos, '0');
            while (dlen > 0) haus_putc_buf(buf, cap, &pos, digits[--dlen]);
            if (left) while (pad-- > 0) haus_putc_buf(buf, cap, &pos, ' ');
        } else if (spec == 'n') {
            int *out_n = va_arg(ap, int *);
            if (out_n) *out_n = (int)pos;
        }
    }
    if (buf && cap > 0) {
        buf[pos < cap ? pos : cap - 1u] = '\0';
    }
    return (int)pos;
}

int __cdecl __stdio_common_vsprintf(
    uint64_t options, char *buf, size_t buf_count, const char *fmt, void *locale, va_list ap
) {
    (void)options;
    (void)locale;
    return haus_vsnprintf_core(buf, buf_count, fmt, ap);
}

int __cdecl __stdio_common_vsprintf_s(
    uint64_t options, char *buf, size_t buf_count, const char *fmt, void *locale, va_list ap
) {
    (void)options;
    (void)locale;
    return haus_vsnprintf_core(buf, buf_count, fmt, ap);
}

void __cdecl qsort_s(
    void *base, size_t num, size_t size,
    int (__cdecl *cmp)(void *, const void *, const void *), void *ctx
) {
    unsigned char *arr = (unsigned char *)base;
    size_t i, j, k;
    for (i = 1; i < num; ++i) {
        for (j = i; j > 0 && cmp(ctx, arr + (j - 1u) * size, arr + j * size) > 0; --j) {
            unsigned char *a = arr + (j - 1u) * size;
            unsigned char *b = arr + j * size;
            for (k = 0; k < size; ++k) {
                unsigned char t = a[k]; a[k] = b[k]; b[k] = t;
            }
        }
    }
}

typedef void (__cdecl *haus_atexit_fn)(void);
static haus_atexit_fn haus_atexit_list[64];
static size_t haus_atexit_count = 0;

int __cdecl atexit(haus_atexit_fn fn) {
    if (!fn || haus_atexit_count >= 64u) return -1;
    haus_atexit_list[haus_atexit_count++] = fn;
    return 0;
}

void __cdecl _wassert(const wchar_t *msg, const wchar_t *file, unsigned line) {
    (void)msg; (void)file; (void)line;
    OutputDebugStringA("Haus Win95 CRT assertion failed\n");
    abort();
}

int64_t __cdecl _time64(int64_t *out) {
    long t32 = time(NULL);
    int64_t v = (int64_t)t32;
    if (out) *out = v;
    return v;
}

short __cdecl _dclass(double x) {
    uint64_t bits = 0;
    uint64_t exp, frac;
    for (size_t i = 0; i < 8; ++i) ((unsigned char *)&bits)[i] = ((const unsigned char *)&x)[i];
    exp = (bits >> 52) & 0x7FFull;
    frac = bits & 0x000FFFFFFFFFFFFFull;
    if (exp == 0x7FFull) return frac ? 2 : 1; /* NAN : INF */
    if (exp == 0) return frac ? -2 : 0;      /* SUBNORMAL : ZERO */
    return -1;                               /* FINITE */
}

int __cdecl _dsign(double x) {
    uint64_t bits = 0;
    for (size_t i = 0; i < 8; ++i) ((unsigned char *)&bits)[i] = ((const unsigned char *)&x)[i];
    return (bits & (1ull << 63)) ? 1 : 0;
}

short __cdecl _fdclass(float x) {
    uint32_t bits = 0;
    uint32_t exp, frac;
    for (size_t i = 0; i < 4; ++i) ((unsigned char *)&bits)[i] = ((const unsigned char *)&x)[i];
    exp = (bits >> 23) & 0xFFu;
    frac = bits & 0x7FFFFFu;
    if (exp == 0xFFu) return frac ? 2 : 1;
    if (exp == 0) return frac ? -2 : 0;
    return -1;
}

void *__cdecl memcpy(void *dst, const void *src, size_t len) {
    unsigned char *d = (unsigned char *)dst;
    const unsigned char *s = (const unsigned char *)src;
    while (len--) *d++ = *s++;
    return dst;
}
void *__cdecl memmove(void *dst, const void *src, size_t len) {
    unsigned char *d = (unsigned char *)dst;
    const unsigned char *s = (const unsigned char *)src;
    if (d == s || len == 0) return dst;
    if (d < s) { while (len--) *d++ = *s++; }
    else { d += len; s += len; while (len--) *--d = *--s; }
    return dst;
}
void *__cdecl memset(void *dst, int val, size_t len) {
    unsigned char *d = (unsigned char *)dst;
    unsigned char v = (unsigned char)val;
    while (len--) *d++ = v;
    return dst;
}
int __cdecl memcmp(const void *a, const void *b, size_t len) {
    const unsigned char *pa = (const unsigned char *)a, *pb = (const unsigned char *)b;
    while (len--) { if (*pa != *pb) return (int)*pa - (int)*pb; pa++; pb++; }
    return 0;
}
void *__cdecl memchr(const void *ptr, int val, size_t len) {
    const unsigned char *p = (const unsigned char *)ptr;
    unsigned char v = (unsigned char)val;
    while (len--) { if (*p == v) return (void *)p; p++; }
    return NULL;
}
size_t __cdecl strlen(const char *s) { const char *p = s; while (*p) p++; return (size_t)(p - s); }
size_t __cdecl strnlen(const char *s, size_t max) {
    size_t n = 0; while (n < max && s[n]) n++; return n;
}
int __cdecl strcmp(const char *a, const char *b) {
    while (*a && *a == *b) { a++; b++; }
    return (int)(unsigned char)*a - (int)(unsigned char)*b;
}
int __cdecl strncmp(const char *a, const char *b, size_t n) {
    while (n && *a && *a == *b) { a++; b++; n--; }
    return n == 0 ? 0 : ((int)(unsigned char)*a - (int)(unsigned char)*b);
}
char *__cdecl strchr(const char *s, int c) {
    char ch = (char)c;
    while (*s) { if (*s == ch) return (char *)s; s++; }
    return ch == '\0' ? (char *)s : NULL;
}
char *__cdecl strrchr(const char *s, int c) {
    char ch = (char)c;
    const char *last = NULL;
    for (;;) { if (*s == ch) last = s; if (*s == '\0') break; s++; }
    return (char *)last;
}
char *__cdecl strstr(const char *hay, const char *needle) {
    size_t nlen;
    if (!*needle) return (char *)hay;
    nlen = strlen(needle);
    for (; *hay; ++hay) {
        if (*hay == *needle && strncmp(hay, needle, nlen) == 0) return (char *)hay;
    }
    return NULL;
}
char *__cdecl strpbrk(const char *s, const char *accept) {
    for (; *s; ++s) { if (strchr(accept, (unsigned char)*s)) return (char *)s; }
    return NULL;
}

void __cdecl mainCRTStartup(void) {
    char *argv_buf[64];
    int argc = 0;
    const char *cmd = GetCommandLineA();
    char *copy = NULL;
    if (cmd) {
        size_t len = strlen(cmd);
        copy = (char *)malloc(len + 1u);
        if (copy) {
            size_t i = 0;
            memcpy(copy, cmd, len + 1u);
            while (copy[i] && argc < 63) {
                while (copy[i] == ' ' || copy[i] == '\t') i++;
                if (!copy[i]) break;
                if (copy[i] == '"') {
                    i++;
                    argv_buf[argc++] = &copy[i];
                    while (copy[i] && copy[i] != '"') i++;
                    if (copy[i] == '"') copy[i++] = '\0';
                } else {
                    argv_buf[argc++] = &copy[i];
                    while (copy[i] && copy[i] != ' ' && copy[i] != '\t') i++;
                    if (copy[i]) copy[i++] = '\0';
                }
            }
        }
    }
    if (argc == 0) {
        static char prog[] =
#ifdef HAUS_USE_MSVCRT
            "haus-desktop-win2k.exe";
#else
            "haus-desktop-win95.exe";
#endif
        argv_buf[0] = prog;
        argc = 1;
    }
    argv_buf[argc] = NULL;
#ifdef HAUS_USE_MSVCRT
    haus_win2k_run_crt_inits();
#endif
    int rc = main(argc, argv_buf);
    while (haus_atexit_count > 0) haus_atexit_list[--haus_atexit_count]();
#ifdef HAUS_USE_MSVCRT
    haus_win2k_run_crt_terms();
#endif
    free(copy);
    ExitProcess((UINT)rc);
}

void __cdecl WinMainCRTStartup(void) {
    mainCRTStartup();
}
