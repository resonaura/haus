/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Floating-point text of the C library, which no code of this image uses. ESP-IDF names both
 * functions in its ROM call table, so newlib's versions (with dtoa, strtod and big numbers,
 * about 15 KB) were linked although every value is printed and parsed as an integer.
 *
 * A float conversion fails as the C standard allows: printf returns a negative number and scanf
 * reports no match. tools/floats.ts refuses an image whose format strings ask for one.
 *
 * The images are built without exceptions, so a throw of libstdc++ ends in abort(). Its throwing
 * helper still brought the exception classes with their strings and allocator.
 */

#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <reent.h>

#include "sdkconfig.h"

extern "C" int _printf_float(struct _reent *, void *, FILE *, int (*)(struct _reent *, FILE *, const char *, size_t),
                             va_list *) {
    return -1;
}

/* 1 is newlib's MATCH_FAILURE. */
extern "C" int _scanf_float(struct _reent *, void *, FILE *, va_list *) { return 1; }

#ifndef CONFIG_COMPILER_CXX_EXCEPTIONS
/* std::string_view::substr past the end: the same abort() without the exception object. */
namespace std {
[[noreturn]] void __throw_out_of_range_fmt(const char *, ...) { abort(); }
} // namespace std
#endif
