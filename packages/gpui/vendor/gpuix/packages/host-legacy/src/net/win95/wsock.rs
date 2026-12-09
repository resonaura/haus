/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! WinSock 1.1 (`wsock32.dll`, `WSAStartup(0x0101)`) TCP/UDP/DNS/interface primitives
//! for stock Windows 95 RTM (with standard POSIX/host fallback for non-Windows tests).

#[cfg(target_os = "windows")]
mod imp {
    use super::super::super::ifaces::OsNetworkInterface;
    use std::collections::HashMap;
    use std::ffi::{CStr, CString, c_char, c_int, c_long, c_short, c_uchar, c_uint, c_ulong, c_ushort};
    use std::io::{self, Read, Write};
    use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
    use std::sync::OnceLock;

    pub type RawSocket = usize;
    const INVALID_SOCKET: RawSocket = !0usize;
    const SOCKET_ERROR: c_int = -1;
    const AF_INET: c_int = 2;
    const SOCK_STREAM: c_int = 1;
    const SOCK_DGRAM: c_int = 2;
    const IPPROTO_IP: c_int = 0;
    const IPPROTO_TCP: c_int = 6;
    const IPPROTO_UDP: c_int = 17;
    const SOL_SOCKET: c_int = 0xFFFF;
    const SO_REUSEADDR: c_int = 0x0004;
    const SO_KEEPALIVE: c_int = 0x0008;
    const TCP_NODELAY: c_int = 0x0001;
    const SD_SEND: c_int = 1;
    const FIONBIO: c_long = -2147195266; // 0x8004667E_u32 as i32
    const IP_MULTICAST_TTL: c_int = 3;
    const IP_MULTICAST_LOOP: c_int = 4;
    const IP_ADD_MEMBERSHIP: c_int = 5;
    const IP_DROP_MEMBERSHIP: c_int = 6;
    const WSAEWOULDBLOCK: c_int = 10035;
    const INADDR_NONE: c_ulong = 0xFFFF_FFFF;

    #[repr(C)]
    struct WsaData {
        w_version: c_ushort,
        w_high_version: c_ushort,
        sz_description: [c_char; 257],
        sz_system_status: [c_char; 129],
        i_max_sockets: c_ushort,
        i_max_udp_dg: c_ushort,
        lp_vendor_info: *mut c_char,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct SockAddrIn {
        sin_family: c_short,
        sin_port: c_ushort,
        sin_addr: u32,
        sin_zero: [u8; 8],
    }

    #[repr(C)]
    struct HostEnt {
        h_name: *mut c_char,
        h_aliases: *mut *mut c_char,
        h_addrtype: c_short,
        h_length: c_short,
        h_addr_list: *mut *mut c_char,
    }

    #[repr(C)]
    struct FdSet {
        fd_count: c_uint,
        fd_array: [RawSocket; 64],
    }

    #[repr(C)]
    struct TimeVal {
        tv_sec: c_long,
        tv_usec: c_long,
    }

    #[repr(C)]
    struct IpMreq {
        imr_multiaddr: u32,
        imr_interface: u32,
    }

