/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use gpui::{
    Backdrop, Bounds, ContentMask, Corners, DevicePixels, Filter, Hsla, LayerEffect, Quad,
    SHADER_FLAG_CUSTOM_SHAPE_ALPHA, SHADER_FLAG_SAMPLES_BACKDROP, ScaledPixels, Scene, Shader,
    ShaderQuad, ShaderSource, point, rgba, size,
};

use super::SoftwareRenderer;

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

fn pixel_at(rgba_buf: &[u8], w: usize, x: usize, y: usize) -> [u8; 4] {
    let i = (y * w + x) * 4;
    [rgba_buf[i], rgba_buf[i + 1], rgba_buf[i + 2], rgba_buf[i + 3]]
}

#[test]
fn liquid_glass_refracts_disperses_rims_and_hits_backdrop_cache() {
    let glass = Shader::new(
        ShaderSource::new("haus.liquid-glass.v1", LIQUID_GLASS_WGSL)
            .samples_backdrop(true)
            .custom_shape_alpha(true),
    )
    .expect("register haus.liquid-glass.v1");

    let mut renderer = SoftwareRenderer::new();
    renderer.set_clear_color_bgra([0x10, 0x10, 0x10, 0xff]);
    renderer.resize(size(DevicePixels(200), DevicePixels(140)));

    let make_scene = |left_color: u32| -> Scene {
        let mut scene = Scene::default();
        // High-contrast vertical split backdrop: vivid red left half, vivid blue right half.
        scene.quads.push(Quad {
            order: 0,
            bounds: Bounds {
                origin: point(ScaledPixels(0.0), ScaledPixels(0.0)),
                size: size(ScaledPixels(100.0), ScaledPixels(140.0)),
            },
            content_mask: full_mask(200.0, 140.0),
            background: rgba(left_color).into(),
            ..Default::default()
        });
        scene.quads.push(Quad {
            order: 1,
            bounds: Bounds {
                origin: point(ScaledPixels(100.0), ScaledPixels(0.0)),
                size: size(ScaledPixels(100.0), ScaledPixels(140.0)),
            },
            content_mask: full_mask(200.0, 140.0),
            background: rgba(0x1050f0ff).into(),
            ..Default::default()
        });
        // Bright stripe right next to the left bevel edge to verify Snell refraction & dispersion.
        scene.quads.push(Quad {
            order: 2,
            bounds: Bounds {
                origin: point(ScaledPixels(38.0), ScaledPixels(20.0)),
                size: size(ScaledPixels(4.0), ScaledPixels(100.0)),
            },
            content_mask: full_mask(200.0, 140.0),
            background: rgba(0xffffffff).into(),
            ..Default::default()
        });

        let mut params = [0.0f32; gpui::SHADER_PARAM_COUNT];
        params[0] = 22.0; // corner_radius
        params[1] = 14.0; // bevel_width
        params[2] = 1.5; // ior
        params[3] = 0.9; // refraction_dial
        params[4] = 0.8; // strong dispersion for clear RGB split verification
        params[5] = 1.25; // saturation
        params[6] = 0.65; // specular_dial
        params[7] = 0.35; // edge_highlight
        params[8] = 0.0; // darkened_edge
        params[9] = 1.0; // native_rim
        params[10] = 0.20; // tint_opacity
        params[11] = 1.0; // is_dark
        params[12] = 1.0; // magnification

        let mut colors = [[0.0f32; 4]; gpui::SHADER_COLOR_COUNT];
        colors[0] = [0.1, 0.12, 0.16, 1.0];

        scene.shaders.push(ShaderQuad {
            order: 3,
            shader: glass.id(),
            opacity: 1.0,
            time: 0.0,
            bounds: Bounds {
                origin: point(ScaledPixels(30.0), ScaledPixels(20.0)),
                size: size(ScaledPixels(140.0), ScaledPixels(100.0)),
            },
            content_mask: full_mask(200.0, 140.0),
            corner_radii: Corners::all(ScaledPixels(22.0)),
            scale_factor: 1.0,
            corner_smoothing: 1.0,
            flags: SHADER_FLAG_SAMPLES_BACKDROP | SHADER_FLAG_CUSTOM_SHAPE_ALPHA,
            backdrop_blur_radius: 6.0,
            params,
            colors,
        });
        scene
    };

    let scene1 = make_scene(0xf02020ff);
    renderer.draw_scene(&scene1);
    assert_eq!(renderer.backdrop_cache_misses(), 1);
    assert_eq!(renderer.backdrop_cache_hits(), 0);

    let frame1 = renderer.to_rgba_bytes();
    // Outer corner of the glass bounding box (31, 21) must stay unblended vivid red (superellipse clip).
    let outside_corner = pixel_at(&frame1, 200, 31, 21);
    assert!(
        outside_corner[0] > 210 && outside_corner[2] < 60,
        "superellipse should clip corner cleanly, got {outside_corner:?}"
    );
    // Center seam (100, 70) blends blurred red+blue + dark tint -> purple/mid value.
    let center = pixel_at(&frame1, 200, 100, 70);
    assert!(
        center[0] > 40 && center[2] > 40,
        "expected blurred red/blue interior at center seam, got {center:?}"
    );
    // Top rim edge (100, 21) should be lifted brighter than interior (100, 36) by native_rim!
    let top_rim = pixel_at(&frame1, 200, 100, 21);
    let below_rim = pixel_at(&frame1, 200, 100, 36);
    let top_luma = top_rim[0] as i32 + top_rim[1] as i32 + top_rim[2] as i32;
    let below_luma = below_rim[0] as i32 + below_rim[1] as i32 + below_rim[2] as i32;
    assert!(
        top_luma > below_luma + 30,
        "expected native Liquid Glass top rim highlight: top={top_rim:?} vs below={below_rim:?}"
    );

    // Frame 2 with identical scene -> MUST hit BackdropBlurCache!
    renderer.draw_scene(&scene1);
    assert_eq!(
        renderer.backdrop_cache_hits(),
        1,
        "unchanged backdrop must hit SoftBackdropCache"
    );
    assert_eq!(renderer.backdrop_cache_misses(), 1);

    // Frame 3 with changed underneath quad -> MUST miss cache and re-blur green!
    let scene2 = make_scene(0x20e030ff);
    renderer.draw_scene(&scene2);
    assert_eq!(
        renderer.backdrop_cache_misses(),
        2,
        "changed underneath quad must invalidate SoftBackdropCache"
    );
    let frame3 = renderer.to_rgba_bytes();
    let left_interior = pixel_at(&frame3, 200, 65, 70);
    assert!(
        left_interior[1] > left_interior[0] + 40,
        "expected green-tinted interior after backdrop change, got {left_interior:?}"
    );
}

