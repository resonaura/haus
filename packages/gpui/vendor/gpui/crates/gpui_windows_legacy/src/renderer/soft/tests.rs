/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::path::PathBuf;

use gpui::{
    AtlasKey, Bounds, ContentMask, Corners, DevicePixels, Edges, FontRun, Hsla, MonochromeSprite,
    Path, PlatformTextSystem, PolychromeSprite, Quad, RenderGlyphParams, ScaledPixels, Scene,
    Shadow, SubpixelSprite, TransformationMatrix, Underline, hsla, linear_color_stop,
    linear_gradient, point, px, rgba, size,
};
use gpui_cosmic_text::{CosmicTextSystem, LegacyFontOptions};

use super::SoftwareRenderer;

fn full_mask(w: f32, h: f32) -> ContentMask<ScaledPixels> {
    ContentMask {
        bounds: Bounds {
            origin: point(ScaledPixels(0.0), ScaledPixels(0.0)),
            size: size(ScaledPixels(w), ScaledPixels(h)),
        },
    }
}

#[test]
fn renders_quad_gradient_shadow_path_underline_and_clipped_bounds() {
    let mut renderer = SoftwareRenderer::new();
    renderer.set_clear_color_bgra([0, 0, 0, 255]);
    renderer.resize(size(DevicePixels(160), DevicePixels(160)));

    let mut scene = Scene::default();
    scene.shadows.push(Shadow {
        order: 0,
        blur_radius: ScaledPixels(8.0),
        bounds: Bounds {
            origin: point(ScaledPixels(20.0), ScaledPixels(20.0)),
            size: size(ScaledPixels(100.0), ScaledPixels(60.0)),
        },
        corner_radii: Corners::all(ScaledPixels(12.0)),
        content_mask: full_mask(160.0, 160.0),
        color: Hsla::from(rgba(0x000000cc)),
        element_bounds: Bounds {
            origin: point(ScaledPixels(20.0), ScaledPixels(20.0)),
            size: size(ScaledPixels(100.0), ScaledPixels(60.0)),
        },
        element_corner_radii: Corners::all(ScaledPixels(12.0)),
        inset: 0,
        element_corner_smoothing: 0.6,
    });

    scene.quads.push(Quad {
        order: 1,
        bounds: Bounds {
            origin: point(ScaledPixels(20.0), ScaledPixels(20.0)),
            size: size(ScaledPixels(100.0), ScaledPixels(60.0)),
        },
        content_mask: full_mask(160.0, 160.0),
        background: linear_gradient(
            90.0,
            linear_color_stop(rgba(0xff2020ff), 0.0),
            linear_color_stop(rgba(0x2020ffff), 1.0),
        ),
        border_color: Hsla::from(rgba(0xffffffff)),
        corner_radii: Corners::all(ScaledPixels(12.0)),
        border_widths: Edges::all(ScaledPixels(2.0)),
        corner_smoothing: 0.6,
        ..Default::default()
    });

    let mut path = Path::new(point(px(20.0), px(100.0)));
    path.color = rgba(0x22cc44ff).into();
    path.line_to(point(px(80.0), px(100.0)));
    path.line_to(point(px(50.0), px(140.0)));
    path.line_to(point(px(20.0), px(100.0)));
    let mut scaled_path = path.scale(1.0);
    scaled_path.order = 2;
    scaled_path.content_mask = full_mask(160.0, 160.0);
    scene.paths.push(scaled_path);

    scene.underlines.push(Underline {
        order: 3,
        pad: 0,
        bounds: Bounds {
            origin: point(ScaledPixels(90.0), ScaledPixels(120.0)),
            size: size(ScaledPixels(50.0), ScaledPixels(4.0)),
        },
        content_mask: full_mask(160.0, 160.0),
        color: Hsla::from(rgba(0xffff00ff)),
        thickness: ScaledPixels(2.0),
        wavy: false.into(),
    });

    renderer.draw_scene(&scene);
    let rgba_buf = renderer.to_rgba_bytes();
    let pixel = |x: usize, y: usize| -> [u8; 4] {
        let i = (y * 160 + x) * 4;
        [rgba_buf[i], rgba_buf[i + 1], rgba_buf[i + 2], rgba_buf[i + 3]]
    };

    let left = pixel(30, 50);
    let right = pixel(110, 50);
    assert!(left[0] > 180 && left[2] < 80, "expected red-heavy left gradient: {left:?}");
    assert!(right[2] > 180 && right[0] < 80, "expected blue-heavy right gradient: {right:?}");

    let tri = pixel(50, 115);
    assert!(tri[1] > 150 && tri[0] < 80, "expected green triangle pixel: {tri:?}");

    let ul = pixel(110, 122);
    assert!(ul[0] > 200 && ul[1] > 200 && ul[2] < 40, "expected yellow underline: {ul:?}");
}