    #[link(name = "wsock32")]
    unsafe extern "system" {
        fn WSAStartup(wVersionRequested: c_ushort, lpWSAData: *mut WsaData) -> c_int;
        fn WSAGetLastError() -> c_int;
        fn socket(af: c_int, kind: c_int, protocol: c_int) -> RawSocket;
        fn closesocket(s: RawSocket) -> c_int;
        fn connect(s: RawSocket, name: *const SockAddrIn, namelen: c_int) -> c_int;
        fn bind(s: RawSocket, name: *const SockAddrIn, namelen: c_int) -> c_int;
        fn send(s: RawSocket, buf: *const c_char, len: c_int, flags: c_int) -> c_int;
        fn recv(s: RawSocket, buf: *mut c_char, len: c_int, flags: c_int) -> c_int;
        fn sendto(
            s: RawSocket,
            buf: *const c_char,
            len: c_int,
            flags: c_int,
            to: *const SockAddrIn,
            tolen: c_int,
        ) -> c_int;
        fn recvfrom(
            s: RawSocket,
            buf: *mut c_char,
            len: c_int,
            flags: c_int,
            from: *mut SockAddrIn,
            fromlen: *mut c_int,
        ) -> c_int;
        fn select(
            nfds: c_int,
            readfds: *mut FdSet,
            writefds: *mut FdSet,
            exceptfds: *mut FdSet,
            timeout: *const TimeVal,
        ) -> c_int;
        fn ioctlsocket(s: RawSocket, cmd: c_long, argp: *mut c_ulong) -> c_int;
        fn setsockopt(
            s: RawSocket,
            level: c_int,
            optname: c_int,
            optval: *const c_char,
            optlen: c_int,
        ) -> c_int;
        fn getsockname(s: RawSocket, name: *mut SockAddrIn, namelen: *mut c_int) -> c_int;
        fn getpeername(s: RawSocket, name: *mut SockAddrIn, namelen: *mut c_int) -> c_int;
        fn shutdown(s: RawSocket, how: c_int) -> c_int;
        fn gethostbyname(name: *const c_char) -> *mut HostEnt;
        fn gethostname(name: *mut c_char, namelen: c_int) -> c_int;
        fn inet_addr(cp: *const c_char) -> c_ulong;
    }

    pub fn ensure_wsock11() -> io::Result<()> {
        static INIT: OnceLock<Result<(), i32>> = OnceLock::new();
        let res = INIT.get_or_init(|| unsafe {
            let mut data: WsaData = std::mem::zeroed();
            let rc = WSAStartup(0x0101, &mut data);
            if rc == 0 { Ok(()) } else { Err(rc) }
        });
        res.map_err(|rc| io::Error::other(format!("WSAStartup(0x0101) failed: {rc}")))
    }

    fn wsa_err(ctx: &str) -> io::Error {
        let code = unsafe { WSAGetLastError() };
        if code == WSAEWOULDBLOCK {
            return io::Error::new(io::ErrorKind::WouldBlock, format!("{ctx}: WSAEWOULDBLOCK"));
        }
        io::Error::from_raw_os_error(code)
    }

    pub fn resolve_ipv4(host: &str) -> io::Result<Vec<Ipv4Addr>> {
        ensure_wsock11()?;
        if let Ok(ip) = host.parse::<Ipv4Addr>() {
            return Ok(vec![ip]);
        }
        if host.eq_ignore_ascii_case("localhost") {
            return Ok(vec![Ipv4Addr::LOCALHOST]);
        }
        let cname = CString::new(host)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid hostname"))?;
        unsafe {
            let numeric = inet_addr(cname.as_ptr());
            if numeric != INADDR_NONE {
                return Ok(vec![Ipv4Addr::from(u32::from_be(numeric as u32))]);
            }
            let he = gethostbyname(cname.as_ptr());
            if he.is_null() || (*he).h_addr_list.is_null() {
                return Err(wsa_err("gethostbyname"));
            }
            let mut out = Vec::new();
            let mut list = (*he).h_addr_list;
            while !(*list).is_null() {
                let raw = *((*list) as *const [c_uchar; 4]);
                out.push(Ipv4Addr::new(raw[0], raw[1], raw[2], raw[3]));
                list = list.add(1);
            }
            if out.is_empty() {
                Err(io::Error::new(io::ErrorKind::NotFound, "no IPv4 addresses"))
            } else {
                Ok(out)
            }
        }
    }

    fn to_sockaddr(addr: SocketAddrV4) -> SockAddrIn {
        SockAddrIn {
            sin_family: AF_INET as c_short,
            sin_port: addr.port().to_be(),
            sin_addr: u32::from(*addr.ip()).to_be(),
            sin_zero: [0; 8],
        }
    }

    fn from_sockaddr(sin: &SockAddrIn) -> SocketAddrV4 {
        SocketAddrV4::new(Ipv4Addr::from(u32::from_be(sin.sin_addr)), u16::from_be(sin.sin_port))
    }

    pub struct Win95TcpStream {
        sock: RawSocket,
        peer: SocketAddrV4,
    }