#[test]
fn gradient_glass_rim_progressive_blur_and_layers_render_accurately() {
    let gradient = Shader::new(
        ShaderSource::new("haus.gradient.v1", GRADIENT_WGSL).custom_shape_alpha(true),
    )
    .expect("register haus.gradient.v1");
    let glass_rim = Shader::new(
        ShaderSource::new("haus.glass-rim.v1", GLASS_RIM_WGSL).custom_shape_alpha(true),
    )
    .expect("register haus.glass-rim.v1");
    let prog_blur = Shader::new(
        ShaderSource::new("haus.progressive-blur.v1", PROGRESSIVE_BLUR_WGSL).samples_backdrop(true),
    )
    .expect("register haus.progressive-blur.v1");

    let mut renderer = SoftwareRenderer::new();
    renderer.set_clear_color_bgra([0x08, 0x08, 0x08, 0xff]);
    renderer.resize(size(DevicePixels(240), DevicePixels(120)));

    let build_scene = |time: f32| -> Scene {
        let mut scene = Scene::default();

        // 1. Oklab 3-stop horizontal gradient in left third (x: 0..80)
        let mut g_params = [0.0f32; gpui::SHADER_PARAM_COUNT];
        g_params[0] = 0.0;
        g_params[1] = 0.5;
        g_params[2] = 1.0;
        g_params[4] = 0.0; // linear
        g_params[5] = 90.0f32.to_radians();
        g_params[6] = 3.0; // 3 stops
        g_params[7] = 1.0; // use_oklab
        let mut g_colors = [[0.0f32; 4]; gpui::SHADER_COLOR_COUNT];
        g_colors[0] = [1.0, 0.1, 0.1, 1.0];
        g_colors[1] = [0.1, 0.9, 0.2, 1.0];
        g_colors[2] = [0.1, 0.2, 1.0, 1.0];
        scene.shaders.push(ShaderQuad {
            order: 0,
            shader: gradient.id(),
            opacity: 1.0,
            time: 0.0,
            bounds: Bounds {
                origin: point(ScaledPixels(0.0), ScaledPixels(0.0)),
                size: size(ScaledPixels(80.0), ScaledPixels(120.0)),
            },
            content_mask: full_mask(240.0, 120.0),
            corner_radii: Corners::all(ScaledPixels(0.0)),
            scale_factor: 1.0,
            corner_smoothing: 0.0,
            flags: SHADER_FLAG_CUSTOM_SHAPE_ALPHA,
            backdrop_blur_radius: 0.0,
            params: g_params,
            colors: g_colors,
        });

        // 2. Animated 3-color GlassRim (motion_id = 3 rainbow) in middle third (x: 85..155)
        let mut r_params = [0.0f32; gpui::SHADER_PARAM_COUNT];
        r_params[0] = 18.0; // radius
        r_params[1] = 1.0; // is_dark
        r_params[2] = 1.0; // strength
        r_params[3] = 0.95; // opacity
        r_params[4] = 0.12; // ref_plate
        r_params[5] = 2.0; // mode = 2 (3-color effect)
        r_params[6] = 3.0; // motion_id = 3 (rainbow)
        r_params[7] = 0.0; // card
        r_params[8] = 0.0; // not circular
        r_params[9] = 0.0; // not reduced motion
        r_params[10] = 1.0; // continuous
        let mut r_colors = [[0.0f32; 4]; gpui::SHADER_COLOR_COUNT];
        r_colors[0] = [1.0, 0.2, 0.1, 1.0];
        r_colors[1] = [0.1, 0.85, 0.3, 1.0];
        r_colors[2] = [0.2, 0.4, 1.0, 1.0];
        scene.shaders.push(ShaderQuad {
            order: 1,
            shader: glass_rim.id(),
            opacity: 1.0,
            time,
            bounds: Bounds {
                origin: point(ScaledPixels(85.0), ScaledPixels(10.0)),
                size: size(ScaledPixels(70.0), ScaledPixels(100.0)),
            },
            content_mask: full_mask(240.0, 120.0),
            corner_radii: Corners::all(ScaledPixels(18.0)),
            scale_factor: 1.0,
            corner_smoothing: 1.0,
            flags: SHADER_FLAG_CUSTOM_SHAPE_ALPHA,
            backdrop_blur_radius: 0.0,
            params: r_params,
            colors: r_colors,
        });

        // 3. Sharp checkerboard under right third (x: 160..240), then progressive blur on bottom half
        scene.quads.push(Quad {
            order: 2,
            bounds: Bounds {
                origin: point(ScaledPixels(160.0), ScaledPixels(0.0)),
                size: size(ScaledPixels(40.0), ScaledPixels(120.0)),
            },
            content_mask: full_mask(240.0, 120.0),
            background: rgba(0xffffffff).into(),
            ..Default::default()
        });
        scene.quads.push(Quad {
            order: 3,
            bounds: Bounds {
                origin: point(ScaledPixels(200.0), ScaledPixels(0.0)),
                size: size(ScaledPixels(40.0), ScaledPixels(120.0)),
            },
            content_mask: full_mask(240.0, 120.0),
            background: rgba(0x000000ff).into(),
            ..Default::default()
        });

        let mut p_params = [0.0f32; gpui::SHADER_PARAM_COUNT];
        p_params[0] = 0.4; // start
        p_params[1] = 0.0; // bottom edge
        p_params[2] = 0.9; // plateau
        scene.shaders.push(ShaderQuad {
            order: 4,
            shader: prog_blur.id(),
            opacity: 1.0,
            time: 0.0,
            bounds: Bounds {
                origin: point(ScaledPixels(160.0), ScaledPixels(0.0)),
                size: size(ScaledPixels(80.0), ScaledPixels(120.0)),
            },
            content_mask: full_mask(240.0, 120.0),
            corner_radii: Corners::all(ScaledPixels(0.0)),
            scale_factor: 1.0,
            corner_smoothing: 0.0,
            flags: SHADER_FLAG_SAMPLES_BACKDROP,
            backdrop_blur_radius: 10.0,
            params: p_params,
            colors: [[0.0; 4]; gpui::SHADER_COLOR_COUNT],
        });

        scene
    };

    renderer.draw_scene(&build_scene(0.0));
    let f0 = renderer.to_rgba_bytes();

    // Verify 3-stop Oklab gradient: red (x=1) -> green (x=40) -> blue (x=78)
    let g_left = pixel_at(&f0, 240, 1, 60);
    let g_mid = pixel_at(&f0, 240, 40, 60);
    let g_right = pixel_at(&f0, 240, 78, 60);
    assert!(g_left[0] > 220 && g_left[1] < 60 && g_left[2] < 60, "g_left={g_left:?}");
    assert!(g_mid[1] > 180 && g_mid[0] < 90, "g_mid={g_mid:?}");
    assert!(g_right[2] > 220 && g_right[0] < 60, "g_right={g_right:?}");

    // Verify GlassRim lights up top rim edge (120, 10) well above dark [8,8,8] background while keeping center (120, 60) dark.
    let rim_top_t0 = pixel_at(&f0, 240, 120, 10);
    let rim_center = pixel_at(&f0, 240, 120, 60);
    let rim_sum = rim_top_t0[0] as u32 + rim_top_t0[1] as u32 + rim_top_t0[2] as u32;
    let center_sum = rim_center[0] as u32 + rim_center[1] as u32 + rim_center[2] as u32;
    assert!(
        rim_sum > center_sum + 90,
        "expected visible GlassRim edge at t=0: edge={rim_top_t0:?} vs center={rim_center:?}"
    );
    assert!(
        rim_center[0] < 20 && rim_center[1] < 20 && rim_center[2] < 20,
        "GlassRim interior should remain transparent: {rim_center:?}"
    );

    // Advance time -> rainbow motion_id=3 must rotate rim hue visibly!
    renderer.draw_scene(&build_scene(5.33));
    let f1 = renderer.to_rgba_bytes();
    let rim_top_t1 = pixel_at(&f1, 240, 120, 10);
    assert_ne!(
        rim_top_t0, rim_top_t1,
        "animated GlassRim rainbow must change color across time"
    );

    // Progressive blur: top of seam (x=201, y=10) stays black; bottom of seam (x=201, y=110) blurs gray!
    let top_seam = pixel_at(&f0, 240, 201, 10);
    let bot_seam = pixel_at(&f0, 240, 201, 110);
    assert!(top_seam[0] < 10, "top above ramp should remain sharp black: {top_seam:?}");
    assert!(
        bot_seam[0] > 60 && bot_seam[0] < 200,
        "bottom in progressive blur plateau should blur seam gray: {bot_seam:?}"
    );
}

