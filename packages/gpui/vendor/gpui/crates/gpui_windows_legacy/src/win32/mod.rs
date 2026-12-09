/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

pub(crate) mod clipboard;
#[cfg(not(feature = "target-win95"))]
pub(crate) mod dialogs;
#[cfg(feature = "target-win95")]
#[path = "dialogs_win95.rs"]
pub(crate) mod dialogs;
pub(crate) mod display;
pub(crate) mod dpi;
pub(crate) mod events;
pub(crate) mod keyboard;
pub(crate) mod notify;
pub mod platform;
pub(crate) mod util;
pub(crate) mod vsync;
pub(crate) mod winapi;
pub(crate) mod window;

pub use clipboard::{native_read_clipboard_text, native_write_clipboard_text};
pub use dialogs::native_save_file_dialog;
pub use platform::LegacyWindowsPlatform;
