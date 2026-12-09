/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Non-Windows (macOS / Linux) host-test implementation of the Win95 WinSock 1.1 socket seam.

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, SocketAddrV4, TcpStream, ToSocketAddrs, UdpSocket};
#[cfg(not(unix))]
use std::time::Duration;

use super::super::ifaces::OsNetworkInterface;

pub fn ensure_wsock11() -> io::Result<()> {
    Ok(())
}

pub fn resolve_ipv4(host: &str) -> io::Result<Vec<Ipv4Addr>> {
    if let Ok(ip) = host.parse::<Ipv4Addr>() {
        return Ok(vec![ip]);
    }
    let addrs: Vec<Ipv4Addr> = (host, 0u16)
        .to_socket_addrs()?
        .filter_map(|sa| match sa {
            SocketAddr::V4(v4) => Some(*v4.ip()),
            SocketAddr::V6(_) => None,
        })
        .collect();
    if addrs.is_empty() {
        Err(io::Error::new(io::ErrorKind::NotFound, "no IPv4 addresses"))
    } else {
        Ok(addrs)
    }
}

pub struct Win95TcpStream {
    inner: TcpStream,
}

impl Win95TcpStream {
    pub fn connect(host: &str, port: u16) -> io::Result<Self> {
        let ips = resolve_ipv4(host)?;
        let addr = SocketAddr::V4(SocketAddrV4::new(ips[0], port));
        let inner = TcpStream::connect(addr)?;
        Ok(Self { inner })
    }

    pub fn set_nonblocking(&self, nb: bool) -> io::Result<()> {
        self.inner.set_nonblocking(nb)
    }

    pub fn set_nodelay(&self, enabled: bool) -> io::Result<()> {
        self.inner.set_nodelay(enabled)
    }

    pub fn set_keepalive(&self, _enabled: bool) -> io::Result<()> {
        Ok(())
    }

    pub fn shutdown_write(&self) {
        let _ = self.inner.shutdown(Shutdown::Write);
    }

    pub fn local_addr(&self) -> io::Result<SocketAddr> {
        self.inner.local_addr()
    }

    pub fn peer_addr(&self) -> io::Result<SocketAddr> {
        self.inner.peer_addr()
    }

    pub fn select_read_ready(&self, timeout_ms: u32) -> io::Result<bool> {
        #[cfg(unix)]
        {
            use std::os::fd::AsRawFd;
            let mut pfd = libc::pollfd {
                fd: self.inner.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            let rc = unsafe { libc::poll(&mut pfd, 1, timeout_ms as libc::c_int) };
            if rc < 0 {
                let err = io::Error::last_os_error();
                if err.kind() == io::ErrorKind::Interrupted {
                    return Ok(false);
                }
                return Err(err);
            }
            Ok(rc > 0)
        }
        #[cfg(not(unix))]
        {
            std::thread::sleep(Duration::from_millis(timeout_ms as u64));
            Ok(true)
        }
    }
}

impl Read for Win95TcpStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.inner.read(buf)
    }
}

impl Write for Win95TcpStream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.inner.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

pub struct Win95UdpSocket {
    inner: UdpSocket,
}

impl Win95UdpSocket {
    pub fn bind(address: &str, port: u16, _reuse_addr: bool) -> io::Result<Self> {
        let ip: Ipv4Addr = address.parse().unwrap_or(Ipv4Addr::UNSPECIFIED);
        let inner = UdpSocket::bind(SocketAddrV4::new(ip, port))?;
        inner.set_nonblocking(true)?;
        Ok(Self { inner })
    }

    pub fn local_addr(&self) -> io::Result<SocketAddr> {
        self.inner.local_addr()
    }

    pub fn send_to(&self, data: &[u8], ip: Ipv4Addr, port: u16) -> io::Result<usize> {
        self.inner.send_to(data, SocketAddrV4::new(ip, port))
    }

    pub fn recv_from(&self, buf: &mut [u8]) -> io::Result<(usize, SocketAddr)> {
        self.inner.recv_from(buf)
    }

    pub fn select_read_ready(&self, timeout_ms: u32) -> io::Result<bool> {
        #[cfg(unix)]
        {
            use std::os::fd::AsRawFd;
            let mut pfd = libc::pollfd {
                fd: self.inner.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            let rc = unsafe { libc::poll(&mut pfd, 1, timeout_ms as libc::c_int) };
            Ok(rc > 0)
        }
        #[cfg(not(unix))]
        {
            std::thread::sleep(Duration::from_millis(timeout_ms as u64));
            Ok(true)
        }
    }

    pub fn join_multicast_v4(&self, multi: Ipv4Addr, iface: Ipv4Addr) -> io::Result<()> {
        self.inner.join_multicast_v4(&multi, &iface)
    }

    pub fn leave_multicast_v4(&self, multi: Ipv4Addr, iface: Ipv4Addr) -> io::Result<()> {
        self.inner.leave_multicast_v4(&multi, &iface)
    }

    pub fn set_multicast_ttl_v4(&self, ttl: u32) -> io::Result<()> {
        self.inner.set_multicast_ttl_v4(ttl)
    }

    pub fn set_multicast_loop_v4(&self, enabled: bool) -> io::Result<()> {
        self.inner.set_multicast_loop_v4(enabled)
    }
}

pub fn win95_list_interfaces(_map: &mut HashMap<String, Vec<OsNetworkInterface>>) {}
