/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::io::Read;
use std::path::Path;

use flate2::read::GzDecoder;

const EMBEDDED_BUNDLE_GZ: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/haus-legacy-bundle.js.gz"));

/// Returns true if a compiled JS bundle was embedded into the executable at build time.
pub fn has_embedded_bundle() -> bool {
    !EMBEDDED_BUNDLE_GZ.is_empty()
}

/// Decompresses the build-time embedded legacy desktop JS bundle.
pub fn load_embedded_bundle() -> anyhow::Result<Option<String>> {
    if EMBEDDED_BUNDLE_GZ.is_empty() {
        return Ok(None);
    }
    decompress_bundle_bytes(EMBEDDED_BUNDLE_GZ).map(Some)
}

/// Loads a JS bundle from disk (plain `.js` or gzip-compressed `.js.gz`).
pub fn load_bundle_from_path(path: &Path) -> anyhow::Result<String> {
    let raw = std::fs::read(path)?;
    if raw.len() >= 2 && raw[0] == 0x1f && raw[1] == 0x8b {
        decompress_bundle_bytes(&raw)
    } else {
        Ok(String::from_utf8(raw)?)
    }
}

fn decompress_bundle_bytes(gz_bytes: &[u8]) -> anyhow::Result<String> {
    let mut decoder = GzDecoder::new(gz_bytes);
    let mut out = String::new();
    decoder.read_to_string(&mut out)?;
    Ok(out)
}
