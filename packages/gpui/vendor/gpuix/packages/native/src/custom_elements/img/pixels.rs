// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
use std::sync::Arc;
/// Byte order of a packed `setImagePixels` buffer. Alpha is straight in all formats.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PixelFormat {
    Rgba,
    /// GPUI's own `RenderImage` order, so the upload skips the swizzle pass.
    Bgra,
    /// Bottom-up RGBA (OpenGL `glReadPixels` origin); flipped and swizzled in one native pass.
    RgbaBottomUp,
    /// Bottom-up BGRA (OpenGL `glReadPixels` origin); row-flipped directly in native Rust.
    BgraBottomUp,
}

impl PixelFormat {
    pub fn parse(format: Option<&str>) -> std::result::Result<Self, String> {
        match format {
            None | Some("rgba") => Ok(Self::Rgba),
            Some("bgra") => Ok(Self::Bgra),
            Some("rgba-bottom-up") => Ok(Self::RgbaBottomUp),
            Some("bgra-bottom-up") => Ok(Self::BgraBottomUp),
            Some(other) => Err(format!(
                "Unknown pixel format {other:?}, expected \"rgba\", \"bgra\", \"rgba-bottom-up\", or \"bgra-bottom-up\""
            )),
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Rgba => "RGBA",
            Self::Bgra => "BGRA",
            Self::RgbaBottomUp => "RGBA (bottom-up)",
            Self::BgraBottomUp => "BGRA (bottom-up)",
        }
    }
}

fn validate_pixel_len(
    width: u32,
    height: u32,
    actual: usize,
    format: PixelFormat,
) -> std::result::Result<usize, String> {
    let name = format.name();
    let expected = (width as u64)
        .checked_mul(height as u64)
        .and_then(|pixels| pixels.checked_mul(4))
        .and_then(|bytes| usize::try_from(bytes).ok())
        .ok_or_else(|| format!("{name} pixel buffer {width}x{height} is too large"))?;
    if actual != expected {
        return Err(format!(
            "{name} pixel buffer length {actual} does not match {width}x{height} ({expected} bytes)"
        ));
    }
    Ok(expected)
}

/// Copies a borrowed JS pixel slice into a top-down BGRA `Vec<u8>` in a single pass.
pub fn copy_pixels_to_bgra(
    width: u32,
    height: u32,
    src: &[u8],
    format: PixelFormat,
) -> std::result::Result<Vec<u8>, String> {
    let expected = validate_pixel_len(width, height, src.len(), format)?;
    match format {
        PixelFormat::Bgra => Ok(src.to_vec()),
        PixelFormat::Rgba => {
            let mut out = src.to_vec();
            for pixel in out.chunks_exact_mut(4) {
                pixel.swap(0, 2);
            }
            Ok(out)
        }
        PixelFormat::BgraBottomUp => {
            let mut out = vec![0u8; expected];
            let row_bytes = (width as usize) * 4;
            let rows = height as usize;
            for y in 0..rows {
                let src_row = (rows - 1 - y) * row_bytes;
                let dst_row = y * row_bytes;
                out[dst_row..dst_row + row_bytes]
                    .copy_from_slice(&src[src_row..src_row + row_bytes]);
            }
            Ok(out)
        }
        PixelFormat::RgbaBottomUp => {
            let mut out = vec![0u8; expected];
            let row_bytes = (width as usize) * 4;
            let rows = height as usize;
            for y in 0..rows {
                let src_row = &src[(rows - 1 - y) * row_bytes..(rows - y) * row_bytes];
                let dst_row = &mut out[y * row_bytes..(y + 1) * row_bytes];
                for (dst, px) in dst_row.chunks_exact_mut(4).zip(src_row.chunks_exact(4)) {
                    dst[0] = px[2];
                    dst[1] = px[1];
                    dst[2] = px[0];
                    dst[3] = px[3];
                }
            }
            Ok(out)
        }
    }
}

pub fn render_image_from_pixels(
    width: u32,
    height: u32,
    mut bytes: Vec<u8>,
    format: PixelFormat,
) -> std::result::Result<Arc<gpui::RenderImage>, String> {
    let name = format.name();
    validate_pixel_len(width, height, bytes.len(), format)?;
    match format {
        PixelFormat::Bgra => {}
        PixelFormat::Rgba => {
            for pixel in bytes.chunks_exact_mut(4) {
                pixel.swap(0, 2);
            }
        }
        PixelFormat::BgraBottomUp | PixelFormat::RgbaBottomUp => {
            let row_bytes = (width as usize) * 4;
            let rows = height as usize;
            for y in 0..(rows / 2) {
                let top = y * row_bytes;
                let bottom = (rows - 1 - y) * row_bytes;
                let (head, tail) = bytes.split_at_mut(bottom);
                head[top..top + row_bytes].swap_with_slice(&mut tail[..row_bytes]);
            }
            if format == PixelFormat::RgbaBottomUp {
                for pixel in bytes.chunks_exact_mut(4) {
                    pixel.swap(0, 2);
                }
            }
        }
    }
    gpui::RenderImage::from_bgra(width, height, bytes)
        .map(Arc::new)
        .ok_or_else(|| format!("{name} pixel buffer is not a valid image"))
}

pub fn render_image_from_encoded(
    bytes: Vec<u8>,
    svg_renderer: gpui::SvgRenderer,
) -> std::result::Result<Arc<gpui::RenderImage>, String> {
    let format =
        sniff_image_format(&bytes).ok_or_else(|| "unrecognized image format".to_string())?;
    gpui::Image::from_bytes(format, bytes)
        .to_image_data(svg_renderer)
        .map_err(|error| error.to_string())
}

fn sniff_image_format(bytes: &[u8]) -> Option<gpui::ImageFormat> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some(gpui::ImageFormat::Png)
    } else if bytes.starts_with(&[0xFF, 0xD8]) {
        Some(gpui::ImageFormat::Jpeg)
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some(gpui::ImageFormat::Gif)
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some(gpui::ImageFormat::Webp)
    } else if bytes.starts_with(b"BM") {
        Some(gpui::ImageFormat::Bmp)
    } else if bytes.starts_with(&[0x49, 0x49, 0x2A, 0x00])
        || bytes.starts_with(&[0x4D, 0x4D, 0x00, 0x2A])
    {
        Some(gpui::ImageFormat::Tiff)
    } else if bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        Some(gpui::ImageFormat::Ico)
    } else if bytes.starts_with(b"P1")
        || bytes.starts_with(b"P2")
        || bytes.starts_with(b"P3")
        || bytes.starts_with(b"P4")
        || bytes.starts_with(b"P5")
        || bytes.starts_with(b"P6")
    {
        Some(gpui::ImageFormat::Pnm)
    } else if looks_like_svg(bytes) {
        Some(gpui::ImageFormat::Svg)
    } else {
        None
    }
}

fn looks_like_svg(bytes: &[u8]) -> bool {
    let start = std::str::from_utf8(bytes)
        .ok()
        .map(|text| text.trim_start())
        .unwrap_or("");
    start.starts_with("<svg") || start.starts_with("<?xml")
}
