/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Pure-Rust IEEE-754 `libm` math exports for the Windows 2000 (`i586`, no-SSE2) target.
//!
//! Replaces VS2022 `libucrt.lib` `tran\i386\*` math objects (which embed SSE2/Pentium4
//! instructions and `stmxcsr` fast-exit checks) with pure IA32/x87 codegen.

#[unsafe(no_mangle)]
pub extern "C" fn haus_win2k_acos(x: f64) -> f64 {
    libm::acos(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn haus_win2k_asin(x: f64) -> f64 {
    libm::asin(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn haus_win2k_atan(x: f64) -> f64 {
    libm::atan(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn haus_win2k_ceil(x: f64) -> f64 {
    libm::ceil(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn haus_win2k_cos(x: f64) -> f64 {
    libm::cos(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn haus_win2k_exp(x: f64) -> f64 {
    libm::exp(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn haus_win2k_floor(x: f64) -> f64 {
    libm::floor(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn haus_win2k_log(x: f64) -> f64 {
    libm::log(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn haus_win2k_log10(x: f64) -> f64 {
    libm::log10(x)
}

/// # Safety
/// `iptr` must be a valid writable pointer to an `f64` when non-null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn haus_win2k_modf(x: f64, iptr: *mut f64) -> f64 {
    let (frac, int_part) = libm::modf(x);
    if !iptr.is_null() {
        unsafe { *iptr = int_part };
    }
    frac
}

#[unsafe(no_mangle)]
pub extern "C" fn haus_win2k_pow(x: f64, y: f64) -> f64 {
    libm::pow(x, y)
}

#[unsafe(no_mangle)]
pub extern "C" fn haus_win2k_sin(x: f64) -> f64 {
    libm::sin(x)
}

#[unsafe(no_mangle)]
pub extern "C" fn haus_win2k_tan(x: f64) -> f64 {
    libm::tan(x)
}

/// Prevents LTO from stripping exports before native `haus_win2k_crt.obj` references resolve.
#[inline(never)]
pub fn keep_alive() {
    let fns: [*const (); 13] = [
        haus_win2k_acos as *const (),
        haus_win2k_asin as *const (),
        haus_win2k_atan as *const (),
        haus_win2k_ceil as *const (),
        haus_win2k_cos as *const (),
        haus_win2k_exp as *const (),
        haus_win2k_floor as *const (),
        haus_win2k_log as *const (),
        haus_win2k_log10 as *const (),
        haus_win2k_modf as *const (),
        haus_win2k_pow as *const (),
        haus_win2k_sin as *const (),
        haus_win2k_tan as *const (),
    ];
    core::hint::black_box(&fns);
}