    impl Win95TcpStream {
        pub fn connect(host: &str, port: u16) -> io::Result<Self> {
            ensure_wsock11()?;
            let addrs = resolve_ipv4(host)?;
            let mut last_err = None;
            for ip in addrs {
                let sock = unsafe { socket(AF_INET, SOCK_STREAM, IPPROTO_TCP) };
                if sock == INVALID_SOCKET {
                    last_err = Some(wsa_err("socket"));
                    continue;
                }
                let peer = SocketAddrV4::new(ip, port);
                let sin = to_sockaddr(peer);
                let rc = unsafe { connect(sock, &sin, std::mem::size_of::<SockAddrIn>() as c_int) };
                if rc == 0 {
                    return Ok(Self { sock, peer });
                }
                last_err = Some(wsa_err("connect"));
                unsafe { let _ = closesocket(sock); }
            }
            Err(last_err.unwrap_or_else(|| io::Error::other("TCP connect failed")))
        }

        pub fn set_nonblocking(&self, nonblocking: bool) -> io::Result<()> {
            let mut mode: c_ulong = if nonblocking { 1 } else { 0 };
            if unsafe { ioctlsocket(self.sock, FIONBIO, &mut mode) } == SOCKET_ERROR {
                Err(wsa_err("ioctlsocket"))
            } else {
                Ok(())
            }
        }

        pub fn set_nodelay(&self, enabled: bool) -> io::Result<()> {
            let val: c_int = if enabled { 1 } else { 0 };
            let rc = unsafe {
                setsockopt(self.sock, IPPROTO_TCP, TCP_NODELAY, (&val as *const c_int).cast(), 4)
            };
            if rc == SOCKET_ERROR { Err(wsa_err("TCP_NODELAY")) } else { Ok(()) }
        }

        pub fn set_keepalive(&self, enabled: bool) -> io::Result<()> {
            let val: c_int = if enabled { 1 } else { 0 };
            let rc = unsafe {
                setsockopt(self.sock, SOL_SOCKET, SO_KEEPALIVE, (&val as *const c_int).cast(), 4)
            };
            if rc == SOCKET_ERROR { Err(wsa_err("SO_KEEPALIVE")) } else { Ok(()) }
        }

        pub fn shutdown_write(&self) {
            unsafe { let _ = shutdown(self.sock, SD_SEND); }
        }

        pub fn local_addr(&self) -> io::Result<SocketAddr> {
            let mut sin: SockAddrIn = unsafe { std::mem::zeroed() };
            let mut len = std::mem::size_of::<SockAddrIn>() as c_int;
            if unsafe { getsockname(self.sock, &mut sin, &mut len) } == SOCKET_ERROR {
                return Err(wsa_err("getsockname"));
            }
            Ok(SocketAddr::V4(from_sockaddr(&sin)))
        }

        pub fn peer_addr(&self) -> io::Result<SocketAddr> {
            let mut sin: SockAddrIn = unsafe { std::mem::zeroed() };
            let mut len = std::mem::size_of::<SockAddrIn>() as c_int;
            if unsafe { getpeername(self.sock, &mut sin, &mut len) } == SOCKET_ERROR {
                return Ok(SocketAddr::V4(self.peer));
            }
            Ok(SocketAddr::V4(from_sockaddr(&sin)))
        }

        pub fn select_read_ready(&self, timeout_ms: u32) -> io::Result<bool> {
            let mut rfds = FdSet { fd_count: 1, fd_array: [0; 64] };
            rfds.fd_array[0] = self.sock;
            let tv = TimeVal {
                tv_sec: (timeout_ms / 1000) as c_long,
                tv_usec: ((timeout_ms % 1000) * 1000) as c_long,
            };
            let rc = unsafe { select(0, &mut rfds, std::ptr::null_mut(), std::ptr::null_mut(), &tv) };
            if rc == SOCKET_ERROR { Err(wsa_err("select")) } else { Ok(rc > 0) }
        }
    }

