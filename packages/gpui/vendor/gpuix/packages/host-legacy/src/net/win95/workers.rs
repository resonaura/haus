/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Win95 timer wheel (`winmm.dll!timeBeginPeriod(1)` + `Sleep`), UDP multicast worker,
//! and child-process worker threads for [`super::backend::Win95NetBackend`].

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::Ipv4Addr;
use std::process::{Command, Stdio};
use std::sync::mpsc::{Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use super::super::types::{ChildCommand, ChildSpawnSpec, NetEvent, UdpCommand};
use super::wsock::{Win95UdpSocket, resolve_ipv4};

#[cfg(target_os = "windows")]
#[link(name = "winmm")]
unsafe extern "system" {
    fn timeBeginPeriod(uPeriod: u32) -> u32;
    fn timeEndPeriod(uPeriod: u32) -> u32;
}

/// High-resolution Win95 timer helper backed by `winmm.dll!timeBeginPeriod(1)` + `Sleep`
/// (zero `CreateWaitableTimerW` / `SetWaitableTimer` dependency).
pub struct Win95TimerWheel {
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    active_1ms: bool,
}

impl Win95TimerWheel {
    pub fn new() -> Self {
        #[cfg(target_os = "windows")]
        let active_1ms = unsafe { timeBeginPeriod(1) == 0 };
        #[cfg(not(target_os = "windows"))]
        let active_1ms = false;
        Self { active_1ms }
    }

    pub fn sleep(&self, dur: Duration) {
        if dur.is_zero() {
            return;
        }
        #[cfg(target_os = "windows")]
        {
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn Sleep(dwMilliseconds: u32);
            }
            let ms = dur.as_millis().min(u32::MAX as u128).max(1) as u32;
            unsafe { Sleep(ms) };
        }
        #[cfg(not(target_os = "windows"))]
        thread::sleep(dur);
    }
}

