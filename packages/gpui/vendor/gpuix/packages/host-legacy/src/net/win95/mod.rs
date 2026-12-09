/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Windows 95 RTM non-IOCP (`wsock32.dll` + `rustls::StreamOwned`) networking stack.

pub mod backend;
pub mod http_sync;
#[cfg(not(target_os = "windows"))]
mod posix;
mod workers;
pub mod wsock;

pub use backend::{Win95NetBackend, Win95TimerWheel};
pub use http_sync::{Win95HttpClient, Win95HttpResponse, Win95WebSocketClient, Win95WsMessage};
pub use wsock::{Win95TcpStream, Win95UdpSocket, win95_list_interfaces};
