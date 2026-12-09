/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Network, TLS 1.3 (`X25519MLKEM768`), UDP/mDNS, DNS, and child-process I/O
//! engine for the single-EXE legacy JS host.
//!
//! - Win2000/XP/Vista/7 (`not(feature = "target-win95")`): Tokio + Mio + `tokio-rustls`.
//! - Stock Windows 95 RTM (`feature = "target-win95"`): [`win95::Win95NetBackend`]
//!   over `wsock32.dll` (WinSock 1.1) + `rustls::StreamOwned` (zero Tokio/IOCP).

#[cfg(not(feature = "target-win95"))]
pub mod dgram_dns;
pub mod ifaces;
#[cfg(not(feature = "target-win95"))]
pub mod proc_async;
pub mod tls_config;
#[cfg(not(feature = "target-win95"))]
pub mod tls_stream;
pub mod types;
#[cfg(feature = "target-win95")]
pub mod win95;

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::Sender;

pub use self::tls_config::{TlsConnectOpts, TlsPeerInfo};
pub use self::types::{
    ChildCommand, ChildSpawnSpec, NetBackend, NetEvent, SocketCommand, UdpCommand,
};

#[cfg(not(feature = "target-win95"))]
mod tokio_backend {
    use std::collections::HashMap;
    use std::sync::mpsc::Sender;
    use std::sync::{Arc, Mutex};

    use tokio::runtime::{Builder, Runtime};
    use tokio::sync::mpsc::{self, UnboundedSender};

    use super::dgram_dns::{dns_lookup, spawn_udp_socket};
    use super::proc_async::spawn_child_process;
    use super::tls_config::TlsConnectOpts;
    use super::tls_stream::{spawn_tcp_socket, spawn_tls_socket};
    use super::types::{
        ChildCommand, ChildSpawnSpec, NetBackend, NetEvent, SocketCommand, UdpCommand,
    };

    pub struct TokioNetBackend {
        runtime: Runtime,
        events_tx: Sender<NetEvent>,
        sockets: Arc<Mutex<HashMap<u32, UnboundedSender<SocketCommand>>>>,
        udp: Arc<Mutex<HashMap<u32, UnboundedSender<UdpCommand>>>>,
        children: Arc<Mutex<HashMap<u32, UnboundedSender<ChildCommand>>>>,
    }

    impl TokioNetBackend {
        pub fn new(events_tx: Sender<NetEvent>) -> anyhow::Result<Self> {
            let runtime = Builder::new_multi_thread()
                .worker_threads(2)
                .thread_name("haus-legacy-net")
                .enable_all()
                .build()?;
            Ok(Self {
                runtime,
                events_tx,
                sockets: Arc::new(Mutex::new(HashMap::new())),
                udp: Arc::new(Mutex::new(HashMap::new())),
                children: Arc::new(Mutex::new(HashMap::new())),
            })
        }
    }

    impl NetBackend for TokioNetBackend {
        fn tcp_connect(&self, id: u32, host: String, port: u16, no_delay: bool) {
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
        }

        fn tls_connect(&self, id: u32, opts: TlsConnectOpts) {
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
        }

        fn socket_send(&self, id: u32, cmd: SocketCommand) -> bool {
            let tx = self.sockets.lock().unwrap().get(&id).cloned();
            tx.is_some_and(|sender| sender.send(cmd).is_ok())
        }

        fn udp_create(&self, id: u32, reuse_addr: bool) {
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
        }

        fn udp_send_cmd(&self, id: u32, cmd: UdpCommand) -> bool {
            let tx = self.udp.lock().unwrap().get(&id).cloned();
            tx.is_some_and(|sender| sender.send(cmd).is_ok())
        }

        fn dns_lookup(&self, req_id: u32, hostname: String, family: u8) {
            dns_lookup(
                self.runtime.handle(),
                req_id,
                hostname,
                family,
                self.events_tx.clone(),
            );
        }

        fn spawn_child(&self, id: u32, spec: ChildSpawnSpec) {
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
        }

        fn child_send(&self, id: u32, cmd: ChildCommand) -> bool {
            let tx = self.children.lock().unwrap().get(&id).cloned();
            tx.is_some_and(|sender| sender.send(cmd).is_ok())
        }
    }
}

/// Shared background network engine dispatching through the active [`NetBackend`].
pub struct NetEngine {
    next_id: AtomicU32,
    backend: Box<dyn NetBackend>,
}

impl NetEngine {
    pub fn new(events_tx: Sender<NetEvent>) -> anyhow::Result<Self> {
        #[cfg(feature = "target-win95")]
        let backend: Box<dyn NetBackend> = Box::new(win95::Win95NetBackend::new(events_tx)?);
        #[cfg(not(feature = "target-win95"))]
        let backend: Box<dyn NetBackend> =
            Box::new(tokio_backend::TokioNetBackend::new(events_tx)?);
        Ok(Self {
            next_id: AtomicU32::new(1),
            backend,
        })
    }

    fn alloc_id(&self) -> u32 {
        self.next_id.fetch_add(1, Ordering::Relaxed)
    }

    pub fn tcp_connect(&self, host: String, port: u16, no_delay: bool) -> u32 {
        let id = self.alloc_id();
        self.backend.tcp_connect(id, host, port, no_delay);
        id
    }

    pub fn tls_connect(&self, opts: TlsConnectOpts) -> u32 {
        let id = self.alloc_id();
        self.backend.tls_connect(id, opts);
        id
    }

    pub fn socket_send(&self, id: u32, cmd: SocketCommand) -> bool {
        self.backend.socket_send(id, cmd)
    }

    pub fn udp_create(&self, reuse_addr: bool) -> u32 {
        let id = self.alloc_id();
        self.backend.udp_create(id, reuse_addr);
        id
    }

    pub fn udp_send_cmd(&self, id: u32, cmd: UdpCommand) -> bool {
        self.backend.udp_send_cmd(id, cmd)
    }

    pub fn dns_lookup(&self, hostname: String, family: u8) -> u32 {
        let req_id = self.alloc_id();
        self.backend.dns_lookup(req_id, hostname, family);
        req_id
    }

    pub fn spawn_child(&self, spec: ChildSpawnSpec) -> u32 {
        let id = self.alloc_id();
        self.backend.spawn_child(id, spec);
        id
    }

    pub fn child_send(&self, id: u32, cmd: ChildCommand) -> bool {
        self.backend.child_send(id, cmd)
    }
}
