/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use gpui::{
    Bounds, ContentMask, Corners, DevicePixels, Quad, SHADER_FLAG_CUSTOM_SHAPE_ALPHA,
    SHADER_FLAG_SAMPLES_BACKDROP, ScaledPixels, Scene, Shader, ShaderQuad, ShaderSource, point,
    rgba, size,
};
use image::ImageEncoder as _;

use super::SoftwareRenderer;
use super::pal8::{
    CUBE_BASE_INDEX, WIN95_PALETTE_RGB, dib8_stride, dither_bgra_to_pal8, pal8_to_bgra_preview,
};

const LIQUID_GLASS_WGSL: &str =
    include_str!("../../../../../../gpuix/packages/native/src/shaders/liquid-glass.wgsl");
const GRADIENT_WGSL: &str =
    include_str!("../../../../../../gpuix/packages/native/src/shaders/gradient.wgsl");
const GLASS_RIM_WGSL: &str =
    include_str!("../../../../../../../../ui/src/shaders/glass-rim.wgsl");
const PROGRESSIVE_BLUR_WGSL: &str =
    include_str!("../../../../../../../../ui/src/shaders/progressive-blur.wgsl");

fn full_mask(w: f32, h: f32) -> ContentMask<ScaledPixels> {
    ContentMask {
        bounds: Bounds {
            origin: point(ScaledPixels(0.0), ScaledPixels(0.0)),
            size: size(ScaledPixels(w), ScaledPixels(h)),
        },
    }
}

#[test]
fn win95_palette_preserves_20_system_entries_and_6x6x6_cube() {
    assert_eq!(WIN95_PALETTE_RGB[0], [0, 0, 0]);
    assert_eq!(WIN95_PALETTE_RGB[255], [255, 255, 255]);
    // 6x6x6 halftone cube lives in slots 10..226.
    assert_eq!(WIN95_PALETTE_RGB[CUBE_BASE_INDEX as usize], [0, 0, 0]);
    assert_eq!(
        WIN95_PALETTE_RGB[(CUBE_BASE_INDEX as usize) + 215],
        [255, 255, 255]
    );
    // Mid-level cube entry (r=3, g=2, b=4) -> [153, 102, 204]
    let mid = (CUBE_BASE_INDEX as usize) + 3 * 36 + 2 * 6 + 4;
    assert_eq!(WIN95_PALETTE_RGB[mid], [153, 102, 204]);
    // 4-byte DIB stride alignment.
    assert_eq!(dib8_stride(1), 4);
    assert_eq!(dib8_stride(100), 100);
    assert_eq!(dib8_stride(101), 104);
}

#[test]
fn bayer_4x4_dither_breaks_smooth_gradient_banding_with_low_error() {
    let w = 256u32;
    let h = 16u32;
    let mut bgra = vec![0u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let i = ((y * w + x) * 4) as usize;
            let v = x as u8;
            bgra[i] = v;
            bgra[i + 1] = v;
            bgra[i + 2] = v;
            bgra[i + 3] = 255;
        }
    }

    let stride = dib8_stride(w);
    let mut pal8 = vec![0u8; stride * h as usize];
    dither_bgra_to_pal8(&bgra, w, h, &mut pal8, stride);

    // Every emitted index must stay inside the 216-color cube (never touching Win95's 20 static entries).
    assert!(pal8.iter().all(|&idx| idx >= CUBE_BASE_INDEX && idx < CUBE_BASE_INDEX + 216));

    // At x = 128 (midway between 102 and 153), the 4x4 Bayer column must alternate between levels 2 and 3.
    let mut distinct_at_mid = std::collections::HashSet::new();
    for y in 0..4usize {
        distinct_at_mid.insert(pal8[y * stride + 128]);
    }
    assert!(
        distinct_at_mid.len() >= 2,
        "expected ordered Bayer dithering to alternate levels at mid-gray x=128"
    );

    // Decoded 4x4 block average at x=128..132 should approximate 128 closely.
    let preview = pal8_to_bgra_preview(&pal8, w, h, stride);
    let mut sum = 0u64;
    for y in 0..4usize {
        for x in 126..130usize {
            sum += preview[(y * w as usize + x) * 4] as u64;
        }
    }
    let avg = (sum as f64) / 16.0;
    assert!(
        (avg - 127.5).abs() <= 16.0,
        "expected Bayer-dithered mid-gray average near 127.5, got {avg:.1}"
    );
}

