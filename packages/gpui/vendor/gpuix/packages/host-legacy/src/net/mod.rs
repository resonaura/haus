/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Asynchronous Tokio network, TLS 1.3 (`X25519MLKEM768`), UDP/mDNS, DNS, and
//! child-process I/O engine for the single-EXE legacy JS host.

pub mod dgram_dns;
pub mod ifaces;
pub mod proc_async;
pub mod tls_stream;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};

use tokio::runtime::{Builder, Runtime};
use tokio::sync::mpsc::{self, UnboundedSender};

use self::dgram_dns::{UdpCommand, dns_lookup, spawn_udp_socket};
use self::proc_async::{ChildCommand, ChildSpawnSpec, spawn_child_process};
use self::tls_stream::{TlsConnectOpts, TlsPeerInfo, spawn_tcp_socket, spawn_tls_socket};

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

/// Commands dispatched to a live TCP or TLS stream task.
#[derive(Debug)]
pub enum SocketCommand {
    Write(Vec<u8>),
    End,
    Destroy,
    SetNoDelay(bool),
    SetKeepAlive(bool),
}

/// Shared background Tokio runtime and active socket/process tables.
pub struct NetEngine {
    runtime: Runtime,
    events_tx: Sender<NetEvent>,
    next_id: AtomicU32,
    sockets: Arc<Mutex<HashMap<u32, UnboundedSender<SocketCommand>>>>,
    udp: Arc<Mutex<HashMap<u32, UnboundedSender<UdpCommand>>>>,
    children: Arc<Mutex<HashMap<u32, UnboundedSender<ChildCommand>>>>,
}

impl NetEngine {
    pub fn new(events_tx: Sender<NetEvent>) -> anyhow::Result<Self> {
        let runtime = Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("haus-legacy-net")
            .enable_all()
            .build()?;
        Ok(Self {
            runtime,
            events_tx,
            next_id: AtomicU32::new(1),
            sockets: Arc::new(Mutex::new(HashMap::new())),
            udp: Arc::new(Mutex::new(HashMap::new())),
            children: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    fn alloc_id(&self) -> u32 {
        self.next_id.fetch_add(1, Ordering::Relaxed)
    }

    pub fn tcp_connect(&self, host: String, port: u16, no_delay: bool) -> u32 {
        let id = self.alloc_id();
        let (tx, rx) = mpsc::unbounded_channel();
        self.sockets.lock().unwrap().insert(id, tx);
        spawn_tcp_socket(
            self.runtime.handle(),
            id,
            host,
            port,
            no_delay,
            rx,
            self.sockets.clone(),
            self.events_tx.clone(),
        );
        id
    }

    pub fn tls_connect(&self, opts: TlsConnectOpts) -> u32 {
        let id = self.alloc_id();
        let (tx, rx) = mpsc::unbounded_channel();
        self.sockets.lock().unwrap().insert(id, tx);
        spawn_tls_socket(
            self.runtime.handle(),
            id,
            opts,
            rx,
            self.sockets.clone(),
            self.events_tx.clone(),
        );
        id
    }

    pub fn socket_send(&self, id: u32, cmd: SocketCommand) -> bool {
        let tx = self.sockets.lock().unwrap().get(&id).cloned();
        tx.is_some_and(|sender| sender.send(cmd).is_ok())
    }

    pub fn udp_create(&self, reuse_addr: bool) -> u32 {
        let id = self.alloc_id();
        let (tx, rx) = mpsc::unbounded_channel();
        self.udp.lock().unwrap().insert(id, tx);
        spawn_udp_socket(
            self.runtime.handle(),
            id,
            reuse_addr,
            rx,
            self.udp.clone(),
            self.events_tx.clone(),
        );
        id
    }

    pub fn udp_send_cmd(&self, id: u32, cmd: UdpCommand) -> bool {
        let tx = self.udp.lock().unwrap().get(&id).cloned();
        tx.is_some_and(|sender| sender.send(cmd).is_ok())
    }

    pub fn dns_lookup(&self, hostname: String, family: u8) -> u32 {
        let req_id = self.alloc_id();
        dns_lookup(
            self.runtime.handle(),
            req_id,
            hostname,
            family,
            self.events_tx.clone(),
        );
        req_id
    }

    pub fn spawn_child(&self, spec: ChildSpawnSpec) -> u32 {
        let id = self.alloc_id();
        let (tx, rx) = mpsc::unbounded_channel();
        self.children.lock().unwrap().insert(id, tx);
        spawn_child_process(
            self.runtime.handle(),
            id,
            spec,
            rx,
            self.children.clone(),
            self.events_tx.clone(),
        );
        id
    }

    pub fn child_send(&self, id: u32, cmd: ChildCommand) -> bool {
        let tx = self.children.lock().unwrap().get(&id).cloned();
        tx.is_some_and(|sender| sender.send(cmd).is_ok())
    }
}
