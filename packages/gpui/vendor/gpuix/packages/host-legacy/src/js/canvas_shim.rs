/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Rust `tiny-skia` + `resvg` + `image` 2D canvas store backing `@napi-rs/canvas`.

use std::collections::HashMap;
use std::io::Cursor;
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use image::ImageFormat;
use rquickjs::{Ctx, Function, Object, Result as JsResult, TypedArray};
use serde::Deserialize;
use tiny_skia::{FilterQuality, PathBuilder, Pixmap, PixmapPaint, PremultipliedColorU8, Transform};

use super::canvas_ops::{apply_op, draw_alpha_drop_shadow, CanvasEntry, CanvasOp, DrawState};

#[derive(Default)]
pub struct CanvasStore {
    next_id: u32,
    canvases: HashMap<u32, CanvasEntry>,
}

impl CanvasStore {
    pub fn create(&mut self, width: u32, height: u32) -> Result<u32, String> {
        let w = width.clamp(1, 8192);
        let h = height.clamp(1, 8192);
        let pixmap = Pixmap::new(w, h).ok_or_else(|| "Failed to allocate canvas pixmap".to_string())?;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        let id = self.next_id;
        self.canvases.insert(
            id,
            CanvasEntry {
                pixmap,
                state: DrawState::default(),
                stack: Vec::new(),
                path: PathBuilder::new(),
            },
        );
        Ok(id)
    }

    pub fn load_image(&mut self, bytes: &[u8]) -> Result<(u32, u32, u32), String> {
        let pixmap = decode_image_to_pixmap(bytes)?;
        let w = pixmap.width();
        let h = pixmap.height();
        self.next_id = self.next_id.wrapping_add(1).max(1);
        let id = self.next_id;
        self.canvases.insert(
            id,
            CanvasEntry {
                pixmap,
                state: DrawState::default(),
                stack: Vec::new(),
                path: PathBuilder::new(),
            },
        );
        Ok((id, w, h))
    }

    pub fn get_image_data(&self, id: u32, x: i32, y: i32, w: u32, h: u32) -> Result<Vec<u8>, String> {
        let entry = self.canvases.get(&id).ok_or("Invalid canvas handle")?;
        let cw = entry.pixmap.width() as i32;
        let ch = entry.pixmap.height() as i32;
        let src = entry.pixmap.pixels();
        let mut out = vec![0u8; (w as usize) * (h as usize) * 4];
        for row in 0..h as i32 {
            let sy = y + row;
            if sy < 0 || sy >= ch {
                continue;
            }
            for col in 0..w as i32 {
                let sx = x + col;
                if sx < 0 || sx >= cw {
                    continue;
                }
                let p = src[(sy * cw + sx) as usize].demultiply();
                let dst = ((row as usize) * (w as usize) + (col as usize)) * 4;
                out[dst] = p.red();
                out[dst + 1] = p.green();
                out[dst + 2] = p.blue();
                out[dst + 3] = p.alpha();
            }
        }
        Ok(out)
    }

    pub fn put_image_data(&mut self, id: u32, dx: i32, dy: i32, w: u32, h: u32, rgba: &[u8]) -> Result<(), String> {
        let entry = self.canvases.get_mut(&id).ok_or("Invalid canvas handle")?;
        let cw = entry.pixmap.width() as i32;
        let ch = entry.pixmap.height() as i32;
        let dst = entry.pixmap.pixels_mut();
        for row in 0..h as i32 {
            let ty = dy + row;
            if ty < 0 || ty >= ch {
                continue;
            }
            for col in 0..w as i32 {
                let tx = dx + col;
                if tx < 0 || tx >= cw {
                    continue;
                }
                let src = ((row as usize) * (w as usize) + (col as usize)) * 4;
                if src + 3 >= rgba.len() {
                    continue;
                }
                let a = rgba[src + 3];
                let r = ((rgba[src] as u16 * a as u16 + 127) / 255) as u8;
                let g = ((rgba[src + 1] as u16 * a as u16 + 127) / 255) as u8;
                let b = ((rgba[src + 2] as u16 * a as u16 + 127) / 255) as u8;
                if let Some(pm) = PremultipliedColorU8::from_rgba(r, g, b, a) {
                    dst[(ty * cw + tx) as usize] = pm;
                }
            }
        }
        Ok(())
    }