#[test]
fn renders_cosmic_text_glyphs_and_polychrome_sprites_through_software_atlas() {
    let fonts_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("assets")
        .join("fonts");
    let text_system = CosmicTextSystem::new_legacy_windows(&LegacyFontOptions {
        system_font_fallback: "IBM Plex Sans".to_string(),
        extra_font_dirs: vec![fonts_root],
        include_windows_fonts_dir: false,
        locale: "en-US".to_string(),
    });
    let font_id = text_system
        .font_id(&gpui::font("IBM Plex Sans"))
        .expect("bundled IBM Plex Sans font");
    let line = text_system.layout_line(
        "Haus XP",
        px(24.0),
        &[FontRun {
            len: "Haus XP".len(),
            font_id,
        }],
    );
    assert!(!line.runs.is_empty());

    let mut renderer = SoftwareRenderer::new();
    renderer.set_clear_color_bgra([0, 0, 0, 255]);
    renderer.resize(size(DevicePixels(200), DevicePixels(80)));
    let atlas = renderer.sprite_atlas();

    let mut scene = Scene::default();
    let mut order = 0u32;
    for run in &line.runs {
        for glyph in &run.glyphs {
            let params = RenderGlyphParams {
                font_id: run.font_id,
                glyph_id: glyph.id,
                font_size: px(24.0),
                subpixel_variant: point(0, 0),
                scale_factor: 1.0,
                is_emoji: glyph.is_emoji,
                subpixel_rendering: false,
                dilation: 0,
            };
            let Ok(bounds) = text_system.glyph_raster_bounds(&params) else {
                continue;
            };
            if bounds.size.width.0 <= 0 || bounds.size.height.0 <= 0 {
                continue;
            }
            let key = AtlasKey::Glyph(params.clone());
            let tile = atlas
                .get_or_insert_with(&key, &mut || {
                    let (sz, bytes) = text_system.rasterize_glyph(&params, bounds)?;
                    Ok(Some((sz, std::borrow::Cow::Owned(bytes))))
                })
                .expect("atlas insert")
                .expect("tile");
            scene.monochrome_sprites.push(MonochromeSprite {
                order,
                pad: 0,
                bounds: Bounds {
                    origin: point(
                        ScaledPixels(10.0 + glyph.position.x.as_f32() + bounds.origin.x.0 as f32),
                        ScaledPixels(40.0 + glyph.position.y.as_f32() + bounds.origin.y.0 as f32),
                    ),
                    size: size(
                        ScaledPixels(bounds.size.width.0 as f32),
                        ScaledPixels(bounds.size.height.0 as f32),
                    ),
                },
                content_mask: full_mask(200.0, 80.0),
                color: hsla(0.0, 0.0, 1.0, 1.0),
                tile,
                transformation: TransformationMatrix::unit(),
            });
            order += 1;
        }
    }

    let poly_key = AtlasKey::Image(gpui::RenderImageParams {
        image_id: gpui::ImageId(42),
        frame_index: 0,
    });
    let poly_pixels = vec![0x00u8, 0xff, 0x80, 0xff].repeat(16 * 16);
    let poly_tile = atlas
        .get_or_insert_with(&poly_key, &mut || {
            Ok(Some((
                size(DevicePixels(16), DevicePixels(16)),
                std::borrow::Cow::Owned(poly_pixels.clone()),
            )))
        })
        .expect("poly insert")
        .expect("poly tile");
    scene.polychrome_sprites.push(PolychromeSprite {
        order,
        nearest_neighbor: true.into(),
        grayscale: false.into(),
        opacity: 1.0,
        bounds: Bounds {
            origin: point(ScaledPixels(160.0), ScaledPixels(10.0)),
            size: size(ScaledPixels(16.0), ScaledPixels(16.0)),
        },
        content_mask: full_mask(200.0, 80.0),
        corner_radii: Corners::all(ScaledPixels(0.0)),
        tile: poly_tile,
    });

    let sub_key = AtlasKey::Glyph(RenderGlyphParams {
        font_id,
        glyph_id: gpui::GlyphId(9999),
        font_size: px(16.0),
        subpixel_variant: point(0, 0),
        scale_factor: 1.0,
        is_emoji: false,
        subpixel_rendering: true,
        dilation: 0,
    });
    let sub_pixels = vec![0xffu8, 0x80, 0x40, 0xff].repeat(4 * 4);
    let sub_tile = atlas
        .get_or_insert_with(&sub_key, &mut || {
            Ok(Some((
                size(DevicePixels(4), DevicePixels(4)),
                std::borrow::Cow::Owned(sub_pixels.clone()),
            )))
        })
        .expect("sub insert")
        .expect("sub tile");
    scene.subpixel_sprites.push(SubpixelSprite {
        order: order + 1,
        pad: 0,
        bounds: Bounds {
            origin: point(ScaledPixels(180.0), ScaledPixels(10.0)),
            size: size(ScaledPixels(4.0), ScaledPixels(4.0)),
        },
        content_mask: full_mask(200.0, 80.0),
        color: hsla(0.0, 0.0, 1.0, 1.0),
        tile: sub_tile,
        transformation: TransformationMatrix::unit(),
    });

    renderer.draw_scene(&scene);
    let rgba_buf = renderer.to_rgba_bytes();

    let mut lit_text_pixels = 0usize;
    for y in 15..55 {
        for x in 10..150 {
            let i = (y * 200 + x) * 4;
            if rgba_buf[i] > 64 && rgba_buf[i + 1] > 64 && rgba_buf[i + 2] > 64 {
                lit_text_pixels += 1;
            }
        }
    }
    assert!(
        lit_text_pixels > 80,
        "expected CosmicTextSystem glyphs to rasterize visibly, got {lit_text_pixels} lit pixels"
    );

    let pi = (15 * 200 + 165) * 4;
    assert_eq!(&rgba_buf[pi..pi + 4], &[0x80, 0xff, 0x00, 0xff]);
}
