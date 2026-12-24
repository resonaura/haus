/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Floating-point text of the C library, which no code of this image uses. ESP-IDF names both
 * functions in its ROM call table, so newlib's versions (with dtoa, strtod and big numbers,
 * about 15 KB) were linked although every value is printed and parsed as an integer.
 *
 * A float conversion fails as the C standard allows: printf returns a negative number and scanf
 * reports no match. tools/floats.ts refuses an image whose format strings ask for one.
 */

#include <cstdarg>
#include <cstdio>
#include <reent.h>

extern "C" int _printf_float(struct _reent *, void *, FILE *, int (*)(struct _reent *, FILE *, const char *, size_t),
                             va_list *) {
    return -1;
}

/* 1 is newlib's MATCH_FAILURE. */
extern "C" int _scanf_float(struct _reent *, void *, FILE *, va_list *) { return 1; }