    pub fn to_data_url(&self, id: u32, mime: &str) -> Result<String, String> {
        let entry = self.canvases.get(&id).ok_or("Invalid canvas handle")?;
        if mime.eq_ignore_ascii_case("image/jpeg") {
            let w = entry.pixmap.width();
            let h = entry.pixmap.height();
            let mut rgb = vec![0u8; (w as usize) * (h as usize) * 3];
            for (i, p) in entry.pixmap.pixels().iter().enumerate() {
                let c = p.demultiply();
                rgb[i * 3] = c.red();
                rgb[i * 3 + 1] = c.green();
                rgb[i * 3 + 2] = c.blue();
            }
            let img = image::RgbImage::from_raw(w, h, rgb).ok_or("JPEG encode buffer error")?;
            let mut buf = Cursor::new(Vec::new());
            img.write_to(&mut buf, ImageFormat::Jpeg)
                .map_err(|e| e.to_string())?;
            let b64 = base64::engine::general_purpose::STANDARD.encode(buf.into_inner());
            return Ok(format!("data:image/jpeg;base64,{b64}"));
        }
        let png = entry.pixmap.encode_png().map_err(|e| e.to_string())?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(png);
        Ok(format!("data:image/png;base64,{b64}"))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn draw_image(
        &mut self,
        dst_id: u32,
        src_id: u32,
        sx: f32,
        sy: f32,
        sw: f32,
        sh: f32,
        dx: f32,
        dy: f32,
        dw: f32,
        dh: f32,
    ) -> Result<(), String> {
        let src_pixmap = self
            .canvases
            .get(&src_id)
            .ok_or("Invalid source image handle")?
            .pixmap
            .clone();
        let dst = self.canvases.get_mut(&dst_id).ok_or("Invalid destination canvas handle")?;
        if sw <= 0.0 || sh <= 0.0 || dw <= 0.0 || dh <= 0.0 {
            return Ok(());
        }
        let cropped = if sx != 0.0
            || sy != 0.0
            || (sw as u32) != src_pixmap.width()
            || (sh as u32) != src_pixmap.height()
        {
            crop_pixmap(&src_pixmap, sx, sy, sw, sh)
        } else {
            src_pixmap
        };
        let scale_x = dw / cropped.width().max(1) as f32;
        let scale_y = dh / cropped.height().max(1) as f32;
        let img_xform = dst
            .state
            .transform
            .pre_translate(dx, dy)
            .pre_scale(scale_x, scale_y);

        if dst.state.shadow_color.alpha() > 0.0
            && (dst.state.shadow_blur > 0.0
                || dst.state.shadow_offset_x != 0.0
                || dst.state.shadow_offset_y != 0.0)
        {
            draw_alpha_drop_shadow(
                &mut dst.pixmap,
                &cropped,
                img_xform,
                dst.state.shadow_color,
                dst.state.shadow_offset_x,
                dst.state.shadow_offset_y,
                dst.state.shadow_blur,
                dst.state.global_alpha,
            );
        }

        let paint = PixmapPaint {
            opacity: dst.state.global_alpha,
            quality: FilterQuality::Bilinear,
            ..Default::default()
        };
        dst.pixmap
            .draw_pixmap(0, 0, cropped.as_ref(), &paint, img_xform, None);
        Ok(())
    }
}

fn decode_image_to_pixmap(bytes: &[u8]) -> Result<Pixmap, String> {
    let trimmed = bytes
        .iter()
        .position(|&b| !b.is_ascii_whitespace())
        .map(|i| &bytes[i..])
        .unwrap_or(bytes);
    if trimmed.starts_with(b"<svg") || trimmed.starts_with(b"<?xml") {
        let opt = resvg::usvg::Options::default();
        let tree = resvg::usvg::Tree::from_data(bytes, &opt, &resvg::usvg::Resolvers::default())
            .map_err(|e| format!("SVG parse error: {e}"))?;
        let sz = tree.size();
        let w = (sz.width().ceil() as u32).clamp(1, 2048);
        let h = (sz.height().ceil() as u32).clamp(1, 2048);
        let mut pixmap = Pixmap::new(w, h).ok_or("SVG pixmap alloc failed")?;
        let sx = w as f32 / sz.width().max(1.0);
        let sy = h as f32 / sz.height().max(1.0);
        resvg::render(&tree, Transform::from_scale(sx, sy), &mut pixmap.as_mut());
        return Ok(pixmap);
    }
    let dyn_img = image::load_from_memory(bytes).map_err(|e| format!("Image decode error: {e}"))?;
    let rgba = dyn_img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut pixmap = Pixmap::new(w.max(1), h.max(1)).ok_or("Image pixmap alloc failed")?;
    let src = rgba.as_raw();
    for (i, dst) in pixmap.pixels_mut().iter_mut().enumerate() {
        let o = i * 4;
        let a = src[o + 3];
        let r = ((src[o] as u16 * a as u16 + 127) / 255) as u8;
        let g = ((src[o + 1] as u16 * a as u16 + 127) / 255) as u8;
        let b = ((src[o + 2] as u16 * a as u16 + 127) / 255) as u8;
        if let Some(pm) = PremultipliedColorU8::from_rgba(r, g, b, a) {
            *dst = pm;
        }
    }
    Ok(pixmap)
}

fn crop_pixmap(src: &Pixmap, sx: f32, sy: f32, sw: f32, sh: f32) -> Pixmap {
    let w = (sw.round() as u32).clamp(1, 4096);
    let h = (sh.round() as u32).clamp(1, 4096);
    let mut out = Pixmap::new(w, h).unwrap_or_else(|| Pixmap::new(1, 1).unwrap());
    out.draw_pixmap(0, 0, src.as_ref(), &PixmapPaint::default(), Transform::from_translate(-sx, -sy), None);
    out
}

pub fn register_canvas_shim<'js>(
    ctx: &Ctx<'js>,
    globals: &Object<'js>,
    store: Arc<Mutex<CanvasStore>>,
) -> JsResult<()> {
    let obj = Object::new(ctx.clone())?;
    let s = store.clone();
    obj.set(
        "create",
        Function::new(ctx.clone(), move |w: u32, h: u32| -> JsResult<u32> {
            s.lock().unwrap().create(w, h).map_err(|e| rquickjs::Error::new_from_js_message("canvas", "create", e))
        })?,
    )?;
    let s = store.clone();
    obj.set(
        "loadImage",
        Function::new(ctx.clone(), move |bytes: TypedArray<'js, u8>| -> JsResult<String> {
            let raw = unsafe { bytes.as_bytes().map(|b| b.to_vec()).unwrap_or_default() };
            let (id, w, h) = s
                .lock()
                .unwrap()
                .load_image(&raw)
                .map_err(|e| rquickjs::Error::new_from_js_message("canvas", "loadImage", e))?;
            Ok(format!(r#"{{"id":{id},"width":{w},"height":{h}}}"#))
        })?,
    )?;
    let s = store.clone();
    obj.set(
        "execOp",
        Function::new(ctx.clone(), move |id: u32, op_json: String| -> JsResult<()> {
            let op: CanvasOp = serde_json::from_str(&op_json)
                .map_err(|e| rquickjs::Error::new_from_js_message("canvas", "execOp", e.to_string()))?;
            let mut guard = s.lock().unwrap();
            if let Some(entry) = guard.canvases.get_mut(&id) {
                apply_op(entry, op);
            }
            Ok(())
        })?,
    )?;
    let s = store.clone();
    obj.set(
        "drawImage",
        Function::new(ctx.clone(), move |args_json: String| -> JsResult<()> {
            #[derive(Deserialize)]
            struct DrawImgArgs {
                dst: u32,
                src: u32,
                sx: f32,
                sy: f32,
                sw: f32,
                sh: f32,
                dx: f32,
                dy: f32,
                dw: f32,
                dh: f32,
            }
            let a: DrawImgArgs = serde_json::from_str(&args_json)
                .map_err(|e| rquickjs::Error::new_from_js_message("canvas", "drawImage", e.to_string()))?;
            s.lock()
                .unwrap()
                .draw_image(a.dst, a.src, a.sx, a.sy, a.sw, a.sh, a.dx, a.dy, a.dw, a.dh)
                .map_err(|e| rquickjs::Error::new_from_js_message("canvas", "drawImage", e))
        })?,
    )?;
    let s = store.clone();
    obj.set(
        "getImageData",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, id: u32, x: i32, y: i32, w: u32, h: u32| -> JsResult<TypedArray<'js, u8>> {
                let data = s
                    .lock()
                    .unwrap()
                    .get_image_data(id, x, y, w, h)
                    .map_err(|e| rquickjs::Error::new_from_js_message("canvas", "getImageData", e))?;
                TypedArray::new_copy(ctx, data)
            },
        )?,
    )?;
    let s = store.clone();
    obj.set(
        "putImageData",
        Function::new(
            ctx.clone(),
            move |id: u32, dx: i32, dy: i32, w: u32, h: u32, rgba: TypedArray<'js, u8>| -> JsResult<()> {
                let raw = unsafe { rgba.as_bytes().map(|b| b.to_vec()).unwrap_or_default() };
                s.lock()
                    .unwrap()
                    .put_image_data(id, dx, dy, w, h, &raw)
                    .map_err(|e| rquickjs::Error::new_from_js_message("canvas", "putImageData", e))
            },
        )?,
    )?;
    let s = store;
    obj.set(
        "toDataURL",
        Function::new(ctx.clone(), move |id: u32, mime: String| -> JsResult<String> {
            s.lock()
                .unwrap()
                .to_data_url(id, &mime)
                .map_err(|e| rquickjs::Error::new_from_js_message("canvas", "toDataURL", e))
        })?,
    )?;
    globals.set("__hausCanvas", obj)?;
    Ok(())
}