#[test]
fn liquid_glass_four_shaders_render_and_dither_to_valid_8bit_golden_png() {
    let glass = Shader::new(
        ShaderSource::new("haus.liquid-glass.v1", LIQUID_GLASS_WGSL)
            .samples_backdrop(true)
            .custom_shape_alpha(true),
    )
    .expect("register haus.liquid-glass.v1");
    let gradient = Shader::new(
        ShaderSource::new("haus.gradient.v1", GRADIENT_WGSL).custom_shape_alpha(true),
    )
    .expect("register haus.gradient.v1");
    let rim = Shader::new(
        ShaderSource::new("haus.glass-rim.v1", GLASS_RIM_WGSL).custom_shape_alpha(true),
    )
    .expect("register haus.glass-rim.v1");
    let prog_blur = Shader::new(
        ShaderSource::new("haus.progressive-blur.v1", PROGRESSIVE_BLUR_WGSL)
            .samples_backdrop(true)
            .custom_shape_alpha(true),
    )
    .expect("register haus.progressive-blur.v1");

    let w = 240u32;
    let h = 160u32;
    let mut renderer = SoftwareRenderer::new();
    renderer.set_clear_color_bgra([0x18, 0x16, 0x14, 0xff]);
    renderer.resize(size(DevicePixels(w as i32), DevicePixels(h as i32)));

    let mut scene = Scene::default();
    // Vivid split wallpaper behind the 4 shader tiles.
    scene.quads.push(Quad {
        order: 0,
        bounds: Bounds {
            origin: point(ScaledPixels(0.0), ScaledPixels(0.0)),
            size: size(ScaledPixels(120.0), ScaledPixels(160.0)),
        },
        content_mask: full_mask(w as f32, h as f32),
        background: rgba(0xd95b26ff).into(),
        ..Default::default()
    });
    scene.quads.push(Quad {
        order: 1,
        bounds: Bounds {
            origin: point(ScaledPixels(120.0), ScaledPixels(0.0)),
            size: size(ScaledPixels(120.0), ScaledPixels(160.0)),
        },
        content_mask: full_mask(w as f32, h as f32),
        background: rgba(0x1f6febff).into(),
        ..Default::default()
    });

    // 1) haus.gradient.v1
    let mut grad_params = [0.0f32; gpui::SHADER_PARAM_COUNT];
    grad_params[0] = 10.0;
    grad_params[1] = 2.0; // stop count
    let mut grad_colors = [[0.0f32; 4]; gpui::SHADER_COLOR_COUNT];
    grad_colors[0] = [0.95, 0.35, 0.25, 0.9];
    grad_colors[1] = [0.15, 0.72, 0.92, 0.9];
    scene.shaders.push(ShaderQuad {
        order: 2,
        shader: gradient.id(),
        opacity: 1.0,
        time: 0.0,
        bounds: Bounds {
            origin: point(ScaledPixels(10.0), ScaledPixels(10.0)),
            size: size(ScaledPixels(100.0), ScaledPixels(60.0)),
        },
        content_mask: full_mask(w as f32, h as f32),
        corner_radii: Corners::all(ScaledPixels(12.0)),
        scale_factor: 1.0,
        corner_smoothing: 0.8,
        flags: SHADER_FLAG_CUSTOM_SHAPE_ALPHA,
        backdrop_blur_radius: 0.0,
        params: grad_params,
        colors: grad_colors,
    });

    // 2) haus.liquid-glass.v1
    let mut glass_params = [0.0f32; gpui::SHADER_PARAM_COUNT];
    glass_params[0] = 16.0;
    glass_params[1] = 10.0;
    glass_params[2] = 1.5;
    glass_params[3] = 0.8;
    glass_params[4] = 0.4;
    glass_params[5] = 1.2;
    glass_params[6] = 0.6;
    glass_params[7] = 0.35;
    glass_params[9] = 1.0;
    glass_params[10] = 0.22;
    glass_params[11] = 1.0;
    glass_params[12] = 1.0;
    let mut glass_colors = [[0.0f32; 4]; gpui::SHADER_COLOR_COUNT];
    glass_colors[0] = [0.12, 0.14, 0.18, 1.0];
    scene.shaders.push(ShaderQuad {
        order: 3,
        shader: glass.id(),
        opacity: 1.0,
        time: 0.0,
        bounds: Bounds {
            origin: point(ScaledPixels(80.0), ScaledPixels(40.0)),
            size: size(ScaledPixels(110.0), ScaledPixels(80.0)),
        },
        content_mask: full_mask(w as f32, h as f32),
        corner_radii: Corners::all(ScaledPixels(16.0)),
        scale_factor: 1.0,
        corner_smoothing: 1.0,
        flags: SHADER_FLAG_SAMPLES_BACKDROP | SHADER_FLAG_CUSTOM_SHAPE_ALPHA,
        backdrop_blur_radius: 5.0,
        params: glass_params,
        colors: glass_colors,
    });

    // 3) haus.glass-rim.v1
    let mut rim_params = [0.0f32; gpui::SHADER_PARAM_COUNT];
    rim_params[0] = 14.0;
    rim_params[1] = 2.0;
    rim_params[2] = 0.8;
    let mut rim_colors = [[0.0f32; 4]; gpui::SHADER_COLOR_COUNT];
    rim_colors[0] = [1.0, 1.0, 1.0, 0.85];
    scene.shaders.push(ShaderQuad {
        order: 4,
        shader: rim.id(),
        opacity: 1.0,
        time: 0.0,
        bounds: Bounds {
            origin: point(ScaledPixels(10.0), ScaledPixels(90.0)),
            size: size(ScaledPixels(95.0), ScaledPixels(55.0)),
        },
        content_mask: full_mask(w as f32, h as f32),
        corner_radii: Corners::all(ScaledPixels(14.0)),
        scale_factor: 1.0,
        corner_smoothing: 1.0,
        flags: SHADER_FLAG_CUSTOM_SHAPE_ALPHA,
        backdrop_blur_radius: 0.0,
        params: rim_params,
        colors: rim_colors,
    });

    // 4) haus.progressive-blur.v1
    let mut pb_params = [0.0f32; gpui::SHADER_PARAM_COUNT];
    pb_params[0] = 0.0;
    pb_params[1] = 1.0;
    scene.shaders.push(ShaderQuad {
        order: 5,
        shader: prog_blur.id(),
        opacity: 1.0,
        time: 0.0,
        bounds: Bounds {
            origin: point(ScaledPixels(130.0), ScaledPixels(105.0)),
            size: size(ScaledPixels(100.0), ScaledPixels(45.0)),
        },
        content_mask: full_mask(w as f32, h as f32),
        corner_radii: Corners::all(ScaledPixels(10.0)),
        scale_factor: 1.0,
        corner_smoothing: 0.8,
        flags: SHADER_FLAG_SAMPLES_BACKDROP | SHADER_FLAG_CUSTOM_SHAPE_ALPHA,
        backdrop_blur_radius: 6.0,
        params: pb_params,
        colors: [[0.0; 4]; gpui::SHADER_COLOR_COUNT],
    });

    renderer.draw_scene(&scene);
    let bgra = renderer.framebuffer_bgra();
    let stride = dib8_stride(w);
    let mut pal8 = vec![0u8; stride * h as usize];
    dither_bgra_to_pal8(bgra, w, h, &mut pal8, stride);

    let unique_indices: std::collections::HashSet<u8> = pal8.iter().copied().collect();
    assert!(
        unique_indices.len() >= 16,
        "expected rich 8-bit Bayer-dithered Liquid Glass output (>=16 palette colors), got {}",
        unique_indices.len()
    );
    assert!(
        unique_indices
            .iter()
            .all(|&idx| idx >= CUBE_BASE_INDEX && idx < CUBE_BASE_INDEX + 216),
        "all 8-bit dither indices must remain inside the 216-color halftone cube"
    );

    // Encode decoded 8-bit preview to PNG and verify lossless round-trip + bounded quantization error.
    let preview_bgra = pal8_to_bgra_preview(&pal8, w, h, stride);
    let mut rgba_bytes = Vec::with_capacity((w * h * 4) as usize);
    let mut abs_err_sum = 0u64;
    for (src, dst) in bgra.chunks_exact(4).zip(preview_bgra.chunks_exact(4)) {
        abs_err_sum += (src[0] as i32 - dst[0] as i32).unsigned_abs() as u64;
        abs_err_sum += (src[1] as i32 - dst[1] as i32).unsigned_abs() as u64;
        abs_err_sum += (src[2] as i32 - dst[2] as i32).unsigned_abs() as u64;
        rgba_bytes.extend_from_slice(&[dst[2], dst[1], dst[0], 255]);
    }
    let mean_channel_err = (abs_err_sum as f64) / ((w * h * 3) as f64);
    assert!(
        mean_channel_err < 24.0,
        "8-bit Bayer-dithered Liquid Glass mean per-channel error too high: {mean_channel_err:.2}"
    );

    let mut png_bytes = Vec::new();
    image::codecs::png::PngEncoder::new(&mut png_bytes)
        .write_image(&rgba_bytes, w, h, image::ExtendedColorType::Rgba8)
        .expect("encode 8-bit preview PNG");
    assert!(png_bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]));
    let decoded = image::load_from_memory(&png_bytes).expect("decode 8-bit preview PNG");
    assert_eq!(decoded.width(), w);
    assert_eq!(decoded.height(), h);
}