#[test]
fn backdrop_primitive_and_layer_effect_corner_clip_work() {
    let mut renderer = SoftwareRenderer::new();
    renderer.set_clear_color_bgra([0x00, 0x00, 0x00, 0xff]);
    renderer.resize(size(DevicePixels(120), DevicePixels(80)));

    let mut scene = Scene::default();
    scene.quads.push(Quad {
        order: 0,
        bounds: Bounds {
            origin: point(ScaledPixels(0.0), ScaledPixels(0.0)),
            size: size(ScaledPixels(60.0), ScaledPixels(80.0)),
        },
        content_mask: full_mask(120.0, 80.0),
        background: rgba(0xffffffff).into(),
        ..Default::default()
    });
    scene.backdrops.push(Backdrop {
        order: 1,
        corner_smoothing: 0.5,
        blur: 8.0,
        opacity: 1.0,
        bounds: Bounds {
            origin: point(ScaledPixels(30.0), ScaledPixels(10.0)),
            size: size(ScaledPixels(60.0), ScaledPixels(60.0)),
        },
        content_mask: full_mask(120.0, 80.0),
        corner_radii: Corners::all(ScaledPixels(12.0)),
    });

    // LayerEffect with rounded corner clip containing an unrounded bright cyan quad
    let layer_bounds = Bounds {
        origin: point(ScaledPixels(10.0), ScaledPixels(10.0)),
        size: size(ScaledPixels(40.0), ScaledPixels(40.0)),
    };
    scene.effects.push(LayerEffect {
        start: 2,
        end: 4,
        source_bounds: layer_bounds,
        clip_bounds: layer_bounds,
        transform_origin: point(ScaledPixels(30.0), ScaledPixels(30.0)),
        destination_bounds: layer_bounds,
        content_mask: full_mask(120.0, 80.0).bounds,
        filter: Filter {
            clip_radii: Corners::all(ScaledPixels(16.0)),
            clip_smoothing: 0.8,
            ..Default::default()
        },
        parent: None,
    });
    scene.quads.push(Quad {
        order: 3,
        bounds: layer_bounds,
        content_mask: full_mask(120.0, 80.0),
        background: Hsla::from(rgba(0x00e0ffff)).into(),
        ..Default::default()
    });

    renderer.draw_scene(&scene);
    let buf = renderer.to_rgba_bytes();

    // Backdrop blurred white into black across x=60 seam -> (62, 40) is mid-gray.
    let blurred_seam = pixel_at(&buf, 120, 62, 40);
    assert!(
        blurred_seam[0] > 40 && blurred_seam[0] < 210,
        "expected blurred backdrop seam, got {blurred_seam:?}"
    );
    // LayerEffect corner (11, 11) clipped off -> stays white from quad 0; center (30, 30) is cyan!
    let clipped_corner = pixel_at(&buf, 120, 11, 11);
    let inside_layer = pixel_at(&buf, 120, 30, 30);
    assert!(clipped_corner[0] > 230, "layer corner should be clipped: {clipped_corner:?}");
    assert!(
        inside_layer[0] < 30 && inside_layer[1] > 200 && inside_layer[2] > 230,
        "layer interior should be cyan: {inside_layer:?}"
    );
}
