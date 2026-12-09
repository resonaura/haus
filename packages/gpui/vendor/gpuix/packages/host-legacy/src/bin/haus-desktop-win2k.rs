/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#![cfg_attr(
    all(target_os = "windows", not(feature = "console")),
    windows_subsystem = "windows"
)]

fn main() -> anyhow::Result<()> {
    #[cfg(all(target_os = "windows", feature = "target-win2k"))]
    haus_desktop_legacy::win95_math::keep_alive();
    haus_desktop_legacy::cli::run_cli()
}
