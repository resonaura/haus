/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Asynchronous UDP/mDNS (`node:dgram`), async DNS resolution (`node:dns/promises`),
//! and XP-compatible `os.networkInterfaces()` enumeration (`WSAIoctl` on WinSock2 /
//! `getifaddrs` on POSIX).

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};

use tokio::net::{UdpSocket, lookup_host};
use tokio::runtime::Handle;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};

use super::NetEvent;

/// Commands dispatched to a live UDP socket task.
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

fn enable_reuse_addr(std_sock: &std::net::UdpSocket) {
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        let opt: libc::c_int = 1;
        unsafe {
            libc::setsockopt(
                std_sock.as_raw_fd(),
                libc::SOL_SOCKET,
                libc::SO_REUSEADDR,
                (&opt as *const libc::c_int).cast(),
                std::mem::size_of::<libc::c_int>() as libc::socklen_t,
            );
        }
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::io::AsRawSocket;
        use windows::Win32::Networking::WinSock::{SOCKET, SOL_SOCKET, SO_REUSEADDR, setsockopt};
        let opt: i32 = 1;
        let bytes = opt.to_ne_bytes();
        unsafe {
            let _ = setsockopt(
                SOCKET(std_sock.as_raw_socket() as usize),
                SOL_SOCKET,
                SO_REUSEADDR,
                Some(&bytes),
            );
        }
    }
}

fn bind_std_udp(address: &str, port: u16, reuse_addr: bool) -> Result<UdpSocket, String> {
    let bind_addr: SocketAddr = format!("{address}:{port}")
        .parse()
        .map_err(|e| format!("Invalid UDP bind address `{address}:{port}`: {e}"))?;
    let std_sock = if reuse_addr {
        create_reusable_udp_socket(bind_addr)?
    } else {
        std::net::UdpSocket::bind(bind_addr)
            .map_err(|e| format!("UDP bind `{bind_addr}` failed: {e}"))?
    };
    std_sock
        .set_nonblocking(true)
        .map_err(|e| format!("UDP set_nonblocking failed: {e}"))?;
    UdpSocket::from_std(std_sock).map_err(|e| format!("UDP Tokio wrap failed: {e}"))
}

#[cfg(unix)]
fn create_reusable_udp_socket(addr: SocketAddr) -> Result<std::net::UdpSocket, String> {
    use std::os::fd::FromRawFd;
    let domain = if addr.is_ipv4() { libc::AF_INET } else { libc::AF_INET6 };
    let fd = unsafe { libc::socket(domain, libc::SOCK_DGRAM, 0) };
    if fd < 0 {
        return Err(format!("UDP socket() failed: {}", std::io::Error::last_os_error()));
    }
    let sock = unsafe { std::net::UdpSocket::from_raw_fd(fd) };
    enable_reuse_addr(&sock);
    let rc = match addr {
        SocketAddr::V4(v4) => {
            let sin = libc::sockaddr_in {
                #[cfg(any(target_os = "macos", target_os = "freebsd"))]
                sin_len: std::mem::size_of::<libc::sockaddr_in>() as u8,
                sin_family: libc::AF_INET as libc::sa_family_t,
                sin_port: v4.port().to_be(),
                sin_addr: libc::in_addr { s_addr: u32::from_ne_bytes(v4.ip().octets()) },
                sin_zero: [0; 8],
            };
            unsafe {
                libc::bind(
                    fd,
                    (&sin as *const libc::sockaddr_in).cast(),
                    std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t,
                )
            }
        }
        SocketAddr::V6(v6) => {
            let sin6 = libc::sockaddr_in6 {
                #[cfg(any(target_os = "macos", target_os = "freebsd"))]
                sin6_len: std::mem::size_of::<libc::sockaddr_in6>() as u8,
                sin6_family: libc::AF_INET6 as libc::sa_family_t,
                sin6_port: v6.port().to_be(),
                sin6_flowinfo: v6.flowinfo(),
                sin6_addr: libc::in6_addr { s6_addr: v6.ip().octets() },
                sin6_scope_id: v6.scope_id(),
            };
            unsafe {
                libc::bind(
                    fd,
                    (&sin6 as *const libc::sockaddr_in6).cast(),
                    std::mem::size_of::<libc::sockaddr_in6>() as libc::socklen_t,
                )
            }
        }
    };
    if rc != 0 {
        return Err(format!("UDP bind `{addr}` failed: {}", std::io::Error::last_os_error()));
    }
    Ok(sock)
}

