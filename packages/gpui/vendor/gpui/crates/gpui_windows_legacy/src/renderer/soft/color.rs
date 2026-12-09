/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use gpui::{Background, ColorSpace, Hsla, LinearColorStop, Rgba};

/// Exact `#[repr(C)]` mirror of `gpui::Background` (`crates/gpui/src/color.rs`).
#[derive(Clone, Copy)]
#[repr(C)]
pub(crate) struct RawBackground {
    pub(crate) tag: u32,
    pub(crate) color_space: ColorSpace,
    pub(crate) solid: Hsla,
    pub(crate) gradient_angle_or_pattern_height: f32,
    pub(crate) colors: [LinearColorStop; 2],
    pub(crate) _pad: u32,
}

const _: () = assert!(std::mem::size_of::<Background>() == std::mem::size_of::<RawBackground>());
const _: () = assert!(std::mem::align_of::<Background>() == std::mem::align_of::<RawBackground>());

pub(crate) const BG_TAG_SOLID: u32 = 0;
pub(crate) const BG_TAG_LINEAR_GRADIENT: u32 = 1;
pub(crate) const BG_TAG_PATTERN_SLASH: u32 = 2;
pub(crate) const BG_TAG_CHECKERBOARD: u32 = 3;

#[inline]
pub(crate) fn decode_background(bg: Background) -> RawBackground {
    // SAFETY: Both `Background` and `RawBackground` are `#[repr(C)]` with
    // statically verified identical size, alignment, and field types.
    unsafe { std::mem::transmute::<Background, RawBackground>(bg) }
}

#[inline]
pub(crate) fn hsla_to_rgba(c: Hsla) -> [f32; 4] {
    let r = Rgba::from(c);
    [r.r, r.g, r.b, r.a]
}

#[inline]
fn srgb_to_linear(c: f32) -> f32 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

#[inline]
fn linear_to_srgb(c: f32) -> f32 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.0031308 {
        12.92 * c
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

#[inline]
fn linear_srgb_to_oklab(r: f32, g: f32, b: f32) -> [f32; 3] {
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ]
}

#[inline]
fn oklab_to_linear_srgb(l: f32, a: f32, b: f32) -> [f32; 3] {
    let l_ = (l + 0.3963377774 * a + 0.2158037573 * b).powi(3);
    let m_ = (l - 0.1055613458 * a - 0.0638541728 * b).powi(3);
    let s_ = (l - 0.0894841775 * a - 1.2914855480 * b).powi(3);
    [
        4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
        -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
        -0.0041960863 * l_ - 0.7034186147 * m_ + 1.7076147010 * s_,
    ]
}

#[inline]
pub(crate) fn srgb_to_oklab(rgb: [f32; 3]) -> [f32; 3] {
    linear_srgb_to_oklab(
        srgb_to_linear(rgb[0]),
        srgb_to_linear(rgb[1]),
        srgb_to_linear(rgb[2]),
    )
}

#[inline]
pub(crate) fn oklab_to_srgb(lab: [f32; 3]) -> [f32; 3] {
    let rgb = oklab_to_linear_srgb(lab[0], lab[1], lab[2]);
    [
        linear_to_srgb(rgb[0]),
        linear_to_srgb(rgb[1]),
        linear_to_srgb(rgb[2]),
    ]
}

#[inline]
pub(crate) fn mix_color(a: [f32; 4], b: [f32; 4], t: f32, space: ColorSpace) -> [f32; 4] {
    let t = t.clamp(0.0, 1.0);
    let alpha = a[3] + (b[3] - a[3]) * t;
    match space {
        ColorSpace::Srgb => [
            a[0] + (b[0] - a[0]) * t,
            a[1] + (b[1] - a[1]) * t,
            a[2] + (b[2] - a[2]) * t,
            alpha,
        ],
        ColorSpace::Oklab => {
            let la = srgb_to_oklab([a[0], a[1], a[2]]);
            let lb = srgb_to_oklab([b[0], b[1], b[2]]);
            let rgb = oklab_to_srgb([
                la[0] + (lb[0] - la[0]) * t,
                la[1] + (lb[1] - la[1]) * t,
                la[2] + (lb[2] - la[2]) * t,
            ]);
            [rgb[0], rgb[1], rgb[2], alpha]
        }
    }
}

