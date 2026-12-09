/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Non-IOCP, non-Tokio [`NetBackend`] for Windows 95 RTM built directly on
//! `wsock32.dll` (WinSock 1.1), `rustls::StreamOwned`, and `winmm.dll` timers.

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use rustls::{ClientConnection, StreamOwned};

use super::super::tls_config::{
    TlsConnectOpts, build_peer_info_from_state, build_tls_client_config, resolve_server_name,
};
use super::super::types::{
    ChildCommand, ChildSpawnSpec, NetBackend, NetEvent, SocketCommand, UdpCommand,
};
pub use super::workers::Win95TimerWheel;
use super::workers::{run_child_worker, run_udp_worker};
use super::wsock::{Win95TcpStream, ensure_wsock11, resolve_ipv4};

/// Pure WinSock 1.1 + `std::thread` + `rustls::StreamOwned` network backend for Win95 RTM.
pub struct Win95NetBackend {
    events_tx: Sender<NetEvent>,
    sockets: Arc<Mutex<HashMap<u32, Sender<SocketCommand>>>>,
    udp: Arc<Mutex<HashMap<u32, Sender<UdpCommand>>>>,
    children: Arc<Mutex<HashMap<u32, Sender<ChildCommand>>>>,
}

impl Win95NetBackend {
    pub fn new(events_tx: Sender<NetEvent>) -> anyhow::Result<Self> {
        // Best-effort WinSock 1.1 init so offline / no-TCP/IP Win95 machines still boot into Preview.
        let _ = ensure_wsock11();
        Ok(Self {
            events_tx,
            sockets: Arc::new(Mutex::new(HashMap::new())),
            udp: Arc::new(Mutex::new(HashMap::new())),
            children: Arc::new(Mutex::new(HashMap::new())),
        })
    }
}

fn write_all_nonblocking<W: Write>(writer: &mut W, mut data: &[u8]) -> io::Result<()> {
    while !data.is_empty() {
        match writer.write(data) {
            Ok(0) => {
                return Err(io::Error::new(
                    io::ErrorKind::WriteZero,
                    "socket write returned 0 bytes",
                ));
            }
            Ok(n) => data = &data[n..],
            Err(e) if e.kind() == io::ErrorKind::WouldBlock || e.kind() == io::ErrorKind::Interrupted => {
                thread::sleep(Duration::from_millis(2));
            }
            Err(e) => return Err(e),
        }
    }
    loop {
        match writer.flush() {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == io::ErrorKind::WouldBlock || e.kind() == io::ErrorKind::Interrupted => {
                thread::sleep(Duration::from_millis(2));
            }
            Err(e) => return Err(e),
        }
    }
}

