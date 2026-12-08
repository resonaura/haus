/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Canvas 2D drawing operations & paint helpers for [`super::canvas_shim`].

use serde::Deserialize;
use tiny_skia::{
    Color, FillRule, GradientStop, LineCap, LineJoin, LinearGradient, Paint, PathBuilder, Pixmap,
    PixmapPaint, Point, PremultipliedColorU8, RadialGradient, Rect, Shader, SpreadMode, Stroke,
    Transform,
};

#[derive(Clone)]
pub(crate) struct DrawState {
    pub transform: Transform,
    pub fill_color: Color,
    pub stroke_color: Color,
    pub fill_gradient: Option<GradientSpec>,
    pub stroke_gradient: Option<GradientSpec>,
    pub global_alpha: f32,
    pub line_width: f32,
    pub line_cap: LineCap,
    pub line_join: LineJoin,
    pub shadow_color: Color,
    pub shadow_offset_x: f32,
    pub shadow_offset_y: f32,
    pub shadow_blur: f32,
}

impl Default for DrawState {
    fn default() -> Self {
        Self {
            transform: Transform::identity(),
            fill_color: Color::BLACK,
            stroke_color: Color::BLACK,
            fill_gradient: None,
            stroke_gradient: None,
            global_alpha: 1.0,
            line_width: 1.0,
            line_cap: LineCap::Butt,
            line_join: LineJoin::Miter,
            shadow_color: Color::TRANSPARENT,
            shadow_offset_x: 0.0,
            shadow_offset_y: 0.0,
            shadow_blur: 0.0,
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GradientSpec {
    #[serde(default)]
    pub linear: bool,
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    #[serde(default)]
    pub r0: f32,
    #[serde(default)]
    pub r1: f32,
    pub stops: Vec<(f32, String)>,
}

pub(crate) struct CanvasEntry {
    pub pixmap: Pixmap,
    pub state: DrawState,
    pub stack: Vec<DrawState>,
    pub path: PathBuilder,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub(crate) enum CanvasOp {
    Save,
    Restore,
    ResetTransform,
    Translate { x: f32, y: f32 },
    Scale { x: f32, y: f32 },
    Rotate { angle: f32 },
    SetTransform { a: f32, b: f32, c: f32, d: f32, e: f32, f: f32 },
    SetStyle {
        fill: Option<String>,
        stroke: Option<String>,
        fill_grad: Option<GradientSpec>,
        stroke_grad: Option<GradientSpec>,
        alpha: Option<f32>,
        line_width: Option<f32>,
        line_cap: Option<String>,
        line_join: Option<String>,
        shadow_color: Option<String>,
        shadow_ox: Option<f32>,
        shadow_oy: Option<f32>,
        shadow_blur: Option<f32>,
    },
    ClearRect { x: f32, y: f32, w: f32, h: f32 },
    FillRect { x: f32, y: f32, w: f32, h: f32 },
    StrokeRect { x: f32, y: f32, w: f32, h: f32 },
    BeginPath,
    ClosePath,
    MoveTo { x: f32, y: f32 },
    LineTo { x: f32, y: f32 },
    QuadTo { cx: f32, cy: f32, x: f32, y: f32 },
    CubicTo { c1x: f32, c1y: f32, c2x: f32, c2y: f32, x: f32, y: f32 },
    Rect { x: f32, y: f32, w: f32, h: f32 },
    Arc { x: f32, y: f32, r: f32, start: f32, end: f32, ccw: bool },
    Fill,
    Stroke,
}

fn parse_css_color(spec: &str) -> Color {
    match csscolorparser::parse(spec.trim()) {
        Ok(c) => Color::from_rgba(c.r, c.g, c.b, c.a).unwrap_or(Color::BLACK),
        Err(_) => Color::BLACK,
    }
}

fn make_paint(color: Color, gradient: Option<&GradientSpec>, alpha: f32) -> Paint<'static> {
    let mut paint = Paint {
        anti_alias: true,
        ..Default::default()
    };
    if let Some(grad) = gradient {
        let stops: Vec<GradientStop> = grad
            .stops
            .iter()
            .map(|(pos, col)| {
                let mut c = parse_css_color(col);
                c.set_alpha((c.alpha() * alpha).clamp(0.0, 1.0));
                GradientStop::new(pos.clamp(0.0, 1.0), c)
            })
            .collect();
        if !stops.is_empty() {
            let shader = if grad.linear {
                LinearGradient::new(
                    Point::from_xy(grad.x0, grad.y0),
                    Point::from_xy(grad.x1, grad.y1),
                    stops,
                    SpreadMode::Pad,
                    Transform::identity(),
                )
            } else {
                RadialGradient::new(
                    Point::from_xy(grad.x0, grad.y0),
                    grad.r0.max(0.0),
                    Point::from_xy(grad.x1, grad.y1),
                    grad.r1.max(0.001),
                    stops,
                    SpreadMode::Pad,
                    Transform::identity(),
                )
            };
            if let Some(s) = shader {
                paint.shader = s;
                return paint;
            }
        }
    }
    let mut c = color;
    c.set_alpha((c.alpha() * alpha).clamp(0.0, 1.0));
    paint.shader = Shader::SolidColor(c);
    paint
}

pub(crate) fn apply_op(entry: &mut CanvasEntry, op: CanvasOp) {
    match op {
        CanvasOp::Save => entry.stack.push(entry.state.clone()),
        CanvasOp::Restore => {
            if let Some(prev) = entry.stack.pop() {
                entry.state = prev;
            }
        }
        CanvasOp::ResetTransform => entry.state.transform = Transform::identity(),
        CanvasOp::Translate { x, y } => entry.state.transform = entry.state.transform.pre_translate(x, y),
        CanvasOp::Scale { x, y } => entry.state.transform = entry.state.transform.pre_scale(x, y),
        CanvasOp::Rotate { angle } => {
            let (s, c) = angle.sin_cos();
            let rot = Transform::from_row(c, s, -s, c, 0.0, 0.0);
            entry.state.transform = entry.state.transform.pre_concat(rot);
        }
        CanvasOp::SetTransform { a, b, c, d, e, f } => {
            entry.state.transform = Transform::from_row(a, b, c, d, e, f);
        }
        CanvasOp::SetStyle {
            fill,
            stroke,
            fill_grad,
            stroke_grad,
            alpha,
            line_width,
            line_cap,
            line_join,
            shadow_color,
            shadow_ox,
            shadow_oy,
            shadow_blur,
        } => {
            if let Some(c) = fill {
                entry.state.fill_color = parse_css_color(&c);
                entry.state.fill_gradient = None;
            }
            if let Some(g) = fill_grad {
                entry.state.fill_gradient = Some(g);
            }
            if let Some(c) = stroke {
                entry.state.stroke_color = parse_css_color(&c);
                entry.state.stroke_gradient = None;
            }
            if let Some(g) = stroke_grad {
                entry.state.stroke_gradient = Some(g);
            }
            if let Some(a) = alpha {
                entry.state.global_alpha = a.clamp(0.0, 1.0);
            }
            if let Some(w) = line_width {
                entry.state.line_width = w.max(0.0);
            }
            if let Some(cap) = line_cap {
                entry.state.line_cap = match cap.as_str() {
                    "round" => LineCap::Round,
                    "square" => LineCap::Square,
                    _ => LineCap::Butt,
                };
            }
            if let Some(join) = line_join {
                entry.state.line_join = match join.as_str() {
                    "round" => LineJoin::Round,
                    "bevel" => LineJoin::Bevel,
                    _ => LineJoin::Miter,
                };
            }
            if let Some(sc) = shadow_color {
                entry.state.shadow_color = parse_css_color(&sc);
            }
            if let Some(ox) = shadow_ox {
                entry.state.shadow_offset_x = ox;
            }
            if let Some(oy) = shadow_oy {
                entry.state.shadow_offset_y = oy;
            }
            if let Some(b) = shadow_blur {
                entry.state.shadow_blur = b.max(0.0);
            }
        }
        CanvasOp::ClearRect { x, y, w, h } => {
            if x <= 0.0 && y <= 0.0 && w >= entry.pixmap.width() as f32 && h >= entry.pixmap.height() as f32 {
                entry.pixmap.fill(Color::TRANSPARENT);
            } else if let Some(rect) = Rect::from_xywh(x, y, w.max(0.0), h.max(0.0)) {
                let mut paint = Paint::default();
                paint.set_color(Color::TRANSPARENT);
                paint.blend_mode = tiny_skia::BlendMode::Source;
                entry.pixmap.fill_rect(rect, &paint, entry.state.transform, None);
            }
        }
        CanvasOp::FillRect { x, y, w, h } => {
            if let Some(rect) = Rect::from_xywh(x, y, w.max(0.0), h.max(0.0)) {
                let paint = make_paint(entry.state.fill_color, entry.state.fill_gradient.as_ref(), entry.state.global_alpha);
                entry.pixmap.fill_rect(rect, &paint, entry.state.transform, None);
            }
        }
        CanvasOp::StrokeRect { x, y, w, h } => {
            if let Some(rect) = Rect::from_xywh(x, y, w.max(0.0), h.max(0.0)) {
                let mut pb = PathBuilder::new();
                pb.push_rect(rect);
                if let Some(path) = pb.finish() {
                    let paint = make_paint(entry.state.stroke_color, entry.state.stroke_gradient.as_ref(), entry.state.global_alpha);
                    let stroke = Stroke {
                        width: entry.state.line_width,
                        line_cap: entry.state.line_cap,
                        line_join: entry.state.line_join,
                        ..Default::default()
                    };
                    entry.pixmap.stroke_path(&path, &paint, &stroke, entry.state.transform, None);
                }
            }
        }
        CanvasOp::BeginPath => entry.path = PathBuilder::new(),
        CanvasOp::ClosePath => entry.path.close(),
        CanvasOp::MoveTo { x, y } => entry.path.move_to(x, y),
        CanvasOp::LineTo { x, y } => entry.path.line_to(x, y),
        CanvasOp::QuadTo { cx, cy, x, y } => entry.path.quad_to(cx, cy, x, y),
        CanvasOp::CubicTo { c1x, c1y, c2x, c2y, x, y } => entry.path.cubic_to(c1x, c1y, c2x, c2y, x, y),
        CanvasOp::Rect { x, y, w, h } => {
            if let Some(rect) = Rect::from_xywh(x, y, w.max(0.0), h.max(0.0)) {
                entry.path.push_rect(rect);
            }
        }
        CanvasOp::Arc { x, y, r, start, end, ccw } => {
            if r > 0.0 {
                let mut sweep = end - start;
                if ccw && sweep > 0.0 {
                    sweep -= std::f32::consts::TAU;
                } else if !ccw && sweep < 0.0 {
                    sweep += std::f32::consts::TAU;
                }
                let steps = ((sweep.abs() / (std::f32::consts::PI / 16.0)).ceil() as usize).clamp(4, 64);
                for i in 0..=steps {
                    let a = start + sweep * (i as f32 / steps as f32);
                    let px = x + r * a.cos();
                    let py = y + r * a.sin();
                    if i == 0 && entry.path.is_empty() {
                        entry.path.move_to(px, py);
                    } else {
                        entry.path.line_to(px, py);
                    }
                }
            }
        }
        CanvasOp::Fill => {
            if let Some(path) = entry.path.clone().finish() {
                let paint = make_paint(entry.state.fill_color, entry.state.fill_gradient.as_ref(), entry.state.global_alpha);
                entry.pixmap.fill_path(&path, &paint, FillRule::Winding, entry.state.transform, None);
            }
        }
        CanvasOp::Stroke => {
            if let Some(path) = entry.path.clone().finish() {
                let paint = make_paint(entry.state.stroke_color, entry.state.stroke_gradient.as_ref(), entry.state.global_alpha);
                let stroke = Stroke {
                    width: entry.state.line_width,
                    line_cap: entry.state.line_cap,
                    line_join: entry.state.line_join,
                    ..Default::default()
                };
                entry.pixmap.stroke_path(&path, &paint, &stroke, entry.state.transform, None);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn draw_alpha_drop_shadow(
    dst: &mut Pixmap,
    src: &Pixmap,
    img_xform: Transform,
    shadow_color: Color,
    ox: f32,
    oy: f32,
    blur: f32,
    global_alpha: f32,
) {
    let w = dst.width();
    let h = dst.height();
    let Some(mut mask) = Pixmap::new(w, h) else { return };
    mask.draw_pixmap(0, 0, src.as_ref(), &PixmapPaint::default(), img_xform.post_translate(ox, oy), None);
    let mut alpha_buf: Vec<f32> = mask.pixels().iter().map(|p| p.alpha() as f32 / 255.0).collect();
    let radius = ((blur * 0.5).ceil() as usize).min(24);
    if radius > 0 {
        box_blur_alpha(&mut alpha_buf, w as usize, h as usize, radius);
        box_blur_alpha(&mut alpha_buf, w as usize, h as usize, radius);
    }
    let sr = shadow_color.red();
    let sg = shadow_color.green();
    let sb = shadow_color.blue();
    let sa = (shadow_color.alpha() * global_alpha).clamp(0.0, 1.0);
    for (px, a) in mask.pixels_mut().iter_mut().zip(alpha_buf.iter()) {
        let fa = (a * sa).clamp(0.0, 1.0);
        let a8 = (fa * 255.0).round() as u8;
        let r8 = ((sr * fa) * 255.0).round().min(a8 as f32) as u8;
        let g8 = ((sg * fa) * 255.0).round().min(a8 as f32) as u8;
        let b8 = ((sb * fa) * 255.0).round().min(a8 as f32) as u8;
        if let Some(pm) = PremultipliedColorU8::from_rgba(r8, g8, b8, a8) {
            *px = pm;
        }
    }
    dst.draw_pixmap(0, 0, mask.as_ref(), &PixmapPaint::default(), Transform::identity(), None);
}

fn box_blur_alpha(buf: &mut [f32], w: usize, h: usize, r: usize) {
    let mut tmp = vec![0.0f32; buf.len()];
    let inv = 1.0 / (2 * r + 1) as f32;
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let mut sum = 0.0;
            for k in -(r as isize)..=(r as isize) {
                let sx = (x as isize + k).clamp(0, (w - 1) as isize) as usize;
                sum += buf[row + sx];
            }
            tmp[row + x] = sum * inv;
        }
    }
    for y in 0..h {
        for x in 0..w {
            let mut sum = 0.0;
            for k in -(r as isize)..=(r as isize) {
                let sy = (y as isize + k).clamp(0, (h - 1) as isize) as usize;
                sum += tmp[sy * w + x];
            }
            buf[y * w + x] = sum * inv;
        }
    }
}