/// Per-primitive precomputed background evaluator avoiding repeated per-pixel
/// trig, HSLA->RGBA, and Oklab conversions across solid and gradient quads.
pub(crate) enum PreparedBackground {
    Solid([f32; 4]),
    LinearGradient {
        dx: f32,
        dy: f32,
        cx: f32,
        cy: f32,
        inv_len: f32,
        p0: f32,
        p1: f32,
        c0: [f32; 4],
        c1: [f32; 4],
        lab0: [f32; 3],
        lab1: [f32; 3],
        oklab: bool,
    },
    Other(RawBackground),
}

impl PreparedBackground {
    pub(crate) fn new(raw: RawBackground, x0: f32, y0: f32, w: f32, h: f32) -> Self {
        match raw.tag {
            BG_TAG_SOLID => Self::Solid(hsla_to_rgba(raw.solid)),
            BG_TAG_LINEAR_GRADIENT => {
                let angle_rad = raw.gradient_angle_or_pattern_height.to_radians();
                let dx = angle_rad.sin();
                let dy = -angle_rad.cos();
                let half_len = (dx.abs() * w + dy.abs() * h) * 0.5;
                let inv_len = if half_len > 1e-4 {
                    1.0 / (2.0 * half_len)
                } else {
                    0.0
                };
                let c0 = hsla_to_rgba(raw.colors[0].color);
                let c1 = hsla_to_rgba(raw.colors[1].color);
                let oklab = matches!(raw.color_space, ColorSpace::Oklab);
                let (lab0, lab1) = if oklab {
                    (srgb_to_oklab([c0[0], c0[1], c0[2]]), srgb_to_oklab([c1[0], c1[1], c1[2]]))
                } else {
                    ([0.0; 3], [0.0; 3])
                };
                Self::LinearGradient {
                    dx,
                    dy,
                    cx: x0 + w * 0.5,
                    cy: y0 + h * 0.5,
                    inv_len,
                    p0: raw.colors[0].percentage,
                    p1: raw.colors[1].percentage,
                    c0,
                    c1,
                    lab0,
                    lab1,
                    oklab,
                }
            }
            _ => Self::Other(raw),
        }
    }

    #[inline]
    pub(crate) fn eval(&self, px: f32, py: f32, x0: f32, y0: f32, w: f32, h: f32) -> [f32; 4] {
        match self {
            Self::Solid(rgba) => *rgba,
            Self::LinearGradient {
                dx,
                dy,
                cx,
                cy,
                inv_len,
                p0,
                p1,
                c0,
                c1,
                lab0,
                lab1,
                oklab,
            } => {
                let t_raw = if *inv_len > 0.0 {
                    ((px - *cx) * *dx + (py - *cy) * *dy) * *inv_len + 0.5
                } else {
                    0.0
                };
                let t = if (*p1 - *p0).abs() > 1e-5 {
                    ((t_raw - *p0) / (*p1 - *p0)).clamp(0.0, 1.0)
                } else if t_raw < *p0 {
                    0.0
                } else {
                    1.0
                };
                let alpha = c0[3] + (c1[3] - c0[3]) * t;
                if *oklab {
                    let rgb = oklab_to_srgb([
                        lab0[0] + (lab1[0] - lab0[0]) * t,
                        lab0[1] + (lab1[1] - lab0[1]) * t,
                        lab0[2] + (lab1[2] - lab0[2]) * t,
                    ]);
                    [rgb[0], rgb[1], rgb[2], alpha]
                } else {
                    [
                        c0[0] + (c1[0] - c0[0]) * t,
                        c0[1] + (c1[1] - c0[1]) * t,
                        c0[2] + (c1[2] - c0[2]) * t,
                        alpha,
                    ]
                }
            }
            Self::Other(raw) => eval_background(raw, px, py, x0, y0, w, h),
        }
    }
}