fn pump_plain_tcp(
    id: u32,
    mut stream: Win95TcpStream,
    cmd_rx: Receiver<SocketCommand>,
    events_tx: &Sender<NetEvent>,
) -> bool {
    let _ = stream.set_nonblocking(true);
    let mut read_buf = [0u8; 16 * 1024];
    let mut had_error = false;
    loop {
        loop {
            match cmd_rx.try_recv() {
                Ok(SocketCommand::Write(bytes)) => {
                    if let Err(err) = write_all_nonblocking(&mut stream, &bytes) {
                        had_error = true;
                        let _ = events_tx.send(NetEvent::SocketError {
                            id,
                            message: format!("TCP write error: {err}"),
                        });
                        return had_error;
                    }
                }
                Ok(SocketCommand::End) => stream.shutdown_write(),
                Ok(SocketCommand::Destroy) | Err(TryRecvError::Disconnected) => return had_error,
                Ok(SocketCommand::SetNoDelay(v)) => {
                    let _ = stream.set_nodelay(v);
                }
                Ok(SocketCommand::SetKeepAlive(v)) => {
                    let _ = stream.set_keepalive(v);
                }
                Err(TryRecvError::Empty) => break,
            }
        }
        match stream.select_read_ready(15) {
            Ok(true) => match stream.read(&mut read_buf) {
                Ok(0) => {
                    let _ = events_tx.send(NetEvent::SocketEnd { id });
                    return had_error;
                }
                Ok(n) => {
                    let _ = events_tx.send(NetEvent::SocketData {
                        id,
                        data: read_buf[..n].to_vec(),
                    });
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {}
                Err(err) => {
                    had_error = true;
                    let _ = events_tx.send(NetEvent::SocketError {
                        id,
                        message: format!("TCP read error: {err}"),
                    });
                    return had_error;
                }
            },
            Ok(false) => {}
            Err(err) => {
                had_error = true;
                let _ = events_tx.send(NetEvent::SocketError {
                    id,
                    message: format!("TCP select error: {err}"),
                });
                return had_error;
            }
        }
    }
}

fn pump_tls_stream(
    id: u32,
    mut tls: StreamOwned<ClientConnection, Win95TcpStream>,
    cmd_rx: Receiver<SocketCommand>,
    events_tx: &Sender<NetEvent>,
) -> bool {
    let _ = tls.sock.set_nonblocking(true);
    let mut read_buf = [0u8; 16 * 1024];
    let mut had_error = false;
    loop {
        loop {
            match cmd_rx.try_recv() {
                Ok(SocketCommand::Write(bytes)) => {
                    if let Err(err) = write_all_nonblocking(&mut tls, &bytes) {
                        had_error = true;
                        let _ = events_tx.send(NetEvent::SocketError {
                            id,
                            message: format!("TLS write error: {err}"),
                        });
                        return had_error;
                    }
                }
                Ok(SocketCommand::End) => {
                    tls.conn.send_close_notify();
                    let _ = write_all_nonblocking(&mut tls, &[]);
                    tls.sock.shutdown_write();
                }
                Ok(SocketCommand::Destroy) | Err(TryRecvError::Disconnected) => return had_error,
                Ok(SocketCommand::SetNoDelay(v)) => {
                    let _ = tls.sock.set_nodelay(v);
                }
                Ok(SocketCommand::SetKeepAlive(v)) => {
                    let _ = tls.sock.set_keepalive(v);
                }
                Err(TryRecvError::Empty) => break,
            }
        }
        let ready = tls.sock.select_read_ready(15).unwrap_or(false);
        if ready || tls.conn.wants_read() {
            match tls.read(&mut read_buf) {
                Ok(0) => {
                    let _ = events_tx.send(NetEvent::SocketEnd { id });
                    return had_error;
                }
                Ok(n) => {
                    let _ = events_tx.send(NetEvent::SocketData {
                        id,
                        data: read_buf[..n].to_vec(),
                    });
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {}
                Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => {
                    let _ = events_tx.send(NetEvent::SocketEnd { id });
                    return had_error;
                }
                Err(err) => {
                    had_error = true;
                    let _ = events_tx.send(NetEvent::SocketError {
                        id,
                        message: format!("TLS read error: {err}"),
                    });
                    return had_error;
                }
            }
        }
    }
}

impl NetBackend for Win95NetBackend {
    fn tcp_connect(&self, id: u32, host: String, port: u16, no_delay: bool) {
        let (tx, rx) = mpsc::channel();
        self.sockets.lock().unwrap().insert(id, tx);
        let reg = self.sockets.clone();
        let events_tx = self.events_tx.clone();
        let _ = thread::Builder::new()
            .name(format!("win95-tcp-{id}"))
            .spawn(move || {
                match Win95TcpStream::connect(&host, port) {
                    Ok(stream) => {
                        let _ = stream.set_nodelay(no_delay);
                        let local = stream.local_addr().ok();
                        let peer = stream.peer_addr().ok();
                        let _ = events_tx.send(NetEvent::TcpConnected {
                            id,
                            local_address: local.map_or_else(String::new, |a| a.ip().to_string()),
                            local_port: local.map_or(0, |a| a.port()),
                            remote_address: peer.map_or(host, |a| a.ip().to_string()),
                            remote_port: peer.map_or(port, |a| a.port()),
                        });
                        let had_error = pump_plain_tcp(id, stream, rx, &events_tx);
                        reg.lock().unwrap().remove(&id);
                        let _ = events_tx.send(NetEvent::SocketClose { id, had_error });
                    }
                    Err(err) => {
                        reg.lock().unwrap().remove(&id);
                        let _ = events_tx.send(NetEvent::SocketError {
                            id,
                            message: format!("Win95 TCP connect to {host}:{port} failed: {err}"),
                        });
                        let _ = events_tx.send(NetEvent::SocketClose { id, had_error: true });
                    }
                }
            });
    }

    fn tls_connect(&self, id: u32, opts: TlsConnectOpts) {
        let (tx, rx) = mpsc::channel();
        self.sockets.lock().unwrap().insert(id, tx);
        let reg = self.sockets.clone();
        let events_tx = self.events_tx.clone();
        let _ = thread::Builder::new()
            .name(format!("win95-tls-{id}"))
            .spawn(move || {
                let outcome = (|| -> Result<_, String> {
                    let config = Arc::new(build_tls_client_config(&opts)?);
                    let server_name = resolve_server_name(&opts)?;
                    let sock = Win95TcpStream::connect(&opts.host, opts.port)
                        .map_err(|e| format!("Win95 TLS TCP connect failed: {e}"))?;
                    let _ = sock.set_nodelay(opts.no_delay);
                    let conn = ClientConnection::new(config, server_name)
                        .map_err(|e| format!("TLS ClientConnection init failed: {e}"))?;
                    let mut tls = StreamOwned::new(conn, sock);
                    while tls.conn.is_handshaking() {
                        tls.conn
                            .complete_io(&mut tls.sock)
                            .map_err(|e| format!("TLS handshake failed: {e}"))?;
                    }
                    Ok(tls)
                })();
                match outcome {
                    Ok(tls) => {
                        let local = tls.sock.local_addr().ok();
                        let peer = tls.sock.peer_addr().ok();
                        let info = build_peer_info_from_state(&tls.conn, opts.reject_unauthorized);
                        let _ = events_tx.send(NetEvent::TlsConnected {
                            id,
                            info,
                            local_address: local.map_or_else(String::new, |a| a.ip().to_string()),
                            local_port: local.map_or(0, |a| a.port()),
                            remote_address: peer.map_or(opts.host, |a| a.ip().to_string()),
                            remote_port: peer.map_or(opts.port, |a| a.port()),
                        });
                        let had_error = pump_tls_stream(id, tls, rx, &events_tx);
                        reg.lock().unwrap().remove(&id);
                        let _ = events_tx.send(NetEvent::SocketClose { id, had_error });
                    }
                    Err(message) => {
                        reg.lock().unwrap().remove(&id);
                        let _ = events_tx.send(NetEvent::SocketError { id, message });
                        let _ = events_tx.send(NetEvent::SocketClose { id, had_error: true });
                    }
                }
            });
    }

    fn socket_send(&self, id: u32, cmd: SocketCommand) -> bool {
        let tx = self.sockets.lock().unwrap().get(&id).cloned();
        tx.is_some_and(|s| s.send(cmd).is_ok())
    }

    fn udp_create(&self, id: u32, reuse_addr: bool) {
        let (tx, rx) = mpsc::channel();
        self.udp.lock().unwrap().insert(id, tx);
        let reg = self.udp.clone();
        let events_tx = self.events_tx.clone();
        let _ = thread::Builder::new()
            .name(format!("win95-udp-{id}"))
            .spawn(move || run_udp_worker(id, reuse_addr, rx, reg, events_tx));
    }

    fn udp_send_cmd(&self, id: u32, cmd: UdpCommand) -> bool {
        let tx = self.udp.lock().unwrap().get(&id).cloned();
        tx.is_some_and(|s| s.send(cmd).is_ok())
    }

    fn dns_lookup(&self, req_id: u32, hostname: String, _family: u8) {
        let events_tx = self.events_tx.clone();
        let _ = thread::Builder::new()
            .name(format!("win95-dns-{req_id}"))
            .spawn(move || {
                let result = resolve_ipv4(&hostname)
                    .map(|ips| ips.into_iter().map(|ip| (ip.to_string(), 4u8)).collect())
                    .map_err(|e| format!("Win95 DNS lookup failed for `{hostname}`: {e}"));
                let _ = events_tx.send(NetEvent::DnsLookup { req_id, result });
            });
    }

    fn spawn_child(&self, id: u32, spec: ChildSpawnSpec) {
        let (tx, rx) = mpsc::channel();
        self.children.lock().unwrap().insert(id, tx);
        let reg = self.children.clone();
        let events_tx = self.events_tx.clone();
        let _ = thread::Builder::new()
            .name(format!("win95-child-{id}"))
            .spawn(move || run_child_worker(id, spec, rx, reg, events_tx));
    }

    fn child_send(&self, id: u32, cmd: ChildCommand) -> bool {
        let tx = self.children.lock().unwrap().get(&id).cloned();
        tx.is_some_and(|s| s.send(cmd).is_ok())
    }
}
