/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Canonical Haus shader classification, `BackdropBlurCache` keying, and
//! per-instance uniform helpers shared across `gpui_soft` and `gpui_d3d9`.

use gpui::{Bounds, ScaledPixels, ShaderId, ShaderQuad};

/// Canonical Haus custom shaders dispatched natively on legacy Windows backends.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum HausShaderKind {
    /// `haus.liquid-glass.v1`: superellipse SDF, Snell bevel refraction, chromatic dispersion, rim.
    LiquidGlass,
    /// `haus.gradient.v1`: 4-stop linear/radial/conic with optional Oklab mixing.
    Gradient,
    /// `haus.glass-rim.v1`: analytical continuous-corner specular + diffuse rim + 7 light motions.
    GlassRim,
    /// `haus.progressive-blur.v1`: 3-tier smoothstep blurred backdrop ramp.
    ProgressiveBlur,
    /// Any future unrecognized WGSL shader: renders safe tint/border fallback + warning.
    Unknown,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct ClassifiedShader {
    pub(crate) kind: HausShaderKind,
    pub(crate) samples_backdrop: bool,
    pub(crate) custom_shape_alpha: bool,
}

/// Resolves a GPUI `ShaderId` to its canonical Haus shader kind and behavior flags.
pub(crate) fn classify_shader(shader_id: ShaderId, instance_flags: u32) -> ClassifiedShader {
    let flag_backdrop = (instance_flags & gpui::SHADER_FLAG_SAMPLES_BACKDROP) != 0;
    let flag_custom_alpha = (instance_flags & gpui::SHADER_FLAG_CUSTOM_SHAPE_ALPHA) != 0;

    if let Some(program) = gpui::shader_program(shader_id) {
        let kind = match program.label.as_ref() {
            "haus.liquid-glass.v1" => HausShaderKind::LiquidGlass,
            "haus.gradient.v1" => HausShaderKind::Gradient,
            "haus.glass-rim.v1" => HausShaderKind::GlassRim,
            "haus.progressive-blur.v1" => HausShaderKind::ProgressiveBlur,
            _ => HausShaderKind::Unknown,
        };
        ClassifiedShader {
            kind,
            samples_backdrop: flag_backdrop || program.samples_backdrop,
            custom_shape_alpha: flag_custom_alpha || program.custom_shape_alpha,
        }
    } else {
        ClassifiedShader {
            kind: HausShaderKind::Unknown,
            samples_backdrop: flag_backdrop,
            custom_shape_alpha: flag_custom_alpha,
        }
    }
}

/// Content-addressed backdrop cache key mirroring `gpui_wgpu`'s `BackdropCacheKey`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct BackdropCacheKey {
    pub(crate) frame_size: (u32, u32),
    pub(crate) atlas_reset_epoch: u64,
    pub(crate) is_shader_zero_blur: bool,
    pub(crate) sigma_bits: u32,
    pub(crate) clip_bits: Option<[u32; 4]>,
    pub(crate) source_clip_bits: Option<[u32; 4]>,
    pub(crate) underneath_digest: u64,
}

#[inline]
pub(crate) fn canonical_f32_bits(value: f32) -> u32 {
    if value == 0.0 { 0.0f32.to_bits() } else { value.to_bits() }
}

#[inline]
pub(crate) fn bounds_to_bits(bounds: Bounds<ScaledPixels>) -> [u32; 4] {
    [
        canonical_f32_bits(bounds.origin.x.0),
        canonical_f32_bits(bounds.origin.y.0),
        canonical_f32_bits(bounds.size.width.0),
        canonical_f32_bits(bounds.size.height.0),
    ]
}

/// Evaluates `haus.glass-rim.v1` time-dependent keyframe motion once per instance.
///
/// Since `time`, `motion_id`, and `reduced_motion` are uniform across all pixels of a
/// `ShaderQuad`, evaluating this once per draw call preserves exact `glass-rim.wgsl`
/// motion optics while keeping `ps_2_0` within its 64-ALU hardware instruction budget.
#[derive(Clone, Copy, Debug)]
pub(crate) struct GlassRimMotion {
    pub(crate) fx_op: f32,
    pub(crate) hue_deg: f32,
    pub(crate) sat: f32,
    pub(crate) bright: f32,
}

impl Default for GlassRimMotion {
    fn default() -> Self {
        Self {
            fx_op: 1.0,
            hue_deg: 0.0,
            sat: 1.0,
            bright: 1.0,
        }
    }
}

#[inline]
fn fract_f32(x: f32) -> f32 {
    x - x.floor()
}

