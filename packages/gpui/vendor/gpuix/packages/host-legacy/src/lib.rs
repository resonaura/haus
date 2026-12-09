/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#[cfg(all(feature = "target-win2k", not(feature = "engine-quickjs")))]
compile_error!("target-win2k requires the pure-C11 engine-quickjs runtime");
#[cfg(all(feature = "target-win95", not(feature = "engine-quickjs")))]
compile_error!("target-win95 requires the pure-C11 engine-quickjs runtime");

pub mod app;
pub mod bundle;
pub mod cli;
pub mod js;
pub mod net;
pub mod tls;
pub mod updater;
#[cfg(not(feature = "target-win95"))]
pub mod win2k;
#[cfg(all(target_os = "windows", feature = "target-win2k"))]
pub mod win2k_math;
#[cfg(feature = "target-win95")]
pub mod win95;
#[cfg(all(target_os = "windows", feature = "target-win95"))]
pub mod win95_math;