    impl Read for Win95TcpStream {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let cap = buf.len().min(i32::MAX as usize) as c_int;
            let n = unsafe { recv(self.sock, buf.as_mut_ptr().cast(), cap, 0) };
            if n == SOCKET_ERROR { Err(wsa_err("recv")) } else { Ok(n as usize) }
        }
    }

    impl Write for Win95TcpStream {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            let cap = buf.len().min(i32::MAX as usize) as c_int;
            let n = unsafe { send(self.sock, buf.as_ptr().cast(), cap, 0) };
            if n == SOCKET_ERROR { Err(wsa_err("send")) } else { Ok(n as usize) }
        }
        fn flush(&mut self) -> io::Result<()> { Ok(()) }
    }

    impl Drop for Win95TcpStream {
        fn drop(&mut self) {
            unsafe { let _ = closesocket(self.sock); }
        }
    }

    pub struct Win95UdpSocket {
        sock: RawSocket,
    }

    impl Win95UdpSocket {
        pub fn bind(address: &str, port: u16, reuse_addr: bool) -> io::Result<Self> {
            ensure_wsock11()?;
            let ip: Ipv4Addr = address.parse().unwrap_or(Ipv4Addr::UNSPECIFIED);
            let sock = unsafe { socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP) };
            if sock == INVALID_SOCKET {
                return Err(wsa_err("udp socket"));
            }
            if reuse_addr {
                let opt: c_int = 1;
                unsafe {
                    let _ = setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, (&opt as *const c_int).cast(), 4);
                }
            }
            let sin = to_sockaddr(SocketAddrV4::new(ip, port));
            if unsafe { bind(sock, &sin, std::mem::size_of::<SockAddrIn>() as c_int) } == SOCKET_ERROR {
                let e = wsa_err("udp bind");
                unsafe { let _ = closesocket(sock); }
                return Err(e);
            }
            let mut mode: c_ulong = 1;
            let _ = unsafe { ioctlsocket(sock, FIONBIO, &mut mode) };
            Ok(Self { sock })
        }

        pub fn local_addr(&self) -> io::Result<SocketAddr> {
            let mut sin: SockAddrIn = unsafe { std::mem::zeroed() };
            let mut len = std::mem::size_of::<SockAddrIn>() as c_int;
            if unsafe { getsockname(self.sock, &mut sin, &mut len) } == SOCKET_ERROR {
                return Err(wsa_err("udp getsockname"));
            }
            Ok(SocketAddr::V4(from_sockaddr(&sin)))
        }

        pub fn send_to(&self, data: &[u8], ip: Ipv4Addr, port: u16) -> io::Result<usize> {
            let sin = to_sockaddr(SocketAddrV4::new(ip, port));
            let n = unsafe {
                sendto(
                    self.sock,
                    data.as_ptr().cast(),
                    data.len().min(i32::MAX as usize) as c_int,
                    0,
                    &sin,
                    std::mem::size_of::<SockAddrIn>() as c_int,
                )
            };
            if n == SOCKET_ERROR { Err(wsa_err("sendto")) } else { Ok(n as usize) }
        }

        pub fn recv_from(&self, buf: &mut [u8]) -> io::Result<(usize, SocketAddr)> {
            let mut sin: SockAddrIn = unsafe { std::mem::zeroed() };
            let mut len = std::mem::size_of::<SockAddrIn>() as c_int;
            let n = unsafe {
                recvfrom(
                    self.sock,
                    buf.as_mut_ptr().cast(),
                    buf.len().min(i32::MAX as usize) as c_int,
                    0,
                    &mut sin,
                    &mut len,
                )
            };
            if n == SOCKET_ERROR {
                Err(wsa_err("recvfrom"))
            } else {
                Ok((n as usize, SocketAddr::V4(from_sockaddr(&sin))))
            }
        }

        pub fn select_read_ready(&self, timeout_ms: u32) -> io::Result<bool> {
            let mut rfds = FdSet { fd_count: 1, fd_array: [0; 64] };
            rfds.fd_array[0] = self.sock;
            let tv = TimeVal {
                tv_sec: (timeout_ms / 1000) as c_long,
                tv_usec: ((timeout_ms % 1000) * 1000) as c_long,
            };
            let rc = unsafe { select(0, &mut rfds, std::ptr::null_mut(), std::ptr::null_mut(), &tv) };
            if rc == SOCKET_ERROR { Err(wsa_err("udp select")) } else { Ok(rc > 0) }
        }

        pub fn join_multicast_v4(&self, multi: Ipv4Addr, iface: Ipv4Addr) -> io::Result<()> {
            let mreq = IpMreq {
                imr_multiaddr: u32::from(multi).to_be(),
                imr_interface: u32::from(iface).to_be(),
            };
            let rc = unsafe {
                setsockopt(
                    self.sock,
                    IPPROTO_IP,
                    IP_ADD_MEMBERSHIP,
                    (&mreq as *const IpMreq).cast(),
                    std::mem::size_of::<IpMreq>() as c_int,
                )
            };
            if rc == SOCKET_ERROR { Err(wsa_err("IP_ADD_MEMBERSHIP")) } else { Ok(()) }
        }

        pub fn leave_multicast_v4(&self, multi: Ipv4Addr, iface: Ipv4Addr) -> io::Result<()> {
            let mreq = IpMreq {
                imr_multiaddr: u32::from(multi).to_be(),
                imr_interface: u32::from(iface).to_be(),
            };
            let rc = unsafe {
                setsockopt(
                    self.sock,
                    IPPROTO_IP,
                    IP_DROP_MEMBERSHIP,
                    (&mreq as *const IpMreq).cast(),
                    std::mem::size_of::<IpMreq>() as c_int,
                )
            };
            if rc == SOCKET_ERROR { Err(wsa_err("IP_DROP_MEMBERSHIP")) } else { Ok(()) }
        }

        pub fn set_multicast_ttl_v4(&self, ttl: u32) -> io::Result<()> {
            let v: c_int = ttl as c_int;
            let rc = unsafe { setsockopt(self.sock, IPPROTO_IP, IP_MULTICAST_TTL, (&v as *const c_int).cast(), 4) };
            if rc == SOCKET_ERROR { Err(wsa_err("IP_MULTICAST_TTL")) } else { Ok(()) }
        }

        pub fn set_multicast_loop_v4(&self, enabled: bool) -> io::Result<()> {
            let v: c_int = if enabled { 1 } else { 0 };
            let rc = unsafe { setsockopt(self.sock, IPPROTO_IP, IP_MULTICAST_LOOP, (&v as *const c_int).cast(), 4) };
            if rc == SOCKET_ERROR { Err(wsa_err("IP_MULTICAST_LOOP")) } else { Ok(()) }
        }
    }

    impl Drop for Win95UdpSocket {
        fn drop(&mut self) {
            unsafe { let _ = closesocket(self.sock); }
        }
    }

    pub fn win95_list_interfaces(map: &mut HashMap<String, Vec<OsNetworkInterface>>) {
        if ensure_wsock11().is_err() {
            return;
        }
        let mut host = [0 as c_char; 256];
        if unsafe { gethostname(host.as_mut_ptr(), host.len() as c_int) } == 0 {
            if let Ok(name) = unsafe { CStr::from_ptr(host.as_ptr()) }.to_str() {
                if let Ok(ips) = resolve_ipv4(name) {
                    for (idx, ip) in ips.into_iter().enumerate() {
                        let internal = ip.is_loopback();
                        let ifname = if internal { "Loopback".to_string() } else { format!("eth{idx}") };
                        map.entry(ifname.clone()).or_default().push(OsNetworkInterface {
                            name: ifname,
                            address: ip.to_string(),
                            netmask: if internal { "255.0.0.0" } else { "255.255.255.0" }.to_string(),
                            family: "IPv4".to_string(),
                            mac: "00:00:00:00:00:00".to_string(),
                            internal,
                            cidr: if internal { format!("{ip}/8") } else { format!("{ip}/24") },
                        });
                    }
                }
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
use super::posix as imp;

pub use imp::{
    Win95TcpStream, Win95UdpSocket, ensure_wsock11, resolve_ipv4, win95_list_interfaces,
};