#[inline]
fn smoothstep01(x: f32) -> f32 {
    let t = x.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn kf2(a: f32, b: f32, t: f32, ta: f32, tb: f32) -> f32 {
    let u = smoothstep01((t - ta) / (tb - ta).max(1e-4));
    a + (b - a) * u
}

pub(crate) fn eval_glass_rim_motion(quad: &ShaderQuad) -> GlassRimMotion {
    let mode = quad.params[5].round() as i32;
    let motion_id = quad.params[6].round() as i32;
    let reduced_motion = quad.params[9] > 0.5;
    if mode != 2 || reduced_motion || motion_id <= 0 {
        return GlassRimMotion::default();
    }
    let time = quad.time;
    match motion_id {
        // 1: flicker
        1 => {
            let t = fract_f32(time / 8.4);
            let (op, hue, sat, br) = if t < 0.34 {
                (
                    kf2(0.72, 0.9, t, 0.0, 0.34),
                    kf2(-4.0, 6.0, t, 0.0, 0.34),
                    kf2(1.0, 1.1, t, 0.0, 0.34),
                    kf2(0.97, 1.07, t, 0.0, 0.34),
                )
            } else if t < 0.62 {
                (
                    kf2(0.9, 0.78, t, 0.34, 0.62),
                    kf2(6.0, -2.0, t, 0.34, 0.62),
                    kf2(1.1, 1.02, t, 0.34, 0.62),
                    kf2(1.07, 1.0, t, 0.34, 0.62),
                )
            } else if t < 0.82 {
                (
                    kf2(0.78, 0.92, t, 0.62, 0.82),
                    kf2(-2.0, 8.0, t, 0.62, 0.82),
                    kf2(1.02, 1.12, t, 0.62, 0.82),
                    kf2(1.0, 1.09, t, 0.62, 0.82),
                )
            } else {
                (
                    kf2(0.92, 0.72, t, 0.82, 1.0),
                    kf2(8.0, -4.0, t, 0.82, 1.0),
                    kf2(1.12, 1.0, t, 0.82, 1.0),
                    kf2(1.09, 0.97, t, 0.82, 1.0),
                )
            };
            GlassRimMotion {
                fx_op: op / 0.82,
                hue_deg: hue,
                sat,
                bright: br,
            }
        }
        // 2: pulse
        2 => {
            let s = 0.5 - 0.5 * (time * std::f32::consts::TAU / 7.2).cos();
            GlassRimMotion {
                fx_op: (0.62 + (0.9 - 0.62) * s) / 0.82,
                hue_deg: 0.0,
                sat: 1.0,
                bright: 0.95 + (1.08 - 0.95) * s,
            }
        }
        // 3: rainbow
        3 => GlassRimMotion {
            fx_op: 1.0,
            hue_deg: fract_f32(time / 16.0) * 360.0,
            sat: 1.0,
            bright: 1.0,
        },
        // 4: aurora
        4 => {
            let ph = fract_f32(time / 26.0);
            let t = if ph <= 0.5 { ph * 2.0 } else { (1.0 - ph) * 2.0 };
            let (op, hue, sat, br) = if t < 0.5 {
                (
                    kf2(0.74, 0.9, t, 0.0, 0.5),
                    kf2(-12.0, 14.0, t, 0.0, 0.5),
                    kf2(1.04, 1.14, t, 0.0, 0.5),
                    kf2(1.0, 1.06, t, 0.0, 0.5),
                )
            } else {
                (
                    kf2(0.9, 0.8, t, 0.5, 1.0),
                    kf2(14.0, 22.0, t, 0.5, 1.0),
                    kf2(1.14, 1.08, t, 0.5, 1.0),
                    kf2(1.06, 1.0, t, 0.5, 1.0),
                )
            };
            GlassRimMotion {
                fx_op: op / 0.82,
                hue_deg: hue,
                sat,
                bright: br,
            }
        }
        // 5: wave
        5 => {
            let ph = fract_f32(time / 19.0);
            let t = if ph <= 0.5 { ph * 2.0 } else { (1.0 - ph) * 2.0 };
            let (op, hue, br) = if t < 0.5 {
                (
                    kf2(0.7, 0.88, t, 0.0, 0.5),
                    kf2(-8.0, 10.0, t, 0.0, 0.5),
                    kf2(0.96, 1.07, t, 0.0, 0.5),
                )
            } else {
                (
                    kf2(0.88, 0.76, t, 0.5, 1.0),
                    kf2(10.0, -4.0, t, 0.5, 1.0),
                    kf2(1.07, 1.0, t, 0.5, 1.0),
                )
            };
            GlassRimMotion {
                fx_op: op / 0.82,
                hue_deg: hue,
                sat: 1.0,
                bright: br,
            }
        }
        // 6: sparkle
        6 => {
            let t = fract_f32(time / 6.8);
            let (op, br) = if t < 0.36 {
                (kf2(0.76, 1.0, t, 0.0, 0.36), kf2(0.97, 1.1, t, 0.0, 0.36))
            } else if t < 0.66 {
                (kf2(1.0, 0.84, t, 0.36, 0.66), kf2(1.1, 1.01, t, 0.36, 0.66))
            } else if t < 0.86 {
                (kf2(0.84, 0.98, t, 0.66, 0.86), kf2(1.01, 1.08, t, 0.66, 0.86))
            } else {
                (kf2(0.98, 0.76, t, 0.86, 1.0), kf2(1.08, 0.97, t, 0.86, 1.0))
            };
            GlassRimMotion {
                fx_op: op / 0.82,
                hue_deg: 0.0,
                sat: 1.0,
                bright: br,
            }
        }
        // 7: beat
        7 => {
            let t = fract_f32(time / 3.8);
            let (op, sat, br) = if t < 0.25 {
                (
                    kf2(0.66, 0.92, t, 0.0, 0.25),
                    kf2(1.0, 1.1, t, 0.0, 0.25),
                    kf2(0.96, 1.12, t, 0.0, 0.25),
                )
            } else if t < 0.5 {
                (
                    kf2(0.92, 0.74, t, 0.25, 0.5),
                    kf2(1.1, 1.0, t, 0.25, 0.5),
                    kf2(1.12, 0.99, t, 0.25, 0.5),
                )
            } else if t < 0.75 {
                (
                    kf2(0.74, 0.9, t, 0.5, 0.75),
                    kf2(1.0, 1.08, t, 0.5, 0.75),
                    kf2(0.99, 1.1, t, 0.5, 0.75),
                )
            } else {
                (
                    kf2(0.9, 0.66, t, 0.75, 1.0),
                    kf2(1.08, 1.0, t, 0.75, 1.0),
                    kf2(1.1, 0.96, t, 0.75, 1.0),
                )
            };
            GlassRimMotion {
                fx_op: op / 0.82,
                hue_deg: 0.0,
                sat,
                bright: br,
            }
        }
        _ => GlassRimMotion::default(),
    }
}