/// Evaluates `Background` at pixel `(px, py)` inside rectangle `(x0, y0, w, h)`.
#[inline]
pub(crate) fn eval_background(
    raw: &RawBackground,
    px: f32,
    py: f32,
    x0: f32,
    y0: f32,
    w: f32,
    h: f32,
) -> [f32; 4] {
    match raw.tag {
        BG_TAG_SOLID => hsla_to_rgba(raw.solid),
        BG_TAG_LINEAR_GRADIENT => {
            let angle_rad = raw.gradient_angle_or_pattern_height.to_radians();
            // CSS gradient angle: 0 deg = bottom-to-top, 90 deg = left-to-right
            let dx = angle_rad.sin();
            let dy = -angle_rad.cos();
            let cx = x0 + w * 0.5;
            let cy = y0 + h * 0.5;
            let half_len = (dx.abs() * w + dy.abs() * h) * 0.5;
            let t_raw = if half_len > 1e-4 {
                ((px - cx) * dx + (py - cy) * dy) / (2.0 * half_len) + 0.5
            } else {
                0.0
            };
            let p0 = raw.colors[0].percentage;
            let p1 = raw.colors[1].percentage;
            let t = if (p1 - p0).abs() > 1e-5 {
                ((t_raw - p0) / (p1 - p0)).clamp(0.0, 1.0)
            } else if t_raw < p0 {
                0.0
            } else {
                1.0
            };
            let c0 = hsla_to_rgba(raw.colors[0].color);
            let c1 = hsla_to_rgba(raw.colors[1].color);
            mix_color(c0, c1, t, raw.color_space)
        }
        BG_TAG_PATTERN_SLASH => {
            let packed = raw.gradient_angle_or_pattern_height as u32;
            let stripe_w = ((packed / 0xFFFF) as f32 / 255.0).max(1.0);
            let interval = ((packed % 0xFFFF) as f32 / 255.0).max(2.0);
            let period = stripe_w + interval;
            let phase = (px + py).rem_euclid(period);
            if phase < stripe_w {
                hsla_to_rgba(raw.solid)
            } else {
                [0.0, 0.0, 0.0, 0.0]
            }
        }
        BG_TAG_CHECKERBOARD => {
            let cell = raw.gradient_angle_or_pattern_height.max(1.0);
            let ix = ((px - x0) / cell).floor() as i32;
            let iy = ((py - y0) / cell).floor() as i32;
            if ((ix + iy) & 1) == 0 {
                hsla_to_rgba(raw.solid)
            } else {
                [0.0, 0.0, 0.0, 0.0]
            }
        }
        _ => hsla_to_rgba(raw.solid),
    }
}

#[inline]
pub(crate) fn u8_from_norm(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
}

/// Porter-Duff straight-alpha source over BGRA8 destination pixel.
#[inline]
pub(crate) fn blend_bgra_over(dst: &mut [u8], src_r: f32, src_g: f32, src_b: f32, alpha: f32) {
    if alpha <= 0.001 {
        return;
    }
    if alpha >= 0.999 {
        dst[0] = u8_from_norm(src_b);
        dst[1] = u8_from_norm(src_g);
        dst[2] = u8_from_norm(src_r);
        dst[3] = 255;
        return;
    }
    let inv = 1.0 - alpha;
    let db = dst[0] as f32 * (1.0 / 255.0);
    let dg = dst[1] as f32 * (1.0 / 255.0);
    let dr = dst[2] as f32 * (1.0 / 255.0);
    let da = dst[3] as f32 * (1.0 / 255.0);

    let out_a = alpha + da * inv;
    dst[0] = u8_from_norm(src_b * alpha + db * inv);
    dst[1] = u8_from_norm(src_g * alpha + dg * inv);
    dst[2] = u8_from_norm(src_r * alpha + dr * inv);
    dst[3] = u8_from_norm(out_a);
}

/// Per-channel RGB LCD subpixel blend over BGRA8 destination pixel.
#[inline]
pub(crate) fn blend_subpixel_bgra(
    dst: &mut [u8],
    src_r: f32,
    src_g: f32,
    src_b: f32,
    src_a: f32,
    mask_b: f32,
    mask_g: f32,
    mask_r: f32,
) {
    let ab = (mask_b * src_a).clamp(0.0, 1.0);
    let ag = (mask_g * src_a).clamp(0.0, 1.0);
    let ar = (mask_r * src_a).clamp(0.0, 1.0);
    if ab <= 0.001 && ag <= 0.001 && ar <= 0.001 {
        return;
    }
    let db = dst[0] as f32 * (1.0 / 255.0);
    let dg = dst[1] as f32 * (1.0 / 255.0);
    let dr = dst[2] as f32 * (1.0 / 255.0);
    dst[0] = u8_from_norm(src_b * ab + db * (1.0 - ab));
    dst[1] = u8_from_norm(src_g * ag + dg * (1.0 - ag));
    dst[2] = u8_from_norm(src_r * ar + dr * (1.0 - ar));
    let max_a = ab.max(ag).max(ar);
    let da = dst[3] as f32 * (1.0 / 255.0);
    dst[3] = u8_from_norm(max_a + da * (1.0 - max_a));
}