#[cfg(target_os = "windows")]
fn create_reusable_udp_socket(addr: SocketAddr) -> Result<std::net::UdpSocket, String> {
    use std::os::windows::io::FromRawSocket;
    use windows::Win32::Networking::WinSock::{
        AF_INET, AF_INET6, INVALID_SOCKET, IN_ADDR, IN6_ADDR, SOCKADDR_IN, SOCKADDR_IN6,
        SOCK_DGRAM, WSADATA, WSAStartup, bind, socket,
    };
    unsafe {
        let mut wsa = WSADATA::default();
        let _ = WSAStartup(0x0202, &mut wsa);
        let family = if addr.is_ipv4() { AF_INET.0 as i32 } else { AF_INET6.0 as i32 };
        let Ok(raw) = socket(family, SOCK_DGRAM, 0) else {
            return Err("WinSock UDP socket() failed".to_string());
        };
        if raw == INVALID_SOCKET {
            return Err("WinSock UDP INVALID_SOCKET".to_string());
        }
        let sock = std::net::UdpSocket::from_raw_socket(raw.0 as std::os::windows::io::RawSocket);
        enable_reuse_addr(&sock);
        let rc = match addr {
            SocketAddr::V4(v4) => {
                let mut sin = SOCKADDR_IN::default();
                sin.sin_family = AF_INET;
                sin.sin_port = v4.port().to_be();
                sin.sin_addr = IN_ADDR {
                    S_un: windows::Win32::Networking::WinSock::IN_ADDR_0 {
                        S_addr: u32::from_ne_bytes(v4.ip().octets()),
                    },
                };
                bind(raw, (&sin as *const SOCKADDR_IN).cast(), std::mem::size_of::<SOCKADDR_IN>() as i32)
            }
            SocketAddr::V6(v6) => {
                let mut sin6 = SOCKADDR_IN6::default();
                sin6.sin6_family = AF_INET6;
                sin6.sin6_port = v6.port().to_be();
                sin6.sin6_flowinfo = v6.flowinfo();
                sin6.sin6_addr = IN6_ADDR {
                    u: windows::Win32::Networking::WinSock::IN6_ADDR_0 {
                        Byte: v6.ip().octets(),
                    },
                };
                bind(raw, (&sin6 as *const SOCKADDR_IN6).cast(), std::mem::size_of::<SOCKADDR_IN6>() as i32)
            }
        };
        if rc != 0 {
            return Err(format!("WinSock UDP bind `{addr}` failed"));
        }
        Ok(sock)
    }
}

pub fn spawn_udp_socket(
    handle: &Handle,
    id: u32,
    reuse_addr: bool,
    mut cmd_rx: UnboundedReceiver<UdpCommand>,
    registry: Arc<Mutex<HashMap<u32, UnboundedSender<UdpCommand>>>>,
    events_tx: Sender<NetEvent>,
) {
    handle.spawn(async move {
        let mut socket: Option<UdpSocket> = None;
        let mut buf = vec![0u8; 64 * 1024];

        loop {
            if let Some(ref sock) = socket {
                tokio::select! {
                    recv_res = sock.recv_from(&mut buf) => {
                        match recv_res {
                            Ok((n, peer)) => {
                                let _ = events_tx.send(NetEvent::UdpMessage {
                                    id,
                                    data: buf[..n].to_vec(),
                                    address: peer.ip().to_string(),
                                    port: peer.port(),
                                });
                            }
                            Err(err) => {
                                let _ = events_tx.send(NetEvent::UdpError {
                                    id,
                                    message: err.to_string(),
                                });
                            }
                        }
                    }
                    cmd = cmd_rx.recv() => {
                        if handle_udp_cmd(id, cmd, &mut socket, reuse_addr, &events_tx).await {
                            break;
                        }
                    }
                }
            } else {
                let cmd = cmd_rx.recv().await;
                if handle_udp_cmd(id, cmd, &mut socket, reuse_addr, &events_tx).await {
                    break;
                }
            }
        }

        registry.lock().unwrap().remove(&id);
        let _ = events_tx.send(NetEvent::UdpClose { id });
    });
}

