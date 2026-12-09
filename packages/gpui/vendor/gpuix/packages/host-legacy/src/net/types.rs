/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Backend-neutral networking, UDP/mDNS, DNS, and child-process events, commands,
//! and the [`NetBackend`] trait implemented by both Tokio (`XP`/`Win2K`) and
//! WinSock 1.1 (`target-win95`).

use std::collections::HashMap;

use serde::Deserialize;

use super::tls_config::{TlsConnectOpts, TlsPeerInfo};

/// Cross-thread network and process notifications pumped into [`LegacyJsHost`].
#[derive(Debug)]
pub enum NetEvent {
    TcpConnected {
        id: u32,
        local_address: String,
        local_port: u16,
        remote_address: String,
        remote_port: u16,
    },
    TlsConnected {
        id: u32,
        info: TlsPeerInfo,
        local_address: String,
        local_port: u16,
        remote_address: String,
        remote_port: u16,
    },
    SocketData {
        id: u32,
        data: Vec<u8>,
    },
    SocketEnd {
        id: u32,
    },
    SocketError {
        id: u32,
        message: String,
    },
    SocketClose {
        id: u32,
        had_error: bool,
    },
    UdpListening {
        id: u32,
        address: String,
        port: u16,
    },
    UdpMessage {
        id: u32,
        data: Vec<u8>,
        address: String,
        port: u16,
    },
    UdpError {
        id: u32,
        message: String,
    },
    UdpClose {
        id: u32,
    },
    DnsLookup {
        req_id: u32,
        result: Result<Vec<(String, u8)>, String>,
    },
    ChildStdout {
        id: u32,
        data: Vec<u8>,
    },
    ChildStderr {
        id: u32,
        data: Vec<u8>,
    },
    ChildExit {
        id: u32,
        code: i32,
    },
    ChildError {
        id: u32,
        message: String,
    },
}

/// Commands dispatched to a live TCP or TLS stream.
#[derive(Debug)]
pub enum SocketCommand {
    Write(Vec<u8>),
    End,
    Destroy,
    SetNoDelay(bool),
    SetKeepAlive(bool),
}

/// Commands dispatched to a live UDP/mDNS socket.
#[derive(Debug)]
pub enum UdpCommand {
    Bind {
        address: String,
        port: u16,
    },
    Send {
        data: Vec<u8>,
        address: String,
        port: u16,
    },
    AddMembership {
        multicast: String,
        interface: Option<String>,
    },
    DropMembership {
        multicast: String,
        interface: Option<String>,
    },
    SetMulticastTtl(u32),
    SetMulticastLoopback(bool),
    Close,
}

/// Child-process launch specification from JS `node:child_process`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildSpawnSpec {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

/// Commands dispatched to a running child process.
#[derive(Debug)]
pub enum ChildCommand {
    StdinWrite(Vec<u8>),
    StdinEnd,
    Kill,
}

/// Internal seam decoupling [`super::NetEngine`] from Tokio/IOCP on Windows 95.
pub trait NetBackend: Send + Sync {
    fn tcp_connect(&self, id: u32, host: String, port: u16, no_delay: bool);
    fn tls_connect(&self, id: u32, opts: TlsConnectOpts);
    fn socket_send(&self, id: u32, cmd: SocketCommand) -> bool;
    fn udp_create(&self, id: u32, reuse_addr: bool);
    fn udp_send_cmd(&self, id: u32, cmd: UdpCommand) -> bool;
    fn dns_lookup(&self, req_id: u32, hostname: String, family: u8);
    fn spawn_child(&self, id: u32, spec: ChildSpawnSpec);
    fn child_send(&self, id: u32, cmd: ChildCommand) -> bool;
}
