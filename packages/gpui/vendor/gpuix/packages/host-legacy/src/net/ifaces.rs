/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! XP-compatible `os.networkInterfaces()` enumeration (`WSAIoctl` on WinSock2 /
//! `getifaddrs` on POSIX) backing mDNS interface discovery.

use std::collections::HashMap;
#[cfg(any(unix, not(feature = "target-win95")))]
use std::net::Ipv4Addr;

use serde::Serialize;

/// Interface entry returned for `os.networkInterfaces()`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OsNetworkInterface {
    pub name: String,
    pub address: String,
    pub netmask: String,
    pub family: String,
    pub mac: String,
    pub internal: bool,
    pub cidr: String,
}

/// Enumerates local network interfaces for `os.networkInterfaces()`.
pub fn list_network_interfaces() -> HashMap<String, Vec<OsNetworkInterface>> {
    let mut map: HashMap<String, Vec<OsNetworkInterface>> = HashMap::new();
    #[cfg(all(target_os = "windows", feature = "target-win95"))]
    super::win95::win95_list_interfaces(&mut map);
    #[cfg(all(target_os = "windows", not(feature = "target-win95")))]
    collect_windows_interfaces(&mut map);
    #[cfg(unix)]
    collect_unix_interfaces(&mut map);
    if map.is_empty() {
        map.insert(
            "lo0".to_string(),
            vec![OsNetworkInterface {
                name: "lo0".to_string(),
                address: "127.0.0.1".to_string(),
                netmask: "255.0.0.0".to_string(),
                family: "IPv4".to_string(),
                mac: "00:00:00:00:00:00".to_string(),
                internal: true,
                cidr: "127.0.0.1/8".to_string(),
            }],
        );
    }
    map
}

#[cfg(all(target_os = "windows", not(feature = "target-win95")))]
fn collect_windows_interfaces(map: &mut HashMap<String, Vec<OsNetworkInterface>>) {
    use windows::Win32::Networking::WinSock::{
        AF_INET, INTERFACE_INFO, INVALID_SOCKET, SOCK_DGRAM, SOCKET, WSADATA, WSAIoctl,
        WSAStartup, closesocket, socket,
    };
    const SIO_GET_INTERFACE_LIST: u32 = 0x4004_747F;
    unsafe {
        let mut wsa = WSADATA::default();
        if WSAStartup(0x0202, &mut wsa) != 0 {
            return;
        }
        let Ok(sock) = socket(AF_INET.0 as i32, SOCK_DGRAM, 0) else {
            return;
        };
        if sock == INVALID_SOCKET {
            return;
        }
        let mut ifaces = [INTERFACE_INFO::default(); 32];
        let mut bytes_returned = 0u32;
        let rc = WSAIoctl(
            SOCKET(sock.0),
            SIO_GET_INTERFACE_LIST,
            None,
            0,
            Some(ifaces.as_mut_ptr().cast()),
            std::mem::size_of_val(&ifaces) as u32,
            &mut bytes_returned,
            None,
            None,
        );
        let _ = closesocket(sock);
        if rc != 0 {
            return;
        }
        let count = (bytes_returned as usize) / std::mem::size_of::<INTERFACE_INFO>();
        for (idx, info) in ifaces[..count].iter().enumerate() {
            let raw_addr = info.iiAddress.AddressIn.sin_addr.S_un.S_addr;
            let raw_mask = info.iiNetmask.AddressIn.sin_addr.S_un.S_addr;
            let addr = Ipv4Addr::from(u32::from_be(raw_addr));
            let mask = Ipv4Addr::from(u32::from_be(raw_mask));
            let prefix = u32::from(mask).count_ones();
            let internal = addr.is_loopback();
            let name = if internal {
                "Loopback".to_string()
            } else {
                format!("eth{idx}")
            };
            map.entry(name.clone()).or_default().push(OsNetworkInterface {
                name,
                address: addr.to_string(),
                netmask: mask.to_string(),
                family: "IPv4".to_string(),
                mac: "00:00:00:00:00:00".to_string(),
                internal,
                cidr: format!("{addr}/{prefix}"),
            });
        }
    }
}

#[cfg(unix)]
fn collect_unix_interfaces(map: &mut HashMap<String, Vec<OsNetworkInterface>>) {
    use std::ffi::CStr;
    unsafe {
        let mut ptr: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut ptr) != 0 || ptr.is_null() {
            return;
        }
        let mut cur = ptr;
        while !cur.is_null() {
            let ifa = &*cur;
            if !ifa.ifa_addr.is_null() && (*ifa.ifa_addr).sa_family as i32 == libc::AF_INET {
                let name = CStr::from_ptr(ifa.ifa_name).to_string_lossy().into_owned();
                let sin = &*(ifa.ifa_addr as *const libc::sockaddr_in);
                let addr = Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr));
                let mask = if !ifa.ifa_netmask.is_null() {
                    let m = &*(ifa.ifa_netmask as *const libc::sockaddr_in);
                    Ipv4Addr::from(u32::from_be(m.sin_addr.s_addr))
                } else {
                    Ipv4Addr::new(255, 255, 255, 0)
                };
                let prefix = u32::from(mask).count_ones();
                let internal =
                    (ifa.ifa_flags & libc::IFF_LOOPBACK as u32) != 0 || addr.is_loopback();
                map.entry(name.clone()).or_default().push(OsNetworkInterface {
                    name,
                    address: addr.to_string(),
                    netmask: mask.to_string(),
                    family: "IPv4".to_string(),
                    mac: "00:00:00:00:00:00".to_string(),
                    internal,
                    cidr: format!("{addr}/{prefix}"),
                });
            }
            cur = ifa.ifa_next;
        }
        libc::freeifaddrs(ptr);
    }
}