impl Default for Win95TimerWheel {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for Win95TimerWheel {
    fn drop(&mut self) {
        #[cfg(target_os = "windows")]
        if self.active_1ms {
            unsafe {
                let _ = timeEndPeriod(1);
            }
        }
    }
}

pub(super) fn run_udp_worker(
    id: u32,
    reuse_addr: bool,
    cmd_rx: Receiver<UdpCommand>,
    registry: Arc<Mutex<HashMap<u32, Sender<UdpCommand>>>>,
    events_tx: Sender<NetEvent>,
) {
    let mut sock: Option<Win95UdpSocket> = None;
    let mut buf = [0u8; 65536];
    loop {
        let mut closed = false;
        loop {
            match cmd_rx.try_recv() {
                Ok(UdpCommand::Bind { address, port }) => {
                    match Win95UdpSocket::bind(&address, port, reuse_addr) {
                        Ok(bound) => {
                            let local = bound.local_addr().ok();
                            let _ = events_tx.send(NetEvent::UdpListening {
                                id,
                                address: local.map_or(address, |a| a.ip().to_string()),
                                port: local.map_or(port, |a| a.port()),
                            });
                            sock = Some(bound);
                        }
                        Err(err) => {
                            let _ = events_tx.send(NetEvent::UdpError {
                                id,
                                message: format!("Win95 UDP bind failed: {err}"),
                            });
                        }
                    }
                }
                Ok(UdpCommand::Send { data, address, port }) => {
                    if sock.is_none() {
                        sock = Win95UdpSocket::bind("0.0.0.0", 0, reuse_addr).ok();
                    }
                    if let Some(ref s) = sock {
                        let ip = address
                            .parse::<Ipv4Addr>()
                            .ok()
                            .or_else(|| resolve_ipv4(&address).ok().and_then(|v| v.into_iter().next()));
                        if let Some(target_ip) = ip {
                            if let Err(err) = s.send_to(&data, target_ip, port) {
                                let _ = events_tx.send(NetEvent::UdpError {
                                    id,
                                    message: format!("Win95 UDP send failed: {err}"),
                                });
                            }
                        }
                    }
                }
                Ok(UdpCommand::AddMembership { multicast, interface }) => {
                    if let (Some(s), Ok(m)) = (sock.as_ref(), multicast.parse::<Ipv4Addr>()) {
                        let iface = interface
                            .as_deref()
                            .and_then(|i| i.parse::<Ipv4Addr>().ok())
                            .unwrap_or(Ipv4Addr::UNSPECIFIED);
                        let _ = s.join_multicast_v4(m, iface);
                    }
                }
                Ok(UdpCommand::DropMembership { multicast, interface }) => {
                    if let (Some(s), Ok(m)) = (sock.as_ref(), multicast.parse::<Ipv4Addr>()) {
                        let iface = interface
                            .as_deref()
                            .and_then(|i| i.parse::<Ipv4Addr>().ok())
                            .unwrap_or(Ipv4Addr::UNSPECIFIED);
                        let _ = s.leave_multicast_v4(m, iface);
                    }
                }
                Ok(UdpCommand::SetMulticastTtl(ttl)) => {
                    if let Some(ref s) = sock {
                        let _ = s.set_multicast_ttl_v4(ttl);
                    }
                }
                Ok(UdpCommand::SetMulticastLoopback(flag)) => {
                    if let Some(ref s) = sock {
                        let _ = s.set_multicast_loop_v4(flag);
                    }
                }
                Ok(UdpCommand::Close) | Err(TryRecvError::Disconnected) => {
                    closed = true;
                    break;
                }
                Err(TryRecvError::Empty) => break,
            }
        }
        if closed {
            break;
        }
        if let Some(ref s) = sock {
            if s.select_read_ready(20).unwrap_or(false) {
                while let Ok((n, from)) = s.recv_from(&mut buf) {
                    let _ = events_tx.send(NetEvent::UdpMessage {
                        id,
                        data: buf[..n].to_vec(),
                        address: from.ip().to_string(),
                        port: from.port(),
                    });
                }
            }
        } else {
            thread::sleep(Duration::from_millis(15));
        }
    }
    registry.lock().unwrap().remove(&id);
    let _ = events_tx.send(NetEvent::UdpClose { id });
}

pub(super) fn run_child_worker(
    id: u32,
    spec: ChildSpawnSpec,
    cmd_rx: Receiver<ChildCommand>,
    registry: Arc<Mutex<HashMap<u32, Sender<ChildCommand>>>>,
    events_tx: Sender<NetEvent>,
) {
    let mut cmd = Command::new(&spec.command);
    cmd.args(&spec.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in &spec.env {
        cmd.env(k, v);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            registry.lock().unwrap().remove(&id);
            let _ = events_tx.send(NetEvent::ChildError {
                id,
                message: format!("Failed spawning `{}`: {err}", spec.command),
            });
            let _ = events_tx.send(NetEvent::ChildExit { id, code: -1 });
            return;
        }
    };
    let mut stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let tx_out = events_tx.clone();
    let out_thread = stdout.map(|mut out| {
        thread::spawn(move || {
            let mut buf = [0u8; 8192];
            while let Ok(n) = out.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let _ = tx_out.send(NetEvent::ChildStdout {
                    id,
                    data: buf[..n].to_vec(),
                });
            }
        })
    });
    let tx_err = events_tx.clone();
    let err_thread = stderr.map(|mut err| {
        thread::spawn(move || {
            let mut buf = [0u8; 8192];
            while let Ok(n) = err.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let _ = tx_err.send(NetEvent::ChildStderr {
                    id,
                    data: buf[..n].to_vec(),
                });
            }
        })
    });
    while let Ok(c) = cmd_rx.recv() {
        match c {
            ChildCommand::StdinWrite(data) => {
                if let Some(ref mut s) = stdin {
                    let _ = s.write_all(&data);
                }
            }
            ChildCommand::StdinEnd => {
                stdin = None;
            }
            ChildCommand::Kill => {
                let _ = child.kill();
                break;
            }
        }
    }
    drop(stdin);
    let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(-1);
    if let Some(h) = out_thread {
        let _ = h.join();
    }
    if let Some(h) = err_thread {
        let _ = h.join();
    }
    registry.lock().unwrap().remove(&id);
    let _ = events_tx.send(NetEvent::ChildExit { id, code });
}