async fn handle_udp_cmd(
    id: u32,
    cmd: Option<UdpCommand>,
    socket: &mut Option<UdpSocket>,
    reuse_addr: bool,
    events_tx: &Sender<NetEvent>,
) -> bool {
    match cmd {
        Some(UdpCommand::Bind { address, port }) => {
            let bind_host = if address.is_empty() { "0.0.0.0" } else { address.as_str() };
            match bind_std_udp(bind_host, port, reuse_addr) {
                Ok(sock) => {
                    let local = sock.local_addr().ok();
                    *socket = Some(sock);
                    let _ = events_tx.send(NetEvent::UdpListening {
                        id,
                        address: local.map_or_else(|| bind_host.to_string(), |a| a.ip().to_string()),
                        port: local.map_or(port, |a| a.port()),
                    });
                }
                Err(message) => {
                    let _ = events_tx.send(NetEvent::UdpError { id, message });
                }
            }
            false
        }
        Some(UdpCommand::Send { data, address, port }) => {
            if socket.is_none() {
                if let Ok(sock) = bind_std_udp("0.0.0.0", 0, reuse_addr) {
                    *socket = Some(sock);
                }
            }
            if let Some(sock) = socket.as_ref() {
                let dest = format!("{address}:{port}");
                if let Err(err) = sock.send_to(&data, &dest).await {
                    let _ = events_tx.send(NetEvent::UdpError {
                        id,
                        message: format!("UDP send to {dest} failed: {err}"),
                    });
                }
            }
            false
        }
        Some(UdpCommand::AddMembership { multicast, interface }) => {
            if let (Some(sock), Ok(multi)) = (socket.as_ref(), multicast.parse::<Ipv4Addr>()) {
                let iface = interface
                    .as_deref()
                    .and_then(|s| s.parse::<Ipv4Addr>().ok())
                    .unwrap_or(Ipv4Addr::UNSPECIFIED);
                if let Err(err) = sock.join_multicast_v4(multi, iface) {
                    let _ = events_tx.send(NetEvent::UdpError {
                        id,
                        message: format!("join_multicast_v4 failed: {err}"),
                    });
                }
            }
            false
        }
        Some(UdpCommand::DropMembership { multicast, interface }) => {
            if let (Some(sock), Ok(multi)) = (socket.as_ref(), multicast.parse::<Ipv4Addr>()) {
                let iface = interface
                    .as_deref()
                    .and_then(|s| s.parse::<Ipv4Addr>().ok())
                    .unwrap_or(Ipv4Addr::UNSPECIFIED);
                let _ = sock.leave_multicast_v4(multi, iface);
            }
            false
        }
        Some(UdpCommand::SetMulticastTtl(ttl)) => {
            if let Some(sock) = socket.as_ref() {
                let _ = sock.set_multicast_ttl_v4(ttl);
            }
            false
        }
        Some(UdpCommand::SetMulticastLoopback(enabled)) => {
            if let Some(sock) = socket.as_ref() {
                let _ = sock.set_multicast_loop_v4(enabled);
            }
            false
        }
        Some(UdpCommand::Close) | None => true,
    }
}

pub fn dns_lookup(
    handle: &Handle,
    req_id: u32,
    hostname: String,
    family: u8,
    events_tx: Sender<NetEvent>,
) {
    handle.spawn(async move {
        let res = if let Ok(ip) = hostname.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>() {
            let fam = if ip.is_ipv4() { 4 } else { 6 };
            if family == 0 || family == fam {
                Ok(vec![(ip.to_string(), fam)])
            } else {
                Err(format!("Address family mismatch for `{hostname}`"))
            }
        } else {
            match lookup_host((hostname.as_str(), 0)).await {
                Ok(addrs) => {
                    let mut out = Vec::new();
                    for addr in addrs {
                        let ip = addr.ip();
                        let fam = if ip.is_ipv4() { 4 } else { 6 };
                        if (family == 0 || family == fam)
                            && !out.iter().any(|(existing, _)| existing == &ip.to_string())
                        {
                            out.push((ip.to_string(), fam));
                        }
                    }
                    if out.is_empty() {
                        Err(format!("ENOTFOUND: {hostname}"))
                    } else {
                        Ok(out)
                    }
                }
                Err(err) => Err(format!("ENOTFOUND {hostname}: {err}")),
            }
        };
        let _ = events_tx.send(NetEvent::DnsLookup { req_id, result: res });
    });
}
