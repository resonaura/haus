/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Pure-Rust IEEE-754 `libm` C math exports (`f64` and `f32`) for `target-win95` (`/NODEFAULTLIB`).

macro_rules! win95_unary_f64 {
    ($($name:ident),* $(,)?) => {
        $(
            #[unsafe(no_mangle)]
            pub extern "C" fn $name(x: f64) -> f64 {
                libm::$name(x)
            }
        )*
    };
}

macro_rules! win95_unary_f32 {
    ($($name:ident),* $(,)?) => {
        $(
            #[unsafe(no_mangle)]
            pub extern "C" fn $name(x: f32) -> f32 {
                libm::$name(x)
            }
        )*
    };
}

win95_unary_f64!(
    acos, acosh, asin, asinh, atan, atanh, cbrt, ceil, cos, cosh, exp, exp2, expm1, floor, log,
    log10, log1p, log2, round, sin, sinh, sqrt, tan, tanh, trunc
);

win95_unary_f32!(
    acosf, acoshf, asinf, asinhf, atanf, atanhf, cbrtf, ceilf, cosf, coshf, expf, exp2f, expm1f,
    floorf, logf, log10f, log1pf, log2f, roundf, sinf, sinhf, sqrtf, tanf, tanhf, truncf
);

#[unsafe(no_mangle)]
pub extern "C" fn atan2(y: f64, x: f64) -> f64 {
    libm::atan2(y, x)
}

#[unsafe(no_mangle)]
pub extern "C" fn atan2f(y: f32, x: f32) -> f32 {
    libm::atan2f(y, x)
}

#[unsafe(no_mangle)]
pub extern "C" fn fmod(x: f64, y: f64) -> f64 {
    libm::fmod(x, y)
}

#[unsafe(no_mangle)]
pub extern "C" fn fmodf(x: f32, y: f32) -> f32 {
    libm::fmodf(x, y)
}

#[unsafe(no_mangle)]
pub extern "C" fn hypot(x: f64, y: f64) -> f64 {
    libm::hypot(x, y)
}

#[unsafe(no_mangle)]
pub extern "C" fn hypotf(x: f32, y: f32) -> f32 {
    libm::hypotf(x, y)
}

#[unsafe(export_name = "_hypotf")]
pub extern "C" fn msvc_hypotf(x: f32, y: f32) -> f32 {
    libm::hypotf(x, y)
}

#[unsafe(no_mangle)]
pub extern "C" fn pow(x: f64, y: f64) -> f64 {
    libm::pow(x, y)
}

#[unsafe(no_mangle)]
pub extern "C" fn powf(x: f32, y: f32) -> f32 {
    libm::powf(x, y)
}

#[unsafe(no_mangle)]
pub extern "C" fn fma(x: f64, y: f64, z: f64) -> f64 {
    libm::fma(x, y, z)
}

#[unsafe(no_mangle)]
pub extern "C" fn fmaf(x: f32, y: f32, z: f32) -> f32 {
    libm::fmaf(x, y, z)
}

#[unsafe(no_mangle)]
pub extern "C" fn ldexp(x: f64, n: core::ffi::c_int) -> f64 {
    libm::ldexp(x, n)
}

#[unsafe(no_mangle)]
pub extern "C" fn ldexpf(x: f32, n: core::ffi::c_int) -> f32 {
    libm::ldexpf(x, n)
}

#[unsafe(no_mangle)]
pub extern "C" fn scalbn(x: f64, n: core::ffi::c_int) -> f64 {
    libm::scalbn(x, n)
}

#[unsafe(no_mangle)]
pub extern "C" fn lrint(x: f64) -> core::ffi::c_long {
    libm::rint(x) as core::ffi::c_long
}

/// # Safety
/// `exp_out` must be null or point to a valid writable `c_int`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn frexp(x: f64, exp_out: *mut core::ffi::c_int) -> f64 {
    let (m, exp) = libm::frexp(x);
    if !exp_out.is_null() {
        unsafe { *exp_out = exp };
    }
    m
}

/// # Safety
/// `iptr` must be null or point to a valid writable `f64`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn modf(x: f64, iptr: *mut f64) -> f64 {
    let (frac, int_part) = libm::modf(x);
    if !iptr.is_null() {
        unsafe { *iptr = int_part };
    }
    frac
}

/// Retains pure-IEEE `libm` C symbols during LTO linking against QuickJS-NG / aws-lc-sys / naga.
#[inline(never)]
pub fn keep_alive() {
    let fns: [*const (); 65] = [
        acos as *const (), acosh as *const (), asin as *const (), asinh as *const (),
        atan as *const (), atan2 as *const (), atanh as *const (), cbrt as *const (),
        ceil as *const (), cos as *const (), cosh as *const (), exp as *const (),
        exp2 as *const (), expm1 as *const (), floor as *const (), fma as *const (),
        fmod as *const (), frexp as *const (), hypot as *const (), ldexp as *const (),
        log as *const (), log10 as *const (), log1p as *const (), log2 as *const (),
        lrint as *const (), modf as *const (), pow as *const (), round as *const (),
        scalbn as *const (), sin as *const (), sinh as *const (), sqrt as *const (),
        tan as *const (), tanh as *const (), trunc as *const (),
        acosf as *const (), acoshf as *const (), asinf as *const (), asinhf as *const (),
        atanf as *const (), atan2f as *const (), atanhf as *const (), cbrtf as *const (),
        ceilf as *const (), cosf as *const (), coshf as *const (), expf as *const (),
        exp2f as *const (), expm1f as *const (), floorf as *const (), fmaf as *const (),
        fmodf as *const (), hypotf as *const (), msvc_hypotf as *const (), ldexpf as *const (),
        logf as *const (), log10f as *const (), log1pf as *const (), log2f as *const (),
        powf as *const (), roundf as *const (), sinf as *const (), sinhf as *const (),
        sqrtf as *const (), tanf as *const (),
    ];
    let tail: [*const (); 2] = [tanhf as *const (), truncf as *const ()];
    core::hint::black_box((&fns, &tail));
}
