/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! 256-color (8-bit) halftone palette + 4x4 Ordered Bayer dithering for Windows 95
//! Cirrus / SVGA 8-bit palettized display modes.
//!
//! Layout preserves Windows 95's 20 static system palette entries (`0..10` and `246..256`)
//! so taskbar and window chrome stay undistorted while placing a full 6x6x6 RGB halftone
//! cube in slots `10..226` (216 colors, levels `[0, 51, 102, 153, 204, 255]`) plus 20 smooth
//! neutral grayscale ramps in slots `226..246`.

/// First index of the 6x6x6 halftone RGB cube inside the 256-entry Win95 logical palette.
pub const CUBE_BASE_INDEX: u8 = 10;

/// 4x4 Ordered Bayer dither matrix normalized to `[-24..+24]` (approximately `±0.5` of one
/// 51-unit 6x6x6 cube step) so Liquid Glass gradients & frosted backdrops dither cleanly
/// without banding on 8-bit displays.
const BAYER_4X4_OFFSET: [[i32; 4]; 4] = [
    [-24, 8, -16, 16],
    [24, -8, 16, -16],
    [-12, 20, -20, 12],
    [20, -12, 12, -20],
];

/// Standard Windows 95 lower 10 static system colors `[R, G, B]`.
const WIN95_SYS_LOW: [[u8; 3]; 10] = [
    [0, 0, 0],
    [128, 0, 0],
    [0, 128, 0],
    [128, 128, 0],
    [0, 0, 128],
    [128, 0, 128],
    [0, 128, 128],
    [192, 192, 192],
    [192, 220, 192],
    [166, 202, 240],
];

/// Standard Windows 95 upper 10 static system colors `[R, G, B]`.
const WIN95_SYS_HIGH: [[u8; 3]; 10] = [
    [255, 251, 240],
    [160, 160, 164],
    [128, 128, 128],
    [255, 0, 0],
    [0, 255, 0],
    [255, 255, 0],
    [0, 0, 255],
    [255, 0, 255],
    [0, 255, 255],
    [255, 255, 255],
];

/// Builds the complete 256-entry `[R, G, B]` palette for 8-bit GDI DIB / `LOGPALETTE`.
pub const fn build_win95_palette_rgb() -> [[u8; 3]; 256] {
    let mut pal = [[0u8; 3]; 256];

    let mut i = 0;
    while i < 10 {
        pal[i] = WIN95_SYS_LOW[i];
        i += 1;
    }

    // 216-color 6x6x6 halftone cube in indices 10..226: index = 10 + r*36 + g*6 + b.
    let mut r = 0usize;
    while r < 6 {
        let mut g = 0usize;
        while g < 6 {
            let mut b = 0usize;
            while b < 6 {
                let idx = (CUBE_BASE_INDEX as usize) + r * 36 + g * 6 + b;
                pal[idx] = [(r * 51) as u8, (g * 51) as u8, (b * 51) as u8];
                b += 1;
            }
            g += 1;
        }
        r += 1;
    }

    // 20 smooth grayscale shades in indices 226..246 for crisp Liquid Glass shadows & text.
    let mut g = 0usize;
    while g < 20 {
        let v = ((g * 238) / 19 + 8) as u8;
        pal[226 + g] = [v, v, v];
        g += 1;
    }

    let mut hi = 0;
    while hi < 10 {
        pal[246 + hi] = WIN95_SYS_HIGH[hi];
        hi += 1;
    }

    pal
}

/// Static 256-entry Win95 halftone RGB palette.
pub static WIN95_PALETTE_RGB: [[u8; 3]; 256] = build_win95_palette_rgb();

/// Returns the 4-byte-aligned row stride in bytes for an 8-bit Windows DIB of width `width`.
#[inline]
pub const fn dib8_stride(width: u32) -> usize {
    ((width as usize) + 3) & !3
}

const fn build_quant5_lut() -> [u8; 256] {
    let mut lut = [0u8; 256];
    let mut i = 0usize;
    while i < 256 {
        lut[i] = ((i * 5 + 127) / 255) as u8;
        i += 1;
    }
    lut
}

static QUANT5_LUT: [u8; 256] = build_quant5_lut();

/// Quantizes a single RGB channel `[0..255]` with signed Bayer offset into `[0..5]`
/// via a 256-byte L1-resident LUT (zero hardware `idiv` per pixel on i586).
#[inline(always)]
fn quantize_cube_channel(channel: u8, dither: i32) -> u8 {
    let adjusted = (channel as i32 + dither).clamp(0, 255) as usize;
    QUANT5_LUT[adjusted]
}

/// Converts a 32-bit top-down BGRA8 framebuffer (`width * height * 4` bytes) into an 8-bit
/// palettized DIB buffer (`dst_stride * height` bytes) using 4x4 Ordered Bayer dithering
/// against the 216-color 6x6x6 halftone cube (`CUBE_BASE_INDEX..CUBE_BASE_INDEX + 216`).
pub fn dither_bgra_to_pal8(
    bgra: &[u8],
    width: u32,
    height: u32,
    dst: &mut [u8],
    dst_stride: usize,
) {
    let w = width as usize;
    let h = height as usize;
    let src_stride = w * 4;
    if w == 0 || h == 0 || bgra.len() < src_stride * h || dst.len() < dst_stride * h {
        return;
    }

    for y in 0..h {
        let src_row = &bgra[y * src_stride..(y + 1) * src_stride];
        let dst_row = &mut dst[y * dst_stride..y * dst_stride + w];
        let bayer_row = &BAYER_4X4_OFFSET[y & 3];

        for x in 0..w {
            let si = x * 4;
            let b = src_row[si];
            let g = src_row[si + 1];
            let r = src_row[si + 2];
            let d = bayer_row[x & 3];

            let qr = quantize_cube_channel(r, d);
            let qg = quantize_cube_channel(g, d);
            let qb = quantize_cube_channel(b, d);
            dst_row[x] = CUBE_BASE_INDEX + qr * 36 + qg * 6 + qb;
        }
    }
}

/// Decodes an 8-bit palettized DIB buffer back to 32-bit BGRA8 using `WIN95_PALETTE_RGB`
/// (used by cross-platform golden PNG tests and diagnostic inspection).
pub fn pal8_to_bgra_preview(
    indices: &[u8],
    width: u32,
    height: u32,
    src_stride: usize,
) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    let mut out = vec![0u8; w * h * 4];
    if w == 0 || h == 0 || indices.len() < src_stride * h {
        return out;
    }

    for y in 0..h {
        let src_row = &indices[y * src_stride..y * src_stride + w];
        let dst_row = &mut out[y * w * 4..(y + 1) * w * 4];
        for x in 0..w {
            let [r, g, b] = WIN95_PALETTE_RGB[src_row[x] as usize];
            let di = x * 4;
            dst_row[di] = b;
            dst_row[di + 1] = g;
            dst_row[di + 2] = r;
            dst_row[di + 3] = 255;
        }
    }
    out
}
